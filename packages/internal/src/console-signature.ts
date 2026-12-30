/**
 * Signed Console requests to Operations and Content rooms. Each caller, such as one Console link or one
 * CI job, has an Ed25519 key pair. The app keeps only the public keys, in `VITEHUB_CONSOLE_KEY_<NAME>`, so a copy of
 * its env cannot sign a request. The module uses only Web Crypto, so it runs in Node, Workers, Deno, and browsers.
 *
 * The signature covers this text, one field per line:
 *
 * ```txt
 * vitehub-signature-v1
 * POST
 * /_vitehub/rpc/kv.get
 * https://app.example.com
 * 1794400000
 * CONSOLE_3F9A12BC
 * <SHA-256 of the body bytes, base64url>
 * <the x-vitehub-caller header>
 * ```
 *
 * A caller that limits its sections signs `vitehub-signature-v2` as the first line, and sends the signature as `v2=`.
 * An app without section limits refuses that header, so it never runs the call with more sections than the caller asked
 * for. Each version takes only its own callers: `v1` without `sections`, `v2` with them.
 */

import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { isRecord } from "./object.ts"
import { invariant } from "./invariant.ts"

/** The signature header: `key=<NAME>, t=<seconds>, origin=<app origin>, body=<SHA-256>, v1=<signature>`, or `v2=<signature>` for a caller with `sections`. */
export const consoleSignatureHeader = "x-vitehub-signature"
/** Who calls, as base64url JSON. The signature covers it. See {@link ConsoleCaller}. */
export const consoleCallerHeader = "x-vitehub-caller"
/** The first line of the signed text. A new format gets a new tag. */
export const consoleSignatureVersion = "vitehub-signature-v1"
/** The first line of the signed text of a caller with `sections`. Apps that do not know section limits refuse it. */
export const consoleSectionsSignatureVersion = "vitehub-signature-v2"
/** The most sections that one signed caller can name. */
export const consoleCallerSectionsLimit = 64
/** One section that a signed caller can name: a section id, `<section>:read` to only read it, or `content:edit` for drafts. */
export const consoleCallerSectionPattern: RegExp = /^(?:[a-z0-9][a-z0-9_-]{0,63}(?::read)?|content:edit)$/
/** The app refuses a signature that is older or newer than this many seconds. */
export const consoleSignatureWindowSeconds = 300
/** The app reads the public key of the caller `<NAME>` from `VITEHUB_CONSOLE_KEY_<NAME>`. */
export const consolePublicKeyPrefix = "VITEHUB_CONSOLE_KEY_"
/** The CLI reads its private key from `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>`. `<NAME>` is the key name that it signs with. */
export const consolePrivateKeyPrefix = "VITEHUB_CONSOLE_PRIVATE_KEY_"

/** The Realtime state limit for an explicit document save. */
export const consoleContentStateBytes: number = 8 * 1024 * 1024

/** The only Content room requests that a Console can sign. Exclude workspace events, history and refresh. */
export function consoleContentRoute(url: URL, method: string, headers: Headers): "connect" | "save" | undefined {
  const prefix = "/_vitehub/realtime/content/"
  const start = url.pathname.indexOf("/_vitehub/")
  if (!url.pathname.startsWith(prefix, start)) return
  const parts = url.pathname.slice(start + prefix.length).split("/")
  if (parts.some(part => !part || /%2f|%5c|%00/i.test(part))) return
  if (method === "POST" && url.search === "?document=save" && !headers.has("upgrade")) return "save"
  if (method !== "GET" || headers.get("upgrade")?.toLowerCase() !== "websocket") return
  if (!/^\d+$/.test(url.searchParams.get("clientId") ?? "")) return
  for (const name of url.searchParams.keys()) {
    if (!["clientId", "editor", "epoch"].includes(name) || url.searchParams.getAll(name).length !== 1) return
  }
  return "connect"
}

const keyNamePattern = /^[A-Z0-9_]{1,64}$/
const timestampPattern = /^\d{1,12}$/
const maximumCallerLength = 4_096
const maximumSectionedCallerLength = 12_288
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const ed25519 = { name: "Ed25519" } as const
const pkcs8Prefix = Uint8Array.of(0x30, 0x2E, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20)

/** The person that the Console signs for. The app gives it to `console.authorize` and to operations as the user. */
export interface ConsoleCallerUser {
  id: string
  name?: string
  email?: string
  emailVerified?: true
}

/**
 * Who sent a signed request. The key holder asserts it, so an app trusts it as much as it trusts the key.
 * - `via: "console"`: the ViteHub Console, for the signed-in `user`, in the `team` that linked the app. With
 *   `surface: "mcp"`, the ViteHub MCP of the Console called for the user: the app applies its MCP rules, and
 *   `confirmed: true` says that the person agreed to a destructive call. `readOnly: true` limits the call to operations
 *   that only read. `sections` limits the call to these Console sections, inside the sections that the app grants: a
 *   section id, or `"<section>:read"` to only read it. A caller with `sections` signs with `vitehub-signature-v2`.
 * - `via: "cli"`: the `vitehub` CLI, or another tool with a private key. It has no user.
 *
 * An app ignores the fields that it does not know, so a newer Console can add fields. A new field can only add
 * information: an older app skips it. A field that restricts the call needs a new signature version.
 */
export type ConsoleCaller =
  | { via: "console", user: ConsoleCallerUser, team?: { id: string, role?: string }, surface?: "mcp" | "cli", confirmed?: true, readOnly?: true, sections?: readonly string[] }
  | { via: "cli" }

export function isVerifiedConsoleOwner(role: string | undefined, emailVerified: unknown): boolean {
  return emailVerified === true && Boolean(role?.split(",").includes("owner"))
}

/** A private key and the name that the app knows its public key by. */
export interface ConsoleSigningKey {
  /** The `<NAME>` of `VITEHUB_CONSOLE_KEY_<NAME>`, such as `CONSOLE_3F9A12BC` or `CI`. */
  name: string
  /** The 32-byte Ed25519 seed, base64url. */
  privateKey: string
}

/** The codes of a refused signature. `500` codes are setup errors of the app, `401` codes are errors of the request. */
export type ConsoleSignatureCode =
  | "CONSOLE_KEY_MALFORMED"
  | "CONSOLE_KEY_NOT_CONFIGURED"
  | "CONSOLE_KEY_UNKNOWN"
  | "CONSOLE_SIGNATURE_BODY"
  | "CONSOLE_SIGNATURE_INVALID"
  | "CONSOLE_SIGNATURE_MISSING"
  | "CONSOLE_SIGNATURE_ORIGIN"
  | "CONSOLE_SIGNATURE_STALE"

export interface ConsoleSignatureFailure {
  ok: false
  code: ConsoleSignatureCode
  message: string
  status: 401 | 500
}

/** A signature that matched. `bodySha256` is the digest that it covers: the reader of the body must compare it. */
export interface ConsoleSignatureMatch {
  ok: true
  caller: ConsoleCaller
  key: string
  bodySha256: string
}

const base64urlPattern = /^[\w-]*$/
const base64urlRem2Last = "AQgw"
const base64urlRem3Last = "AEIMQUYcgkosw048"

type Base64Uint8Array = Uint8Array & {
  toBase64?(options?: { alphabet?: "base64" | "base64url", omitPadding?: boolean }): string
}

type Base64Uint8ArrayConstructor = typeof Uint8Array & {
  fromBase64?(value: string, options?: { alphabet?: "base64" | "base64url", lastChunkHandling?: "loose" | "strict" | "stop-before-partial" }): Uint8Array<ArrayBuffer>
}

const uint8ArrayWithBase64: Base64Uint8ArrayConstructor = Uint8Array

function base64url(bytes: Base64Uint8Array): string {
  if (bytes.toBase64) return bytes.toBase64({ alphabet: "base64url", omitPadding: true })
  if (typeof Buffer !== "undefined") return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64url")
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64url(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (!base64urlPattern.test(value)) return undefined
  const remainder = value.length & 3
  if (remainder === 1) return undefined
  if (remainder === 2 && !base64urlRem2Last.includes(value[value.length - 1]!)) return undefined
  if (remainder === 3 && !base64urlRem3Last.includes(value[value.length - 1]!)) return undefined
  if (uint8ArrayWithBase64.fromBase64) {
    const padded = remainder === 2 ? `${value}==` : remainder === 3 ? `${value}=` : value
    return uint8ArrayWithBase64.fromBase64(padded, { alphabet: "base64url", lastChunkHandling: "strict" })
  }
  if (typeof Buffer !== "undefined") {
    const buffer = Buffer.from(value, "base64url")
    return buffer.buffer instanceof ArrayBuffer ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer)
  }
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

function bytesOf(body: string | ArrayBuffer | Uint8Array): Uint8Array<ArrayBuffer> {
  if (typeof body === "string") return encoder.encode(body)
  if (!(body instanceof Uint8Array)) return new Uint8Array(body)
  return body.buffer instanceof ArrayBuffer ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength) : new Uint8Array(body)
}

/** The SHA-256 of the exact body bytes, base64url. A request without a body hashes zero bytes. */
export async function consoleBodySha256(body: string | ArrayBuffer | Uint8Array = ""): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytesOf(body))))
}

/** The text that the signature covers. Fields are joined with `\n`. */
export function consoleSignedText(fields: { method: string, target: string, origin: string, timestamp: string, key: string, bodySha256: string, caller: string, version?: typeof consoleSignatureVersion | typeof consoleSectionsSignatureVersion }): string {
  return [fields.version ?? consoleSignatureVersion, fields.method.toUpperCase(), fields.target, fields.origin, fields.timestamp, fields.key, fields.bodySha256, fields.caller].join("\n")
}

function requestTarget(url: URL): string {
  return `${url.pathname}${url.search}`
}

/** Whether a name can be the `<NAME>` of `VITEHUB_CONSOLE_KEY_<NAME>`: up to 64 of `A-Z`, `0-9`, and `_`. */
export function isConsoleKeyName(name: string): boolean {
  return keyNamePattern.test(name)
}

type ConsoleSubtleCrypto = typeof crypto.subtle
type ConsoleVerifyKey = Awaited<ReturnType<ConsoleSubtleCrypto["importKey"]>>

interface CachedPublicKey {
  raw: Uint8Array<ArrayBuffer>
  cryptoKey?: Promise<ConsoleVerifyKey>
  subtle?: ConsoleSubtleCrypto
}

const maxCachedPublicKeys = 64
const publicKeyByEncoded = new Map<string, CachedPublicKey>()

function cachePublicKey(encoded: string, raw: Uint8Array<ArrayBuffer>): CachedPublicKey {
  const entry: CachedPublicKey = { raw }
  if (publicKeyByEncoded.size >= maxCachedPublicKeys) {
    const oldest = publicKeyByEncoded.keys().next().value
    if (oldest !== undefined) publicKeyByEncoded.delete(oldest)
  }
  publicKeyByEncoded.set(encoded, entry)
  return entry
}

function importVerifyKey(publicKey: Uint8Array<ArrayBuffer>): Promise<ConsoleVerifyKey> {
  const subtle = crypto.subtle
  if (publicKey.byteLength !== 32) return subtle.importKey("raw", publicKey, ed25519, false, ["verify"])
  const encoded = base64url(publicKey)
  const entry = publicKeyByEncoded.get(encoded) ?? cachePublicKey(encoded, new Uint8Array(publicKey))
  if (entry.cryptoKey && entry.subtle === subtle) return entry.cryptoKey
  const pending = subtle.importKey("raw", entry.raw, ed25519, false, ["verify"]).catch((error) => {
    if (entry.cryptoKey === pending) entry.cryptoKey = undefined
    throw error
  })
  entry.cryptoKey = pending
  entry.subtle = subtle
  return pending
}

/** The 32 bytes of a public key, or `undefined` when the value is not a base64url raw Ed25519 public key. */
export function readConsolePublicKey(value: string): Uint8Array<ArrayBuffer> | undefined {
  const trimmed = value.trim()
  const cached = publicKeyByEncoded.get(trimmed)
  if (cached) return cached.raw.slice()
  const bytes = fromBase64url(trimmed)
  if (bytes?.length !== 32) return undefined
  return cachePublicKey(trimmed, bytes).raw.slice()
}

type ConsoleSignKey = Awaited<ReturnType<ConsoleSubtleCrypto["importKey"]>>

interface CachedPrivateKey {
  cryptoKey: Promise<ConsoleSignKey>
  subtle: ConsoleSubtleCrypto
}

const maxCachedPrivateKeys = 64
const privateKeyBySeed = new Map<string, CachedPrivateKey>()

async function importPrivateKey(seed: string): Promise<ConsoleSignKey> {
  const trimmed = seed.trim()
  const subtle = crypto.subtle
  const cached = privateKeyBySeed.get(trimmed)
  if (cached && cached.subtle === subtle) {
    privateKeyBySeed.delete(trimmed)
    privateKeyBySeed.set(trimmed, cached)
    return await cached.cryptoKey
  }
  const bytes = fromBase64url(trimmed)
  if (bytes?.length !== 32) throw internalErrorDiagnostics.INTERNAL_CONSOLE_PRIVATE_KEY_INVALID()
  const der = new Uint8Array(pkcs8Prefix.length + 32)
  der.set(pkcs8Prefix)
  der.set(bytes, pkcs8Prefix.length)
  const entry: CachedPrivateKey = {
    cryptoKey: subtle.importKey("pkcs8", der, ed25519, false, ["sign"]).catch((error) => {
      if (privateKeyBySeed.get(trimmed) === entry) privateKeyBySeed.delete(trimmed)
      throw error
    }),
    subtle,
  }
  privateKeyBySeed.delete(trimmed)
  if (privateKeyBySeed.size >= maxCachedPrivateKeys) {
    const oldest = privateKeyBySeed.keys().next().value
    if (oldest !== undefined) privateKeyBySeed.delete(oldest)
  }
  privateKeyBySeed.set(trimmed, entry)
  return await entry.cryptoKey
}

/** A new key pair: the public key for the app, the private key (the seed) for the caller. Both are base64url. */
export async function createConsoleKeyPair(): Promise<{ publicKey: string, privateKey: string }> {
  const pair = await crypto.subtle.generateKey(ed25519, true, ["sign", "verify"])
  invariant("privateKey" in pair, "Ed25519 generateKey() returns a key pair")
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
  return { privateKey: base64url(pkcs8.slice(-32)), publicKey: base64url(publicKey) }
}

/** Bytes as base64url without padding, the encoding of every key, digest, and signature of the Console. */
export function encodeConsoleBase64url(bytes: Uint8Array): string {
  return base64url(bytes)
}

/** The bytes of a base64url value, or `undefined` when it is not canonical base64url without padding. */
export function decodeConsoleBase64url(value: string): Uint8Array<ArrayBuffer> | undefined {
  return fromBase64url(value)
}

/** The Ed25519 signature of `bytes` with a Console private key, base64url. Other signed formats, such as Site access tokens, build on it. */
export async function signConsoleBytes(key: ConsoleSigningKey, bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (!isConsoleKeyName(key.name)) throw internalErrorDiagnostics.INTERNAL_CONSOLE_KEY_NAME_INVALID({ name: key.name })
  return base64url(new Uint8Array(await crypto.subtle.sign(ed25519, await importPrivateKey(key.privateKey), bytes)))
}

/** Whether `signature`, base64url, is the Ed25519 signature of `bytes` with `publicKey`. A malformed key or signature does not match. */
export async function verifyConsoleBytes(publicKey: Uint8Array<ArrayBuffer>, signature: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  const decoded = fromBase64url(signature)
  if (decoded?.length !== 64) return false
  try {
    return await crypto.subtle.verify(ed25519, await importVerifyKey(publicKey), decoded, bytes)
  }
  catch {
    return false
  }
}

/** The `x-vitehub-caller` value of a caller: its JSON as base64url. */
export function encodeConsoleCaller(caller: ConsoleCaller): string {
  return base64url(encoder.encode(JSON.stringify(caller)))
}

function callerSections(value: unknown): readonly string[] | undefined | false {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > consoleCallerSectionsLimit) return false
  const sections: unknown[] = value
  if (!sections.every((section): section is string => typeof section === "string" && consoleCallerSectionPattern.test(section))) return false
  return [...new Set(sections)]
}

function optionalText(value: unknown, maximum = 512): string | undefined | false {
  if (value === undefined) return undefined
  return String(value) === value && value.length > 0 && value.length <= maximum ? value : false
}

/**
 * Read an `x-vitehub-caller` value. Returns `undefined` for anything that is not one of the {@link ConsoleCaller} forms.
 * Fields that this version does not know are ignored, so a newer Console can still call this app. A known field with a
 * value that this version does not know, such as another `surface`, is refused: the app cannot apply its rules.
 */
export function decodeConsoleCaller(value: string): ConsoleCaller | undefined {
  if (value.length > maximumSectionedCallerLength) return undefined
  const bytes = fromBase64url(value)
  if (!bytes) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(decoder.decode(bytes))
  }
  catch {
    return undefined
  }
  if (!isRecord(parsed) || (parsed.sections === undefined && value.length > maximumCallerLength)) return undefined
  if (parsed.via === "cli") return parsed.user === undefined && parsed.sections === undefined ? { via: "cli" } : undefined
  if (parsed.via !== "console" || !isRecord(parsed.user)) return undefined
  if ((parsed.surface !== undefined && parsed.surface !== "mcp" && parsed.surface !== "cli") || (parsed.confirmed !== undefined && (parsed.confirmed !== true || parsed.surface === undefined))) return undefined
  if (parsed.readOnly !== undefined && parsed.readOnly !== true) return undefined
  const call = parsed.surface ? { surface: parsed.surface, ...(parsed.confirmed === true ? { confirmed: true as const } : {}) } : {}
  const readOnly = parsed.readOnly === true ? { readOnly: true as const } : {}
  const sections = callerSections(parsed.sections)
  if (sections === false) return undefined
  const limits = { ...readOnly, ...(sections ? { sections } : {}) }
  const id = optionalText(parsed.user.id)
  const name = optionalText(parsed.user.name)
  const email = optionalText(parsed.user.email)
  if (!id || name === false || email === false) return undefined
  const user: ConsoleCallerUser = { id, ...(name ? { name } : {}), ...(email ? { email, ...(parsed.user.emailVerified === true ? { emailVerified: true } : {}) } : {}) }
  if (parsed.team === undefined) return { via: "console", user, ...call, ...limits }
  if (!isRecord(parsed.team)) return undefined
  const teamId = optionalText(parsed.team.id)
  const role = optionalText(parsed.team.role)
  if (!teamId || role === false) return undefined
  return { via: "console", user, team: { id: teamId, ...(role ? { role } : {}) }, ...call, ...limits }
}

/**
 * Sign one request. `url` is the full URL that the request goes to, and `body` is the exact body that it sends. Returns
 * the two headers to add: `x-vitehub-signature` and `x-vitehub-caller`.
 */
export async function signConsoleRequest(options: { body?: string | ArrayBuffer | Uint8Array, caller: ConsoleCaller, key: ConsoleSigningKey, method: string, now?: number, url: string | URL }): Promise<Record<string, string>> {
  if (!isConsoleKeyName(options.key.name)) throw internalErrorDiagnostics.INTERNAL_CONSOLE_KEY_NAME_INVALID({ name: options.key.name })
  const url = new URL(options.url)
  const timestamp = String(Math.floor((options.now ?? Date.now()) / 1_000))
  const bodySha256 = await consoleBodySha256(options.body)
  const caller = encodeConsoleCaller(options.caller)
  const sectioned = options.caller.via === "console" && options.caller.sections !== undefined
  const version = sectioned ? consoleSectionsSignatureVersion : consoleSignatureVersion
  const text = consoleSignedText({ bodySha256, caller, key: options.key.name, method: options.method, origin: url.origin, target: requestTarget(url), timestamp, version })
  const signature = new Uint8Array(await crypto.subtle.sign(ed25519, await importPrivateKey(options.key.privateKey), encoder.encode(text)))
  return {
    [consoleCallerHeader]: caller,
    [consoleSignatureHeader]: `key=${options.key.name}, t=${timestamp}, origin=${url.origin}, body=${bodySha256}, ${sectioned ? "v2" : "v1"}=${base64url(signature)}`,
  }
}

/** Whether a request carries a Console signature. */
export function hasConsoleSignature(headers: Headers): boolean {
  return headers.has(consoleSignatureHeader)
}

function failure(code: ConsoleSignatureCode, message: string, status: 401 | 500 = 401): ConsoleSignatureFailure {
  return { code, message, ok: false, status }
}

/** The public keys of an env, by name, or the failure for an env without any, or with one that is not a key. */
export function readConsolePublicKeys(env: Readonly<Record<string, unknown>>): Map<string, Uint8Array<ArrayBuffer>> | ConsoleSignatureFailure {
  const matching: string[] = []
  for (const variable in env) {
    if (variable.startsWith(consolePublicKeyPrefix) && Object.hasOwn(env, variable)) matching.push(variable)
  }
  if (matching.length > 1) matching.sort()
  const keys = new Map<string, Uint8Array<ArrayBuffer>>()
  for (const variable of matching) {
    const name = variable.slice(consolePublicKeyPrefix.length)
    const value = env[variable]
    if (String(value) !== value || !value.trim()) continue
    const key = isConsoleKeyName(name) ? readConsolePublicKey(value) : undefined
    if (!key) {
      return failure("CONSOLE_KEY_MALFORMED", `\`${variable}\` is not an Ed25519 public key: the value must be 43 base64url characters (32 raw bytes) and the name 1 to 64 of A-Z, 0-9, and _. The app refuses every Console request until it is fixed.`, 500)
    }
    keys.set(name, key)
  }
  if (!keys.size) return failure("CONSOLE_KEY_NOT_CONFIGURED", `\`console: true\` needs at least one \`${consolePublicKeyPrefix}<NAME>\` variable in the server environment, and none is set.`, 500)
  return keys
}

function signatureFields(header: string): { key: string, t: string, origin: string, body: string, version: "v1" | "v2", signature: string } | undefined {
  const fields: Record<string, string> = {}
  for (const part of header.split(",")) {
    const separator = part.indexOf("=")
    if (separator === -1) return undefined
    const name = part.slice(0, separator).trim()
    if (!["key", "t", "origin", "body", "v1", "v2"].includes(name) || Object.hasOwn(fields, name)) return undefined
    fields[name] = part.slice(separator + 1).trim()
  }
  const { body, key, origin, t, v1, v2 } = fields
  if (v1 !== undefined && v2 !== undefined) return undefined
  const signature = v1 ?? v2
  return body && key && origin && t && signature ? { body, key, origin, t, version: v1 === undefined ? "v2" : "v1", signature } : undefined
}

/**
 * Check the signature of a request before its body is read. `origin` is the origin that the app serves, such as its
 * configured public URL. `keys` comes from {@link readConsolePublicKeys}. A match returns the signed body digest: the
 * reader of the body compares it with {@link consoleBodySha256} of the bytes it reads, before it acts on them.
 */
export async function verifyConsoleSignature(options: { headers: Headers, keys: ReadonlyMap<string, Uint8Array<ArrayBuffer>>, method: string, now?: number, origin: string, url: string | URL }): Promise<ConsoleSignatureMatch | ConsoleSignatureFailure> {
  const header = options.headers.get(consoleSignatureHeader)
  if (header === null) return failure("CONSOLE_SIGNATURE_MISSING", "This request is not signed.")
  const fields = signatureFields(header)
  const callerValue = options.headers.get(consoleCallerHeader) ?? ""
  const caller = decodeConsoleCaller(callerValue)
  const bodyDigest = fields ? fromBase64url(fields.body) : undefined
  const signature = fields ? fromBase64url(fields.signature) : undefined
  if (!fields || !isConsoleKeyName(fields.key) || !timestampPattern.test(fields.t) || bodyDigest?.length !== 32 || signature?.length !== 64) {
    return failure("CONSOLE_SIGNATURE_INVALID", `The \`${consoleSignatureHeader}\` header is malformed.`)
  }
  if (!caller) return failure("CONSOLE_SIGNATURE_INVALID", `The \`${consoleCallerHeader}\` header names a caller that this app does not know. A newer Console or CLI may send it: upgrade vite-hub in the app.`)
  const sectioned = caller.via === "console" && caller.sections !== undefined
  if (sectioned !== (fields.version === "v2")) {
    return failure("CONSOLE_SIGNATURE_INVALID", sectioned ? "A caller with sections must sign with vitehub-signature-v2 (`v2=`)." : "A vitehub-signature-v2 (`v2=`) signature needs a caller with sections.")
  }
  const now = Math.floor((options.now ?? Date.now()) / 1_000)
  const skew = now - Number(fields.t)
  if (Math.abs(skew) > consoleSignatureWindowSeconds) {
    const minutes = Math.round(Math.abs(skew) / 60)
    return failure("CONSOLE_SIGNATURE_STALE", `The request was signed ${skew > 0 ? `${minutes} minutes ago` : `${minutes} minutes in the future`}. The app accepts ${consoleSignatureWindowSeconds / 60} minutes either way.`)
  }
  const origin = new URL(options.origin).origin
  if (fields.origin !== origin) return failure("CONSOLE_SIGNATURE_ORIGIN", `The request was signed for ${fields.origin}, and this app is ${origin}.`)
  const publicKey = options.keys.get(fields.key)
  if (!publicKey) return failure("CONSOLE_KEY_UNKNOWN", `The request was signed with the key \`${fields.key}\`, and this app has no \`${consolePublicKeyPrefix}${fields.key}\`.`)
  const text = consoleSignedText({ bodySha256: fields.body, caller: callerValue, key: fields.key, method: options.method, origin, target: requestTarget(new URL(options.url)), timestamp: fields.t, version: fields.version === "v2" ? consoleSectionsSignatureVersion : consoleSignatureVersion })
  let matched = false
  try {
    const key = await importVerifyKey(publicKey)
    matched = await crypto.subtle.verify(ed25519, key, signature, encoder.encode(text))
  }
  catch {
    matched = false
  }
  if (!matched) return failure("CONSOLE_SIGNATURE_INVALID", `The signature does not match the request, or it was made with another key than \`${consolePublicKeyPrefix}${fields.key}\`.`)
  return { bodySha256: fields.body, caller, key: fields.key, ok: true }
}

/**
 * The signing key of a CLI from its env: the one `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>` variable. Returns `undefined`
 * without one. Throws a coded error when there are several, or when the value is not a 32-byte seed.
 */
export function readConsoleSigningKey(env: Readonly<Record<string, string | undefined>>): ConsoleSigningKey | undefined {
  const variables = Object.keys(env).filter(name => name.startsWith(consolePrivateKeyPrefix) && env[name]?.trim()).sort()
  if (!variables.length) return undefined
  if (variables.length > 1) throw internalErrorDiagnostics.INTERNAL_CONSOLE_PRIVATE_KEY_VARIABLES_MULTIPLE({ prefix: consolePrivateKeyPrefix, variables: variables.join(", ") })
  const variable = variables[0]!
  const name = variable.slice(consolePrivateKeyPrefix.length)
  const privateKey = env[variable]!.trim()
  if (!isConsoleKeyName(name) || fromBase64url(privateKey)?.length !== 32) {
    throw internalErrorDiagnostics.INTERNAL_CONSOLE_PRIVATE_KEY_VARIABLE_INVALID({ variable })
  }
  return { name, privateKey }
}

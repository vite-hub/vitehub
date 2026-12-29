import { internalErrorDiagnostics } from "./error-diagnostics.ts"

const secretEncoder = new TextEncoder()

/**
 * Compares a request value with an expected secret in constant time for the length of `expected`. Returns `false`
 * when either value is missing or empty. It uses no Node API, so it also runs in Worker runtimes.
 */
export function isViteHubSecretEqual(actual: string | null | undefined, expected: string | null | undefined): boolean {
  if (!actual || !expected) return false
  const left = secretEncoder.encode(actual)
  const right = secretEncoder.encode(expected)
  let difference = left.length ^ right.length
  for (let index = 0; index < right.length; index += 1) difference |= (left[index] ?? 0) ^ right[index]!
  return difference === 0
}

/**
 * Compares the token of a `Bearer` `Authorization` header with an expected secret in constant time. The scheme is
 * case-insensitive. Returns `false` for another scheme or a missing value.
 */
export function isViteHubBearerSecretEqual(authorization: string | null | undefined, expected: string | null | undefined): boolean {
  return isViteHubSecretEqual(/^Bearer\s+(.+)$/i.exec(authorization ?? "")?.[1], expected)
}

/** The shortest root secret that `deriveViteHubSecret()` accepts. `openssl rand -base64 32` prints 44 characters. */
export const viteHubSecretMinimumLength = 32

/** HKDF salt for every ViteHub-derived secret. A different salt than Nuxt's keeps both derivations apart for one shared root. */
export const viteHubSecretSalt = "vitehub"

const viteHubSecretSaltBytes = secretEncoder.encode(viteHubSecretSalt)
const derivedSecretCache = new Map<string, Promise<string>>()
const derivedSecretCacheLimit = 64

const hexTable: readonly string[] = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"))

function bytesToHex(bytes: Uint8Array): string {
  let out = ""
  for (let index = 0; index < bytes.length; index += 1) out += hexTable[bytes[index]!]!
  return out
}

function hex(buffer: ArrayBuffer): string {
  return bytesToHex(new Uint8Array(buffer))
}

/** Reads the root app secret, `VITEHUB_SECRET`, from an env record. Returns `undefined` when it is not a non-empty string. */
export function readViteHubSecret(env: Readonly<Record<string, unknown>>): string | undefined {
  const value = env.VITEHUB_SECRET
  return typeof value === "string" && value ? value : undefined
}

/**
 * Derives a 32-byte secret for one purpose from the root secret, hex-encoded. It uses HKDF-SHA256 with the salt
 * `vitehub` and the purpose as `info`. The result is stable while the root is unchanged and distinct for every purpose.
 * Throws a coded error when the root is shorter than 32 characters or the purpose is empty. It uses no Node API.
 */
export async function deriveViteHubSecret(root: string, purpose: string): Promise<string> {
  if (root.length < viteHubSecretMinimumLength) {
    throw internalErrorDiagnostics.INTERNAL_SECRET_TOO_SHORT({ minimum: viteHubSecretMinimumLength })
  }
  if (!purpose) throw internalErrorDiagnostics.INTERNAL_SECRET_PURPOSE_MISSING()
  const cacheKey = `${root.length}:${root}\0${purpose}`
  const cached = derivedSecretCache.get(cacheKey)
  if (cached) {
    derivedSecretCache.delete(cacheKey)
    derivedSecretCache.set(cacheKey, cached)
    return cached
  }
  const pending = (async () => {
    const key = await globalThis.crypto.subtle.importKey("raw", secretEncoder.encode(root), "HKDF", false, ["deriveBits"])
    return hex(await globalThis.crypto.subtle.deriveBits({
      hash: "SHA-256",
      info: secretEncoder.encode(purpose),
      name: "HKDF",
      salt: viteHubSecretSaltBytes,
    }, key, 256))
  })().catch((error) => {
    if (derivedSecretCache.get(cacheKey) === pending) derivedSecretCache.delete(cacheKey)
    throw error
  })
  if (derivedSecretCache.size >= derivedSecretCacheLimit) {
    const oldest = derivedSecretCache.keys().next().value
    if (oldest !== undefined) derivedSecretCache.delete(oldest)
  }
  derivedSecretCache.set(cacheKey, pending)
  return pending
}

/** How a webhook signs its body with HMAC-SHA256. GitHub is `{ prefix: "sha256=" }`. */
export interface ViteHubHmacSignatureFormat {
  /** The text before the digest in the header, such as `sha256=`. Default: none. */
  prefix?: string
  /** The digest encoding. Default: `hex`, compared without case. */
  encoding?: "hex" | "base64"
  /** How the secret becomes the key. `base64` decodes it, and a secret that does not decode fails. Default: `utf8`. */
  secretEncoding?: "utf8" | "base64"
}

/** The format of GitHub's `X-Hub-Signature-256` header. */
export const githubHmacSignatureFormat: ViteHubHmacSignatureFormat = Object.freeze({ prefix: "sha256=" })

/** Decodes a canonical base64 key. Returns `undefined` for malformed or empty input, so verification fails closed. */
export function decodeViteHubBase64Key(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 === 1) return undefined
  let binary: string
  try {
    binary = atob(value)
  }
  catch {
    return undefined
  }
  if (!binary.length || btoa(binary).replace(/=+$/, "") !== value.replace(/=+$/, "")) return undefined
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

type HmacKeyPromise = ReturnType<typeof globalThis.crypto.subtle.importKey>

const hmacKeyCache = new Map<string, HmacKeyPromise>()
const hmacKeyCacheLimit = 64

function importHmacKey(key: string | Uint8Array<ArrayBuffer>): HmacKeyPromise {
  const cacheKey = typeof key === "string" ? `s:${key}` : `b:${bytesToHex(key)}`
  const cached = hmacKeyCache.get(cacheKey)
  if (cached) {
    hmacKeyCache.delete(cacheKey)
    hmacKeyCache.set(cacheKey, cached)
    return cached
  }
  const raw = typeof key === "string" ? secretEncoder.encode(key) : key
  const pending = globalThis.crypto.subtle.importKey("raw", raw, { hash: "SHA-256", name: "HMAC" }, false, ["sign"]).catch((error) => {
    if (hmacKeyCache.get(cacheKey) === pending) hmacKeyCache.delete(cacheKey)
    throw error
  })
  if (hmacKeyCache.size >= hmacKeyCacheLimit) {
    const oldest = hmacKeyCache.keys().next().value
    if (oldest !== undefined) hmacKeyCache.delete(oldest)
  }
  hmacKeyCache.set(cacheKey, pending)
  return pending
}

/** The HMAC-SHA256 of `value`. It uses Web Crypto, so it also runs in Worker runtimes. */
export async function viteHubHmacSha256(key: string | Uint8Array<ArrayBuffer>, value: string | ArrayBuffer | Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const data = typeof value === "string" ? secretEncoder.encode(value) : value
  const cryptoKey = await importHmacKey(key)
  return new Uint8Array(await globalThis.crypto.subtle.sign("HMAC", cryptoKey, data))
}

/**
 * Checks a webhook signature header of the form `<prefix><digest>`, where the digest is the HMAC-SHA256 of the raw
 * body. It compares in constant time. Returns `false` for a missing header, an empty secret, or a key that does not
 * decode. Pass `githubHmacSignatureFormat` for GitHub's `X-Hub-Signature-256`. It uses no Node API.
 */
export async function verifyViteHubHmacSignature(
  secret: string | null | undefined,
  header: string | null | undefined,
  body: string | ArrayBuffer | Uint8Array<ArrayBuffer>,
  format: ViteHubHmacSignatureFormat = {},
): Promise<boolean> {
  const prefix = format.prefix ?? ""
  if (!secret || !header || !header.startsWith(prefix)) return false
  const key = format.secretEncoding === "base64" ? decodeViteHubBase64Key(secret) : secret
  if (!key) return false
  const digest = await viteHubHmacSha256(key, body)
  const received = header.slice(prefix.length)
  if (format.encoding === "base64") return isViteHubSecretEqual(received, btoa(String.fromCharCode(...digest)))
  return isViteHubSecretEqual(received.toLowerCase(), hex(digest.buffer))
}

/** How old a signed Stripe timestamp can be, in seconds, when the caller sets no tolerance. Stripe's SDKs use 300. */
export const stripeSignatureToleranceSeconds = 300

/**
 * Checks a `Stripe-Signature` header: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. Any matching `v1`
 * passes, as Stripe sends one for each active secret while you roll a secret. A timestamp older than
 * `toleranceSeconds` before `receivedAt` (milliseconds, default now) fails. It compares in constant time and uses no
 * Node API.
 */
export async function verifyViteHubStripeSignature(
  secret: string | null | undefined,
  header: string | null | undefined,
  body: Uint8Array,
  options: { receivedAt?: number, toleranceSeconds?: number } = {},
): Promise<boolean> {
  const toleranceSeconds = options.toleranceSeconds ?? stripeSignatureToleranceSeconds
  if (!secret || !header || !Number.isFinite(toleranceSeconds) || toleranceSeconds < 0) return false
  let timestamp: string | undefined
  let signatureCount = 0
  const signatures: string[] = []
  for (const part of header.split(",")) {
    const separator = part.indexOf("=")
    if (separator <= 0) continue
    const key = part.slice(0, separator).trim()
    const value = part.slice(separator + 1).trim()
    if (key === "t") timestamp = value
    else if (key === "v1") {
      if (++signatureCount > 32) return false
      if (/^[a-f0-9]{64}$/.test(value)) signatures.push(value)
    }
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || !signatures.length) return false
  const timestampSeconds = Number(timestamp)
  if (!Number.isSafeInteger(timestampSeconds)) return false
  if (Math.floor((options.receivedAt ?? Date.now()) / 1000) - timestampSeconds > toleranceSeconds) return false
  const prefix = secretEncoder.encode(`${timestamp}.`)
  const payload = new Uint8Array(prefix.length + body.length)
  payload.set(prefix)
  payload.set(body, prefix.length)
  const expected = hex((await viteHubHmacSha256(secret, payload)).buffer)
  let verified = false
  for (const signature of signatures) verified = isViteHubSecretEqual(signature, expected) || verified
  return verified
}

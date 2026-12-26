import { viteHubSecretMinimumLength } from "@vite-hub/internal/secret"
import { defineErrors, parseDuration } from "@vite-hub/runtime"

import { invalidRuntimeEnvValue } from "./core/errors.ts"
import { readRuntimeEnvValue } from "./internal/runtime-env.ts"
import { createSealUses, deleteSealUses, isSealUseCount, takeSealUse } from "./seal-uses.ts"
import { SecretEnv } from "./secret.ts"
import { deriveSecret } from "./server.ts"

import type { Duration, Result, ViteHubContext } from "@vite-hub/runtime"
import type { StandardSchemaV1 } from "./schema.ts"
import type { SealKey } from "./seal.ts"
import type { SealUsesDatabase } from "./seal-uses.ts"

export type { SealUsesDatabase } from "./seal-uses.ts"

const sealErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/env/diagnostics",
  codes: {
    // Runtime errors.
    ENV_SEAL_EXPIRED: {
      docs: "https://vitehub.dev/docs/env/diagnostics/env_seal_expired",
      why: ({ expiresAt }: { expiresAt: number }) => `The sealed value expired at ${new Date(expiresAt).toISOString()}.`,
      fix: "Seal a new value. Give `seal()` a longer `ttl` when the value must live longer.",
    },
    ENV_SEAL_INVALID: {
      docs: "https://vitehub.dev/docs/env/diagnostics/env_seal_invalid",
      why: "The string is not a sealed value, someone changed it, or another root secret sealed it.",
      fix: "Treat the string as untrusted and seal a new value. When you rotate `VITEHUB_SECRET`, put the old secret in `VITEHUB_SECRET_PREVIOUS`, so that values sealed with it still open until they expire.",
    },
    ENV_SEAL_SCHEMA_MISMATCH: {
      docs: "https://vitehub.dev/docs/env/diagnostics/env_seal_schema_mismatch",
      why: "The sealed value opened, but it does not match `schema`.",
      fix: "Read `error.cause` for the schema issues. A value sealed by an older deployment can have an older shape: seal a new value.",
    },
    ENV_SEAL_USED_UP: {
      docs: "https://vitehub.dev/docs/env/diagnostics/env_seal_used_up",
      why: "The sealed value was read as many times as its `uses` allow, so it is gone.",
      fix: "Seal a new value. Give `seal()` more `uses` when several people or requests must read it.",
    },
    ENV_SEAL_WRONG_PURPOSE: {
      docs: "https://vitehub.dev/docs/env/diagnostics/env_seal_wrong_purpose",
      why: ({ purpose }: { purpose: string }) => `The value was sealed for another purpose than "${purpose}".`,
      fix: "Pass the purpose that `seal()` used. Each purpose has its own key, so a value cannot pass as a value of another purpose.",
    },

    // Config errors.
    ENV_SEAL_ARGUMENT_INVALID: {
      docs: "https://vitehub.dev/docs/env/diagnostics/env_seal_argument_invalid",
      why: ({ problem }: { problem: string }) => problem,
      fix: "Pass a purpose such as \"my-app:upload\", a JSON value, a `ttl` as a duration such as \"15m\", `uses` as a positive integer with a `db`, and a `secret` of at least 32 characters, or a non-empty list of such secrets.",
    },
  },
})

/** The codes that `unseal()` returns. */
export type UnsealErrorCode = "ENV_SEAL_EXPIRED" | "ENV_SEAL_INVALID" | "ENV_SEAL_SCHEMA_MISMATCH" | "ENV_SEAL_USED_UP" | "ENV_SEAL_WRONG_PURPOSE"

export interface UnsealOptions {
  /** The request, so that on Cloudflare the root secret comes from its bindings. Without it, the active request's bindings. */
  event?: ViteHubContext
  /**
   * A root secret to use instead of `VITEHUB_SECRET`, of at least 32 characters. Use one for values that you store,
   * so that a rotation of `VITEHUB_SECRET` does not make them unreadable. To rotate it, pass a list: the new secret
   * first, then the old ones. `seal()` uses the first, and `unseal()` tries each in order.
   */
  secret?: string | SecretEnv<string> | readonly (string | SecretEnv<string>)[]
  /**
   * The database that counts the uses of a value sealed with `uses`, such as `db` from `vite-hub/database`. `unseal()`
   * needs it for such a value. SQLite, libSQL, D1, and Postgres work. It keeps a random id, the uses left, and the expiry, never
   * the value.
   */
  db?: SealUsesDatabase
}

export interface UnsealSchemaOptions<T> extends UnsealOptions {
  /** A Standard Schema, such as a Valibot or Zod schema. `unseal()` returns its output. */
  schema: StandardSchemaV1<T>
}

export interface SealOptions extends UnsealOptions {
  /**
   * How long until `unseal()` returns `ENV_SEAL_EXPIRED`, a duration such as `"15m"`. Without it, the value does not
   * expire. A number fails with `RUNTIME_DURATION_INVALID`.
   */
  ttl?: Duration
  /**
   * How many times `unseal()` can read the value. Each read takes one use atomically in `db`, so of two reads of the last
   * use, one gets the value and the other gets `ENV_SEAL_USED_UP`. Without it, the value opens any number of times.
   */
  uses?: number
}

/** Derives the key of a purpose. The generated `#vitehub/env/server` module passes one that also reads the development secret. */
export type SealSecretDerivation = (purpose: string, event: ViteHubContext | undefined, root: string | undefined) => Promise<string>

/** `seal()` and `unseal()` on one key derivation. */
export interface Sealing {
  seal: (purpose: string, value: unknown, options?: SealOptions) => Promise<string>
  unseal: (purpose: string, sealed: string, options?: UnsealOptions & { schema?: StandardSchemaV1 }) => Promise<Result<unknown, UnsealErrorCode>>
}

const version = 1
const countedVersion = 2
const headerLength = 13
const idLength = 16
const ivLength = 12
const tagLength = 16
const maxCachedFingerprints = 512
const maxCachedKeys = 256
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const hexBytes = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"))
const fingerprintCache = new Map<string, Uint8Array>()

function argumentError(problem: string): never {
  throw sealErrors.ENV_SEAL_ARGUMENT_INVALID({ problem })
}

function checkPurpose(purpose: unknown): asserts purpose is string {
  if (typeof purpose !== "string" || !purpose) argumentError("`purpose` must be a non-empty string.")
}

function checkJsonValue(value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return
  if (typeof value === "number" && Number.isFinite(value)) return
  if (typeof value !== "object" || value === null || ancestors.has(value)) {
    argumentError("`value` must contain only JSON values and no cycles.")
  }
  const array = Array.isArray(value)
  const prototype: unknown = Object.getPrototypeOf(value)
  if ((!array && prototype !== Object.prototype && prototype !== null) || Object.getOwnPropertySymbols(value).length) {
    argumentError("`value` must contain only plain JSON objects and arrays.")
  }
  ancestors.add(value)
  if (array) {
    if (Object.keys(value).length !== value.length) argumentError("`value` must not contain sparse arrays or extra array properties.")
    for (let index = 0; index < value.length; index++) {
      if (!Object.hasOwn(value, index)) argumentError("`value` must not contain sparse arrays.")
      checkJsonValue(value[index], ancestors)
    }
  }
  else {
    for (const member of Object.values(value)) checkJsonValue(member, ancestors)
  }
  ancestors.delete(value)
}

function rootSecret(secret: string | SecretEnv<string>): string {
  const value = secret instanceof SecretEnv ? secret.unseal() : secret
  if (typeof value !== "string" || value.length < viteHubSecretMinimumLength) {
    argumentError(`\`secret\` must be a string of at least ${viteHubSecretMinimumLength} characters, or a non-empty list of them.`)
  }
  return value
}

function rootSecrets(options: UnsealOptions, previous: boolean): (string | undefined)[] {
  const { secret } = options
  if (secret === undefined) return previous ? [undefined, ...previousSecrets(options.event)] : [undefined]
  const list = typeof secret === "string" || secret instanceof SecretEnv ? [secret] : secret
  if (!Array.isArray(list) || !list.length) argumentError("`secret` must be a string, a Secret Env value, or a non-empty list of them.")
  return list.map(rootSecret)
}

function previousSecrets(event: ViteHubContext | undefined): string[] {
  const value = readRuntimeEnvValue("VITEHUB_SECRET_PREVIOUS", event)
  if (typeof value !== "string") return []
  const secrets = value.split(",").map(secret => secret.trim()).filter(Boolean)
  if (secrets.some(secret => secret.length < viteHubSecretMinimumLength)) {
    throw invalidRuntimeEnvValue("env", `Each secret in VITEHUB_SECRET_PREVIOUS must be at least ${viteHubSecretMinimumLength} characters. Separate old secrets with a comma.`, "VITEHUB_SECRET_PREVIOUS")
  }
  return secrets
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ""
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[\w-]+$/.test(text)) return undefined
  try {
    return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0))
  }
  catch {
    return undefined
  }
}

function toHex(bytes: Uint8Array): string {
  let out = ""
  for (let index = 0; index < bytes.length; index++) out += hexBytes[bytes[index]!]!
  return out
}

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 97 && code <= 102) return code - 87
  if (code >= 65 && code <= 70) return code - 55
  return 0
}

function decodeHex(hex: string): Uint8Array<ArrayBuffer> {
  const length = hex.length >>> 1
  const raw = new Uint8Array(length)
  for (let index = 0; index < length; index++) {
    raw[index] = (hexNibble(hex.charCodeAt(index * 2)) << 4) | hexNibble(hex.charCodeAt(index * 2 + 1))
  }
  return raw
}

function usesDatabase(db: unknown, problem: string): SealUsesDatabase {
  if (typeof db !== "object" || db === null || (typeof Reflect.get(db, "all") !== "function" && typeof Reflect.get(db, "execute") !== "function")) argumentError(problem)
  // SAFETY: the check above found the `all()` or `execute()` method that SealUsesDatabase needs.
  return db as SealUsesDatabase
}

async function fingerprint(purpose: string): Promise<Uint8Array> {
  const cached = fingerprintCache.get(purpose)
  if (cached) return cached
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(purpose))).slice(0, 4)
  if (fingerprintCache.size >= maxCachedFingerprints) {
    const oldest = fingerprintCache.keys().next().value
    if (oldest !== undefined) fingerprintCache.delete(oldest)
  }
  fingerprintCache.set(purpose, digest)
  return digest
}

/** Builds `seal()` and `unseal()` on a key derivation. The generated `#vitehub/env/server` module uses it. */
export function createSealing(derive: SealSecretDerivation): Sealing {
  const keyCache = new Map<string, SealKey>()

  async function purposeKey(
    purpose: string,
    event: ViteHubContext | undefined,
    root: string | undefined,
  ): Promise<SealKey> {
    const effectiveRoot = root ?? readRuntimeEnvValue("VITEHUB_SECRET", event)
    const cacheKey = typeof effectiveRoot === "string" && effectiveRoot.length >= viteHubSecretMinimumLength
      ? `${root !== undefined ? "r" : "e"}:${effectiveRoot.length}:${effectiveRoot}\0${purpose}`
      : undefined
    if (cacheKey !== undefined) {
      const cached = keyCache.get(cacheKey)
      if (cached) return cached
    }
    const hex = await derive(`vitehub:seal:${purpose}`, event, root)
    const raw = decodeHex(hex)
    const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"])
    if (cacheKey !== undefined) {
      if (keyCache.size >= maxCachedKeys) {
        const oldest = keyCache.keys().next().value
        if (oldest !== undefined) keyCache.delete(oldest)
      }
      keyCache.set(cacheKey, key)
    }
    return key
  }

  return {
    async seal(purpose, value, options = {}) {
      checkPurpose(purpose)
      const ttl = options.ttl === undefined ? undefined : parseDuration(options.ttl, "ttl")
      if (ttl === 0) argumentError("`ttl` must be a positive duration such as \"15m\".")
      const { uses, db } = options
      if (uses !== undefined && !isSealUseCount(uses)) {
        argumentError("`uses` must be a positive integer.")
      }
      const usesDb = uses === undefined ? undefined : usesDatabase(db, "`uses` needs a `db`, such as `db` from `vite-hub/database`, that every instance of the app shares.")
      checkJsonValue(value)
      let json: string | undefined
      try {
        json = JSON.stringify(value)
      }
      catch (cause) {
        argumentError(`\`value\` cannot be serialized as JSON: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
      if (json === undefined) argumentError("`value` must be a JSON value, not undefined or a function.")
      const [root] = rootSecrets(options, false)

      const expiresAt = ttl === undefined ? 0 : Date.now() + ttl
      const header = new Uint8Array(uses === undefined ? headerLength : headerLength + idLength)
      header[0] = uses === undefined ? version : countedVersion
      header.set(await fingerprint(purpose), 1)
      new DataView(header.buffer).setFloat64(5, expiresAt)
      if (uses !== undefined && usesDb) {
        const id = crypto.getRandomValues(new Uint8Array(idLength))
        header.set(id, headerLength)
        await createSealUses(usesDb, toHex(id), uses, expiresAt || undefined)
      }
      const iv = crypto.getRandomValues(new Uint8Array(ivLength))
      const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: header },
        await purposeKey(purpose, options.event, root),
        encoder.encode(json),
      ))
      const sealed = new Uint8Array(header.length + ivLength + ciphertext.length)
      sealed.set(header)
      sealed.set(iv, header.length)
      sealed.set(ciphertext, header.length + ivLength)
      return toBase64Url(sealed)
    },

    async unseal(purpose, sealed, options = {}) {
      checkPurpose(purpose)
      const [current, ...previous] = rootSecrets(options, true)
      const key = await purposeKey(purpose, options.event, current)
      const bytes = typeof sealed === "string" ? fromBase64Url(sealed) : undefined
      const counted = bytes?.[0] === countedVersion
      const length = counted ? headerLength + idLength : headerLength
      if (!bytes || bytes.length < length + ivLength + tagLength || (bytes[0] !== version && !counted)) {
        return [sealErrors.ENV_SEAL_INVALID(), undefined]
      }
      const header = bytes.subarray(0, length)
      const expected = await fingerprint(purpose)
      if (header[1] !== expected[0] || header[2] !== expected[1] || header[3] !== expected[2] || header[4] !== expected[3]) {
        return [sealErrors.ENV_SEAL_WRONG_PURPOSE({ purpose }), undefined]
      }
      const decrypt = (candidate: SealKey) => crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes.subarray(length, length + ivLength), additionalData: header },
        candidate,
        bytes.subarray(length + ivLength),
      ).catch(() => undefined)
      let plaintext = await decrypt(key)
      for (const root of previous) {
        if (plaintext) break
        plaintext = await decrypt(await purposeKey(purpose, options.event, root))
      }
      if (!plaintext) return [sealErrors.ENV_SEAL_INVALID(), undefined]
      const db = counted ? usesDatabase(options.db, "This value was sealed with `uses`. Pass the same `db` to `unseal()`, so that it can take a use.") : undefined
      const expiresAt = new DataView(header.buffer, header.byteOffset).getFloat64(5)
      const id = db && toHex(header.subarray(headerLength))
      if (expiresAt !== 0 && Date.now() >= expiresAt) {
        if (db && id) await deleteSealUses(db, id)
        return [sealErrors.ENV_SEAL_EXPIRED({ expiresAt }), undefined]
      }
      let value: unknown = JSON.parse(decoder.decode(plaintext))
      if (options.schema) {
        const result = await options.schema["~standard"].validate(value)
        if (result.issues) return [sealErrors.ENV_SEAL_SCHEMA_MISMATCH({ cause: result.issues }), undefined]
        value = result.value
      }
      if (db && id && !(await takeSealUse(db, id))) return [sealErrors.ENV_SEAL_USED_UP(), undefined]
      return [undefined, value]
    },
  }
}

const sealing = createSealing((purpose, event, root) => deriveSecret(purpose, { event, root }))

/**
 * Encrypts and signs a JSON value for one purpose, with a key that ViteHub derives from `VITEHUB_SECRET`.
 * Returns a URL-safe string that only `unseal()` with the same purpose can read.
 * Throws `ENV_REQUIRED_MISSING` when no root secret is set, and `ENV_SEAL_ARGUMENT_INVALID` for a bad argument.
 *
 * @example
 * const ticket = await seal("my-app:upload", { userId }, { ttl: "15m" })
 */
export function seal(purpose: string, value: unknown, options?: SealOptions): Promise<string> {
  return sealing.seal(purpose, value, options)
}

/**
 * Reads a value from `seal()`. Returns `[error, undefined]` with `ENV_SEAL_EXPIRED`, `ENV_SEAL_INVALID`,
 * `ENV_SEAL_SCHEMA_MISMATCH`, or `ENV_SEAL_WRONG_PURPOSE`, else `[undefined, value]`. Pass `schema` to check the value
 * and type it. It tries `VITEHUB_SECRET`, then each old secret in `VITEHUB_SECRET_PREVIOUS` (comma-separated), so
 * values sealed before a rotation still open. Throws when no root secret is set.
 *
 * @example
 * const [error, upload] = await unseal("my-app:upload", ticket, { schema: v.object({ userId: v.string() }) })
 */
export function unseal<T>(purpose: string, sealed: string, options: UnsealSchemaOptions<T>): Promise<Result<T, UnsealErrorCode>>
export function unseal(purpose: string, sealed: string, options?: UnsealOptions): Promise<Result<unknown, UnsealErrorCode>>
export function unseal(purpose: string, sealed: string, options?: UnsealOptions & { schema?: StandardSchemaV1 }): Promise<Result<unknown, UnsealErrorCode>> {
  return sealing.unseal(purpose, sealed, options)
}

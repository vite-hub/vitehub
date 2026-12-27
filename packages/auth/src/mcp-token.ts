import { defineErrors } from "@vite-hub/runtime"
import { verifyJwsAccessToken } from "better-auth/oauth2"

import { findAccessPolicyPlugin } from "./access-policy.ts"
import { authForRequest } from "./auth-instance.ts"
import { clientRequestOrigin } from "./client-request.ts"
import { mcpConsentClaim, mcpOAuthResources, mcpRegistrationPluginId } from "./mcp-config.ts"
import { trustsProxyHeaders } from "./runtime-options.ts"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isRecord } from "@vite-hub/internal/object"

import type { Result, ResultError } from "@vite-hub/runtime"

const mcpErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/auth/diagnostics",
  codes: {
    // Config errors. They throw because the Auth must change.
    AUTH_MCP_OAUTH_MISSING: {
      why: "The Auth has no MCP OAuth: its plugins do not include `jwt()` and `oauthProvider()` with `resources`.",
      fix: "Add `...mcpOAuth({ resource, loginPage })` from `vite-hub/auth/mcp` to the `plugins` of `defineAuth()`.",
    },

    // Runtime errors. `verifyMcpRequest()` and `deleteUnusedMcpClients()` return them as `[error, undefined]`.
    AUTH_MCP_TOKEN_MISSING: {
      why: "The request has no `Authorization: Bearer` access token.",
      fix: "Answer `401` with `WWW-Authenticate: Bearer resource_metadata=\"…\"`, so the MCP client starts the OAuth flow.",
    },
    AUTH_MCP_TOKEN_INVALID: {
      why: ({ detail }: McpTokenRefusal) => `The access token is not valid: ${detail}`,
      fix: "Answer `401` with `error=\"invalid_token\"`, so the MCP client signs in again.",
      data: ({ clientId, reason }: McpTokenRefusal): McpTokenInvalidData => ({ clientId, reason }),
    },
    AUTH_MCP_CLEANUP_FAILED: {
      why: "The Auth database could not list or delete OAuth clients.",
      fix: "Read `error.cause` for the database error, then run the cleanup again.",
    },
  },
})

/** Why `verifyMcpRequest()` refused a token, in `error.data.reason` of `AUTH_MCP_TOKEN_INVALID`. */
export const mcpTokenInvalidReasons = ["expired", "malformed", "wrong_resource", "no_keys", "sender_constrained", "user_gone", "not_allowed", "client_disabled", "grant_revoked", "session_ended"] as const

export type McpTokenInvalidReason = typeof mcpTokenInvalidReasons[number]

/** `error.data` of `AUTH_MCP_TOKEN_INVALID`. `clientId` is set when the token's signature and claims are valid. */
export type McpTokenInvalidData = {
  reason: McpTokenInvalidReason
  clientId: string | undefined
}

/** The `AUTH_MCP_TOKEN_INVALID` error. Check `code` to read `data.reason` and `data.clientId`. */
export type McpTokenInvalidError = ResultError<"AUTH_MCP_TOKEN_INVALID", McpTokenInvalidData>

/** The error of `verifyMcpRequest()`. Check `code` to read the typed `data`. */
export type VerifyMcpRequestError = McpTokenInvalidError | ResultError<"AUTH_MCP_TOKEN_MISSING", undefined>

/** The `[error, caller]` tuple of `verifyMcpRequest()`. */
export type VerifyMcpRequestResult =
  | [error: VerifyMcpRequestError, data: undefined]
  | [error: undefined, data: McpCaller]

type McpTokenResult = [error: McpTokenInvalidError, data: undefined] | [error: undefined, data: McpCaller]

interface McpTokenRefusal {
  reason: McpTokenInvalidReason
  detail: string
  clientId: string | undefined
}

export type McpOAuthErrorCode = "AUTH_MCP_CLEANUP_FAILED" | "AUTH_MCP_OAUTH_MISSING" | "AUTH_MCP_TOKEN_INVALID" | "AUTH_MCP_TOKEN_MISSING"

export const baseScopes: string[] = ["openid", "profile", "email", "offline_access"]

/** What the MCP helpers read from a Better Auth instance. `useAuth()` returns one. */
export interface McpOAuthAuth {
  $context: Promise<{
    baseURL: string
    options: { advanced?: unknown, plugins?: ReadonlyArray<{ id?: string, options?: unknown }> }
    internalAdapter: { findUserById: (id: string) => Promise<unknown> }
    adapter: {
      findOne: (input: { model: string, where: Array<{ field: string, value: string }> }) => Promise<unknown>
      findMany: (input: {
        model: string
        where: Array<{ field: string, operator?: "lt", value: Date } | { field: string, operator: "in", value: string[] }>
        select?: string[]
        limit?: number
      }) => Promise<unknown[]>
      count: (input: { model: string, where: Array<{ field: string, value: string }> }) => Promise<number>
      deleteMany: (input: {
        model: string
        where: Array<{ field: string, value: string } | { field: string, operator: "in", value: string[] }>
      }) => Promise<number>
    }
  }>
  api: {
    getJwks: (...args: never[]) => Promise<unknown>
    getOAuthServerConfig: (...args: never[]) => unknown
    getOpenIdConfig: (...args: never[]) => unknown
  }
}

interface ParsedResource {
  identifier: string
  origin: string
  path: string
  search: string
}

interface McpOAuthState {
  issuer: string
  resources: string[]
  parsedResources: readonly ParsedResource[]
  scopes: string[]
  trustProxyHeaders: boolean
}

const stateCache = new WeakMap<McpOAuthAuth, McpOAuthState>()

export async function stateOf(auth: McpOAuthAuth): Promise<McpOAuthState> {
  const cached = stateCache.get(auth)
  if (cached) return cached
  const context = await auth.$context
  const plugins = context.options.plugins ?? []
  const provider = plugins.find(plugin => plugin.id === "oauth-provider")?.options
  const resources = mcpOAuthResources(plugins)
  if (!resources.length) throw mcpErrors.AUTH_MCP_OAUTH_MISSING()
  const jwtOptions = plugins.find(plugin => plugin.id === "jwt")?.options
  const issuer = isRecord(jwtOptions) && isRecord(jwtOptions.jwt) && typeof jwtOptions.jwt.issuer === "string" ? jwtOptions.jwt.issuer : context.baseURL
  const scopes = isRecord(provider) && Array.isArray(provider.scopes) ? provider.scopes.filter((scope): scope is string => typeof scope === "string") : baseScopes
  const parsedResources = resources.map((identifier) => {
    const parsed = new URL(identifier)
    return { identifier, origin: parsed.origin, path: parsed.pathname.replace(/\/+$/, ""), search: parsed.search }
  })
  const state: McpOAuthState = { issuer: issuer.replace(/\/+$/, ""), parsedResources, resources, scopes, trustProxyHeaders: trustsProxyHeaders(context.options) }
  stateCache.set(auth, state)
  return state
}

export const pathOf = (url: string): string => new URL(url).pathname.replace(/\/+$/, "")

export const appAuth = (request: Pick<Request, "headers" | "url">): McpOAuthAuth => mcpOAuthAuth(authForRequest(request))

/** The app's Better Auth, as the MCP helpers read it. */
export function mcpOAuthAuth(auth: object): McpOAuthAuth {
  // SAFETY: The app's Better Auth has every member that McpOAuthAuth names once `mcpOAuth()` is installed.
  return auth as McpOAuthAuth
}

/** The person and the client of a valid MCP access token. */
export interface McpCaller {
  /** The Auth user, read again by the `sub` claim, so a deleted or banned person has no access. */
  user: { id: string, email?: string | null, name?: string | null, image?: string | null, [key: string]: unknown }
  /** The scopes that the person approved. */
  scopes: string[]
  /** The OAuth client id, from `azp` or `client_id`. */
  clientId: string
  /** The name the client registered, such as "Claude Code". */
  clientName: string | undefined
}

/** Options of {@link verifyMcpRequest}. */
export interface VerifyMcpRequestOptions {
  /** The Better Auth instance. Defaults to the app Auth for the request. */
  auth?: McpOAuthAuth
  /**
   * The resource that the token must name as its audience, or a list of which it must name one. Defaults to the
   * `mcpOAuth()` resource at the path of the request.
   */
  resource?: string | readonly string[]
}

const clockToleranceSeconds = 30
const jwksCacheTtlMs = 5 * 60 * 1000
const mcpCleanupConcurrency = 10
const d1InChunkSize = 90
const usageBatchLimit = 1000

const base64UrlPattern = /^[A-Za-z0-9_-]+$/
const textDecoder = new TextDecoder()
const textEncoder = new TextEncoder()

type SubtleCryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>

interface PublicJwk {
  alg?: string
  crv?: string
  e?: string
  ext?: boolean
  key_ops?: string[]
  kty?: string
  n?: string
  use?: string
  x?: string
  y?: string
}

interface CachedJwk {
  alg: string | undefined
  crv: string | undefined
  jwk: PublicJwk
  keyOps: readonly string[] | undefined
  kid: string | undefined
  kty: string | undefined
  use: string | undefined
  cryptoKey: SubtleCryptoKey | undefined
}

interface CachedJwks {
  jwks: { keys: Array<Record<string, string>> }
  keys: CachedJwk[]
  algorithms: string[]
  kids: Set<string>
  fetchedAt: number
  expiresAt: number
}

const jwksCache = new WeakMap<McpOAuthAuth, CachedJwks>()
const jwksInFlight = new WeakMap<McpOAuthAuth, Promise<CachedJwks | undefined>>()

function decodeBase64Url(segment: string): Uint8Array<ArrayBuffer> | undefined {
  if (!segment || !base64UrlPattern.test(segment)) return undefined
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(segment.length / 4) * 4, "=")
  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  }
  catch {
    return undefined
  }
}

function jwtHeaderKid(token: string): string | undefined {
  const dot = token.indexOf(".")
  if (dot <= 0) return undefined
  const bytes = decodeBase64Url(token.slice(0, dot))
  if (!bytes) return undefined
  try {
    const parsed: unknown = JSON.parse(textDecoder.decode(bytes))
    return isRecord(parsed) && typeof parsed.kid === "string" ? parsed.kid : undefined
  }
  catch {
    return undefined
  }
}

function parseJwks(jwks: unknown, now: number): CachedJwks | undefined {
  const rawKeys = isRecord(jwks) && Array.isArray(jwks.keys) ? jwks.keys.filter(isRecord) : []
  const algorithms = [...new Set(rawKeys.flatMap(key => typeof key.alg === "string" ? [key.alg] : []))]
  if (!algorithms.length) return undefined
  const kids = new Set(rawKeys.flatMap(key => typeof key.kid === "string" ? [key.kid] : []))
  const keys: CachedJwk[] = rawKeys.map(key => ({
    alg: typeof key.alg === "string" ? key.alg : undefined,
    crv: typeof key.crv === "string" ? key.crv : undefined,
    // SAFETY: Each entry in `jwks.keys` is a JSON Web Key object validated by `isRecord`.
    jwk: key as PublicJwk,
    keyOps: Array.isArray(key.key_ops) ? key.key_ops.filter((op): op is string => typeof op === "string") : undefined,
    kid: typeof key.kid === "string" ? key.kid : undefined,
    kty: typeof key.kty === "string" ? key.kty : undefined,
    use: typeof key.use === "string" ? key.use : undefined,
    cryptoKey: undefined,
  }))
  return {
    // SAFETY: The value has a `keys` array of JSON Web Keys, which is a JSON Web Key Set.
    jwks: jwks as { keys: Array<Record<string, string>> },
    keys,
    algorithms,
    kids,
    fetchedAt: now,
    expiresAt: now + jwksCacheTtlMs,
  }
}

type SubtleImportParams =
  | { name: "Ed25519" | "Ed448" }
  | { name: "ECDSA", namedCurve: "P-256" | "P-384" | "P-521" }
  | { name: "RSASSA-PKCS1-v1_5" | "RSA-PSS", hash: "SHA-256" | "SHA-384" | "SHA-512" }

type SubtleVerifyParams =
  | { name: "Ed25519" | "Ed448" | "RSASSA-PKCS1-v1_5" }
  | { name: "ECDSA", hash: "SHA-256" | "SHA-384" | "SHA-512" }
  | { name: "RSA-PSS", saltLength: 32 | 48 | 64 }

interface SubtleAlgSpec {
  importParams: SubtleImportParams
  verifyParams: SubtleVerifyParams
  kty: string
  crv?: string
}

function subtleAlgorithm(alg: string, crv: string | undefined): SubtleAlgSpec | undefined {
  switch (alg) {
    case "EdDSA":
      return crv === "Ed25519" || crv === "Ed448"
        ? { importParams: { name: crv }, verifyParams: { name: crv }, kty: "OKP", crv }
        : undefined
    case "ES256":
      return { importParams: { name: "ECDSA", namedCurve: "P-256" }, verifyParams: { name: "ECDSA", hash: "SHA-256" }, kty: "EC", crv: "P-256" }
    case "ES384":
      return { importParams: { name: "ECDSA", namedCurve: "P-384" }, verifyParams: { name: "ECDSA", hash: "SHA-384" }, kty: "EC", crv: "P-384" }
    case "ES512":
      return { importParams: { name: "ECDSA", namedCurve: "P-521" }, verifyParams: { name: "ECDSA", hash: "SHA-512" }, kty: "EC", crv: "P-521" }
    case "RS256":
      return { importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, verifyParams: { name: "RSASSA-PKCS1-v1_5" }, kty: "RSA" }
    case "RS384":
      return { importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-384" }, verifyParams: { name: "RSASSA-PKCS1-v1_5" }, kty: "RSA" }
    case "RS512":
      return { importParams: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" }, verifyParams: { name: "RSASSA-PKCS1-v1_5" }, kty: "RSA" }
    case "PS256":
      return { importParams: { name: "RSA-PSS", hash: "SHA-256" }, verifyParams: { name: "RSA-PSS", saltLength: 32 }, kty: "RSA" }
    case "PS384":
      return { importParams: { name: "RSA-PSS", hash: "SHA-384" }, verifyParams: { name: "RSA-PSS", saltLength: 48 }, kty: "RSA" }
    case "PS512":
      return { importParams: { name: "RSA-PSS", hash: "SHA-512" }, verifyParams: { name: "RSA-PSS", saltLength: 64 }, kty: "RSA" }
    default:
      return undefined
  }
}

type LocalVerifyResult =
  | { kind: "ok", payload: Record<string, unknown> }
  | { kind: "fallback" }
  | { kind: "error", reason: McpTokenInvalidReason, detail: string, refreshable: boolean }

async function verifyWithCachedJwks(
  token: string,
  entry: CachedJwks,
  issuer: string,
  audience: string | string[],
): Promise<LocalVerifyResult> {
  const firstDot = token.indexOf(".")
  const secondDot = firstDot > 0 ? token.indexOf(".", firstDot + 1) : -1
  if (firstDot <= 0 || secondDot <= firstDot + 1 || secondDot === token.length - 1 || token.indexOf(".", secondDot + 1) !== -1) {
    return { kind: "error", reason: "malformed", detail: "Invalid Compact JWS", refreshable: false }
  }
  const headerBytes = decodeBase64Url(token.slice(0, firstDot))
  if (!headerBytes) return { kind: "error", reason: "malformed", detail: "Invalid JWS header", refreshable: false }
  let header: unknown
  try {
    header = JSON.parse(textDecoder.decode(headerBytes))
  }
  catch {
    return { kind: "error", reason: "malformed", detail: "Invalid JWS header", refreshable: false }
  }
  if (!isRecord(header) || typeof header.alg !== "string" || header.b64 === false) {
    return { kind: "error", reason: "malformed", detail: "Invalid JWS header", refreshable: false }
  }
  if (header.crit !== undefined) return { kind: "fallback" }
  if (!entry.algorithms.includes(header.alg)) {
    return { kind: "error", reason: "malformed", detail: "JWS algorithm is not allowed", refreshable: false }
  }
  const payloadBytes = decodeBase64Url(token.slice(firstDot + 1, secondDot))
  const signatureBytes = decodeBase64Url(token.slice(secondDot + 1))
  if (!payloadBytes || !signatureBytes) {
    return { kind: "error", reason: "malformed", detail: "Invalid Compact JWS", refreshable: false }
  }

  const headerKid = typeof header.kid === "string" ? header.kid : undefined
  const candidates: Array<{ key: CachedJwk, spec: SubtleAlgSpec }> = []
  let hasUnsupportedKey = false
  for (const key of entry.keys) {
    if (headerKid !== undefined && key.kid !== headerKid) continue
    if (key.alg !== undefined && key.alg !== header.alg) continue
    if (key.use !== undefined && key.use !== "sig") continue
    if (key.keyOps !== undefined && !key.keyOps.includes("verify")) continue
    const spec = subtleAlgorithm(header.alg, key.crv)
    if (!spec) {
      hasUnsupportedKey = true
      continue
    }
    if (key.kty !== spec.kty || (spec.crv !== undefined && key.crv !== spec.crv)) continue
    candidates.push({ key, spec })
  }
  if (!candidates.length) {
    if (hasUnsupportedKey) return { kind: "fallback" }
    return { kind: "error", reason: "malformed", detail: "no applicable key found in the JSON Web Key Set", refreshable: true }
  }

  const signingInput = textEncoder.encode(token.slice(0, secondDot))
  let verified = false
  for (const { key, spec } of candidates) {
    let cryptoKey = key.cryptoKey
    if (!cryptoKey) {
      try {
        cryptoKey = await crypto.subtle.importKey("jwk", key.jwk, spec.importParams, false, ["verify"])
        key.cryptoKey = cryptoKey
      }
      catch {
        continue
      }
    }
    try {
      if (await crypto.subtle.verify(spec.verifyParams, cryptoKey, signatureBytes, signingInput)) {
        verified = true
        break
      }
    }
    catch {
      continue
    }
  }
  if (!verified) {
    return { kind: "error", reason: "malformed", detail: "signature verification failed", refreshable: true }
  }

  let payload: unknown
  try {
    payload = JSON.parse(textDecoder.decode(payloadBytes))
  }
  catch {
    return { kind: "error", reason: "malformed", detail: "Invalid JWT payload", refreshable: false }
  }
  if (!isRecord(payload)) return { kind: "error", reason: "malformed", detail: "Invalid JWT payload", refreshable: false }

  const now = Math.floor(Date.now() / 1000)
  if (typeof payload.exp !== "number") return { kind: "error", reason: "malformed", detail: 'missing required "exp" claim', refreshable: false }
  if (payload.exp <= now - clockToleranceSeconds) return { kind: "error", reason: "expired", detail: '"exp" claim timestamp check failed', refreshable: false }
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf > now + clockToleranceSeconds)) {
    return { kind: "error", reason: "malformed", detail: '"nbf" claim timestamp check failed', refreshable: false }
  }
  if (typeof payload.sub !== "string" || !payload.sub) return { kind: "error", reason: "malformed", detail: 'missing required "sub" claim', refreshable: false }
  if (payload.iss !== issuer) return { kind: "error", reason: "malformed", detail: 'unexpected "iss" claim value', refreshable: false }
  const expectedAud = typeof audience === "string" ? [audience] : audience
  const actualAud = typeof payload.aud === "string" ? [payload.aud] : Array.isArray(payload.aud) ? payload.aud : []
  if (!actualAud.some(item => typeof item === "string" && expectedAud.includes(item))) {
    return { kind: "error", reason: "wrong_resource", detail: 'unexpected "aud" claim value', refreshable: false }
  }
  return { kind: "ok", payload }
}

async function fetchJwks(auth: McpOAuthAuth): Promise<CachedJwks | undefined> {
  const pending = jwksInFlight.get(auth)
  if (pending) return await pending
  const request = (async () => {
    const jwks: unknown = await auth.api.getJwks()
    const parsed = parseJwks(jwks, Date.now())
    if (parsed) jwksCache.set(auth, parsed)
    else jwksCache.delete(auth)
    return parsed
  })()
  jwksInFlight.set(auth, request)
  try {
    return await request
  }
  finally {
    if (jwksInFlight.get(auth) === request) jwksInFlight.delete(auth)
  }
}

async function resolveJwks(auth: McpOAuthAuth, kid: string | undefined): Promise<{ entry: CachedJwks | undefined, fromCache: boolean }> {
  const cached = jwksCache.get(auth)
  const now = Date.now()
  if (cached && now >= cached.fetchedAt && now < cached.expiresAt && (kid === undefined || cached.kids.size === 0 || cached.kids.has(kid))) {
    return { entry: cached, fromCache: true }
  }
  jwksCache.delete(auth)
  return { entry: await fetchJwks(auth), fromCache: false }
}

function shouldRefreshJwksOnError(error: unknown): boolean {
  const code = isRecord(error) ? error.code : undefined
  return code !== "ERR_JWT_EXPIRED" && code !== "ERR_JWT_CLAIM_VALIDATION_FAILED" && code !== "ERR_JWT_INVALID" && code !== "ERR_JWS_INVALID"
}

function banned(user: Record<string, unknown>): boolean {
  if (user.banned !== true) return false
  const expires = user.banExpires
  const until = expires instanceof Date ? expires.getTime() : typeof expires === "string" || typeof expires === "number" ? new Date(expires).getTime() : Number.NaN
  return Number.isNaN(until) || until > Date.now()
}

/**
 * Check the OAuth access token of an MCP request. The signing keys come from the Auth in-process, with no request to the
 * authorization server. The signature algorithm is pinned to the keys, and the issuer, the audience (the resource), and
 * the expiry are checked with 30 seconds of tolerance. The client must still be enabled. Unless the client skips consent,
 * the consent named by a `mcpOAuth()` token must still exist. Older tokens must be issued after the current consent.
 * When the token names a
 * session, that session must still exist and be unexpired, unless the person granted `offline_access`: that grant is for
 * use while they are signed out, and Better Auth's refresh grant copies the session of the first sign-in into every
 * access token it mints. Sender-constrained tokens, including DPoP-bound tokens, are rejected even when presented as
 * bearer tokens. It reads only the URL and the headers, so pass the Request of a Fetchable route, H3's `event.req`, or
 * any value with `url` and `headers`, and the body stays for the MCP handler. Returns `AUTH_MCP_TOKEN_MISSING` without a
 * bearer token and `AUTH_MCP_TOKEN_INVALID` for a token that fails a check. Throws `AUTH_MCP_OAUTH_MISSING` when the Auth has no `mcpOAuth()`.
 */
export async function verifyMcpRequest(request: Pick<Request, "headers" | "url">, options: VerifyMcpRequestOptions = {}): Promise<VerifyMcpRequestResult> {
  const token = bearerToken(request.headers)
  if (!token) return [mcpErrors.AUTH_MCP_TOKEN_MISSING(), undefined]
  const auth = options.auth ?? appAuth(request)
  const state = await stateOf(auth)
  const url = new URL(request.url)
  const origin = clientRequestOrigin(request, state.trustProxyHeaders)
  const normalizedPath = url.pathname.replace(/\/+$/, "")
  const resource = options.resource ?? state.parsedResources.find(entry => entry.origin === origin && entry.path === normalizedPath)?.identifier
  return await verifyToken(token, auth, state, resource, url.pathname)
}

const bearerToken = (headers: Pick<Headers, "get">): string | undefined => /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") ?? "")?.[1]

/**
 * Check an MCP access token for `checkCaller()` on any route of the app. The token must name the `mcpOAuth()` resource
 * of the origin with the longest matching path. At that path, prefer an exact query match, then a resource without a
 * query. If the path is outside every resource or the origin has just one resource, use the first resource of the origin.
 */
export async function verifyAppAccessToken(token: string, origin: string, url: URL, instance: object): Promise<McpTokenResult> {
  const auth = mcpOAuthAuth(instance)
  const state = await stateOf(auth)
  return await verifyToken(token, auth, state, appResourceAt(state.parsedResources, origin, url), url.pathname)
}

function appResourceAt(resources: readonly ParsedResource[], origin: string, url: URL): string | undefined {
  const atOrigin = resources.filter(entry => entry.origin === origin)
  if (atOrigin.length <= 1) return atOrigin[0]?.identifier
  const path = url.pathname.replace(/\/+$/, "")
  const matching = atOrigin
    .filter(entry => path === entry.path || path.startsWith(`${entry.path}/`))
    .sort((first, second) => second.path.length - first.path.length)
  const longest = matching[0]?.path
  if (longest === undefined) return atOrigin[0]?.identifier
  const atPath = matching.filter(entry => entry.path === longest)
  return (atPath.find(entry => entry.search === url.search) ?? atPath.find(entry => !entry.search))?.identifier
}

async function verifyToken(token: string, auth: McpOAuthAuth, state: McpOAuthState, resource: string | readonly string[] | undefined, path: string): Promise<McpTokenResult> {
  const refuse = (reason: McpTokenInvalidReason, detail: string, clientId?: string, cause?: unknown): [McpTokenInvalidError, undefined] =>
    [mcpErrors.AUTH_MCP_TOKEN_INVALID({ cause, clientId, detail, reason }), undefined]
  if (!resource?.length) return refuse("wrong_resource", `${path} is not a resource of \`mcpOAuth()\`.`)
  const audience = typeof resource === "string" ? resource : [...resource]
  const verifyFallback = async (entry: CachedJwks): Promise<{ ok: true, payload: Record<string, unknown> } | { ok: false, reason: McpTokenInvalidReason, detail: string, refreshable: boolean, cause: unknown }> => {
    try {
      const payload = await verifyJwsAccessToken(token, {
        jwksFetch: async () => entry.jwks,
        verifyOptions: { algorithms: entry.algorithms, audience, clockTolerance: clockToleranceSeconds, issuer: state.issuer, requiredClaims: ["exp", "sub"] },
      })
      return { ok: true, payload }
    }
    catch (error) {
      return { ok: false, reason: verifyFailure(error), detail: error instanceof Error ? error.message : "the signature or a claim does not match.", refreshable: shouldRefreshJwksOnError(error), cause: error }
    }
  }
  const verifyWith = async (entry: CachedJwks): Promise<{ ok: true, payload: Record<string, unknown> } | { ok: false, reason: McpTokenInvalidReason, detail: string, refreshable: boolean, cause?: unknown }> => {
    const local = await verifyWithCachedJwks(token, entry, state.issuer, audience)
    if (local.kind === "ok") return { ok: true, payload: local.payload }
    if (local.kind === "fallback") return await verifyFallback(entry)
    return { ok: false, reason: local.reason, detail: local.detail, refreshable: local.refreshable }
  }
  const { entry, fromCache } = await resolveJwks(auth, jwtHeaderKid(token))
  if (!entry) return refuse("no_keys", "the Auth has no signing keys.")
  let verified = await verifyWith(entry)
  if (!verified.ok && fromCache && verified.refreshable) {
    jwksCache.delete(auth)
    const fresh = await fetchJwks(auth)
    if (!fresh) return refuse("no_keys", "the Auth has no signing keys.")
    verified = await verifyWith(fresh)
  }
  if (!verified.ok) return refuse(verified.reason, verified.detail, undefined, verified.cause)
  const payload = verified.payload
  const clientId = typeof payload.azp === "string" ? payload.azp : typeof payload.client_id === "string" ? payload.client_id : undefined
  if (payload.cnf !== undefined) return refuse("sender_constrained", "sender-constrained access tokens are not supported; use a bearer token.", clientId)

  const sub = String(payload.sub)
  const scope = payload.scope
  const scopes = typeof scope === "string" ? scope.split(/\s+/).filter(Boolean) : Array.isArray(scope) ? scope.filter((entry): entry is string => typeof entry === "string") : []
  const consentId = payload[mcpConsentClaim]
  const consentWhere = clientId && consentId !== null
    ? [{ field: "clientId", value: clientId }, { field: "userId", value: sub }, ...(typeof consentId === "string" ? [{ field: "id", value: consentId }] : [])]
    : undefined
  const sid = typeof payload.sid === "string" && !scopes.includes("offline_access") ? payload.sid : undefined

  const context = await auth.$context
  const [userRead, clientRead, consentRead, sessionRead] = await Promise.allSettled([
    context.internalAdapter.findUserById(sub),
    clientId ? context.adapter.findOne({ model: "oauthClient", where: [{ field: "clientId", value: clientId }] }) : Promise.resolve(undefined),
    consentWhere ? context.adapter.findOne({ model: "oauthConsent", where: consentWhere }) : Promise.resolve(undefined),
    sid !== undefined ? context.adapter.findOne({ model: "session", where: [{ field: "id", value: sid }] }) : Promise.resolve(undefined),
  ])

  const user = lookupValue(userRead)
  if (!isRecord(user) || typeof user.id !== "string" || banned(user)) return refuse("user_gone", "the user does not exist or is banned.", clientId)
  const policy = findAccessPolicyPlugin(context.options.plugins)
  // SAFETY: `findUserById` returns the Auth user record, and its `id` is checked above.
  if (policy && !await policy.allows(user as Parameters<typeof policy.allows>[0], `mcp:${user.id}`)) return refuse("not_allowed", "`access.policy` or `VITEHUB_MEMBERS` does not allow the user.", clientId)
  const client = lookupValue(clientRead)
  if (!clientId || !isRecord(client) || client.disabled) return refuse("client_disabled", "the OAuth client does not exist or is disabled.", clientId)
  if (client.skipConsent !== true) {
    const consent = lookupValue(consentRead)
    const grantedAt = isRecord(consent) && consent.createdAt instanceof Date ? Math.floor(consent.createdAt.getTime() / 1000) : undefined
    const usesMcpOAuth = context.options.plugins?.some(plugin => plugin.id === mcpRegistrationPluginId)
    const coversToken = typeof consentId === "string" ? isRecord(consent) : consentId === undefined && grantedAt !== undefined
      && typeof payload.iat === "number" && (usesMcpOAuth ? payload.iat > grantedAt : payload.iat >= grantedAt)
    if (!coversToken) return refuse("grant_revoked", "the person disconnected the client after it got the token, or has not granted it access.", clientId)
  }
  if (sid !== undefined) {
    const session = lookupValue(sessionRead)
    if (!isRecord(session) || !(session.expiresAt instanceof Date) || session.expiresAt.getTime() <= Date.now()) return refuse("session_ended", "the session does not exist or has expired.", clientId)
  }
  return [undefined, {
    clientId,
    clientName: typeof client.name === "string" && client.name ? client.name : undefined,
    scopes,
    // SAFETY: `findUserById` returned the Auth user record whose `id` passed validation above.
    user: user as McpCaller["user"],
  }]
}

function lookupValue(result: PromiseSettledResult<unknown>): unknown {
  if (result.status === "rejected") throw result.reason
  return result.value
}

function verifyFailure(error: unknown): McpTokenInvalidReason {
  const code = isRecord(error) ? error.code : undefined
  if (code === "ERR_JWT_EXPIRED") return "expired"
  if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED" && isRecord(error) && error.claim === "aud") return "wrong_resource"
  return "malformed"
}

/** Options of {@link deleteUnusedMcpClients}. */
export interface DeleteUnusedMcpClientsOptions {
  /** The Better Auth instance. Defaults to the app Auth. */
  auth?: McpOAuthAuth
  /** Age in milliseconds after which a client that never got a consent or a token is deleted. Defaults to 24 hours. */
  olderThan?: number
  /** Clients checked in one call. Defaults to 500. */
  limit?: number
}

function chunkIds(ids: readonly string[]): string[][] {
  const batches: string[][] = []
  for (let start = 0; start < ids.length; start += d1InChunkSize) batches.push(ids.slice(start, start + d1InChunkSize))
  return batches
}

async function findUsedClientIds(
  adapter: Awaited<McpOAuthAuth["$context"]>["adapter"],
  model: string,
  ids: readonly string[],
): Promise<Set<string>> {
  const used = new Set<string>()
  let remaining = [...ids]
  while (remaining.length) {
    const rows = await adapter.findMany({
      limit: usageBatchLimit,
      model,
      select: ["clientId"],
      where: [{ field: "clientId", operator: "in", value: remaining }],
    })
    let found = 0
    for (const row of rows) {
      if (isRecord(row) && typeof row.clientId === "string" && !used.has(row.clientId)) {
        used.add(row.clientId)
        found++
      }
    }
    if (rows.length < usageBatchLimit || found === 0) break
    remaining = remaining.filter(id => !used.has(id))
  }
  return used
}

/**
 * Delete OAuth clients that registered more than `olderThan` ago and never completed a sign-in: no consent, no access
 * token, and no refresh token. Open registration lets anyone add clients, so run it from a schedule. Returns the number
 * of deleted clients.
 */
export async function deleteUnusedMcpClients(options: DeleteUnusedMcpClientsOptions = {}): Promise<Result<{ deleted: number }, "AUTH_MCP_CLEANUP_FAILED">> {
  const auth = options.auth ?? appAuth(new Request("http://localhost/"))
  try {
    const { adapter } = await auth.$context
    const cutoff = new Date(Date.now() - (options.olderThan ?? 24 * 60 * 60 * 1000))
    const clients = await adapter.findMany({ limit: options.limit ?? 500, model: "oauthClient", where: [{ field: "createdAt", operator: "lt", value: cutoff }] })
    const clientIds = [...new Set(clients.flatMap(client => isRecord(client) && typeof client.clientId === "string" ? [client.clientId] : []))]
    if (!clientIds.length) return [undefined, { deleted: 0 }]

    const usageModels = ["oauthConsent", "oauthAccessToken", "oauthRefreshToken"] as const
    const queries = chunkIds(clientIds).flatMap(batch => usageModels.map(model => ({ batch, model })))
    const usedSets = await mapWithLimit(queries, mcpCleanupConcurrency, ({ batch, model }) => findUsedClientIds(adapter, model, batch))
    const used = new Set<string>()
    for (const set of usedSets) for (const id of set) used.add(id)

    const unusedBatches = chunkIds(clientIds.filter(id => !used.has(id)))
    if (!unusedBatches.length) return [undefined, { deleted: 0 }]

    await mapWithLimit(unusedBatches, mcpCleanupConcurrency, batch =>
      adapter.deleteMany({ model: "oauthClientResource", where: [{ field: "clientId", operator: "in", value: batch }] }),
    )
    const counts = await mapWithLimit(unusedBatches, mcpCleanupConcurrency, batch =>
      adapter.deleteMany({ model: "oauthClient", where: [{ field: "clientId", operator: "in", value: batch }] }),
    )
    const deleted = counts.reduce((sum, count) => sum + count, 0)
    return [undefined, { deleted }]
  }
  catch (error) {
    return [mcpErrors.AUTH_MCP_CLEANUP_FAILED({ cause: error }), undefined]
  }
}

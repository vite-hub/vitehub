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
      findMany: (input: { model: string, where: Array<{ field: string, operator?: "lt", value: Date }>, limit?: number }) => Promise<unknown[]>
      count: (input: { model: string, where: Array<{ field: string, value: string }> }) => Promise<number>
      deleteMany: (input: { model: string, where: Array<{ field: string, value: string }> }) => Promise<number>
    }
  }>
  api: {
    getJwks: (...args: never[]) => Promise<unknown>
    getOAuthServerConfig: (...args: never[]) => unknown
    getOpenIdConfig: (...args: never[]) => unknown
  }
}

interface McpOAuthState {
  issuer: string
  resources: string[]
  scopes: string[]
  trustProxyHeaders: boolean
}

export async function stateOf(auth: McpOAuthAuth): Promise<McpOAuthState> {
  const context = await auth.$context
  const plugins = context.options.plugins ?? []
  const provider = plugins.find(plugin => plugin.id === "oauth-provider")?.options
  const resources = mcpOAuthResources(plugins)
  if (!resources.length) throw mcpErrors.AUTH_MCP_OAUTH_MISSING()
  const jwtOptions = plugins.find(plugin => plugin.id === "jwt")?.options
  const issuer = isRecord(jwtOptions) && isRecord(jwtOptions.jwt) && typeof jwtOptions.jwt.issuer === "string" ? jwtOptions.jwt.issuer : context.baseURL
  const scopes = isRecord(provider) && Array.isArray(provider.scopes) ? provider.scopes.filter((scope): scope is string => typeof scope === "string") : baseScopes
  return { issuer: issuer.replace(/\/+$/, ""), resources, scopes, trustProxyHeaders: trustsProxyHeaders(context.options) }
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

interface CachedJwks {
  jwks: { keys: Array<Record<string, string>> }
  algorithms: string[]
  fingerprint: string
  fetchedAt: number
}

interface JwksCacheSlot {
  entry?: CachedJwks
  pending?: Promise<CachedJwks | undefined>
}

const jwksCache = new WeakMap<McpOAuthAuth, JwksCacheSlot>()

const keyMismatchErrorCodes = new Set([
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JOSE_ALG_NOT_ALLOWED",
])

function isKeyMismatchError(error: unknown): boolean {
  return isRecord(error) && typeof error.code === "string" && keyMismatchErrorCodes.has(error.code)
}

function parseJwks(raw: unknown, fetchedAt: number): CachedJwks | undefined {
  const keys = isRecord(raw) && Array.isArray(raw.keys) ? raw.keys.filter(isRecord) : []
  const algorithms = [...new Set(keys.flatMap(key => typeof key.alg === "string" ? [key.alg] : []))]
  if (!algorithms.length) return undefined
  // SAFETY: `raw` has a `keys` array of JSON Web Keys, which is a JSON Web Key Set.
  return { algorithms, fetchedAt, fingerprint: JSON.stringify(keys), jwks: raw as { keys: Array<Record<string, string>> } }
}

function getJwksSlot(auth: McpOAuthAuth): JwksCacheSlot {
  let slot = jwksCache.get(auth)
  if (!slot) jwksCache.set(auth, slot = {})
  return slot
}

async function fetchFreshJwks(auth: McpOAuthAuth, slot: JwksCacheSlot): Promise<CachedJwks | undefined> {
  if (slot.pending) return await slot.pending
  const fetchedAt = Date.now()
  const pending = Promise.resolve(auth.api.getJwks()).then((raw) => {
    const parsed = parseJwks(raw, fetchedAt)
    slot.entry = parsed
    return parsed
  }).finally(() => {
    if (slot.pending === pending) slot.pending = undefined
  })
  slot.pending = pending
  return await pending
}

async function resolveJwks(auth: McpOAuthAuth): Promise<{ cached: boolean, value: CachedJwks | undefined }> {
  const slot = getJwksSlot(auth)
  const now = Date.now()
  if (slot.entry && now >= slot.entry.fetchedAt && now - slot.entry.fetchedAt < jwksCacheTtlMs) {
    return { cached: true, value: slot.entry }
  }
  return { cached: false, value: await fetchFreshJwks(auth, slot) }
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
  const resource = options.resource ?? state.resources.find(entry => new URL(entry).origin === origin && pathOf(entry) === url.pathname.replace(/\/+$/, ""))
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
  return await verifyToken(token, auth, state, appResourceAt(state.resources, origin, url), url.pathname)
}

function appResourceAt(resources: readonly string[], origin: string, url: URL): string | undefined {
  const atOrigin = resources.map(identifier => ({ identifier, url: new URL(identifier) })).filter(entry => entry.url.origin === origin)
  if (atOrigin.length <= 1) return atOrigin[0]?.identifier
  const path = url.pathname.replace(/\/+$/, "")
  const matching = atOrigin.map(entry => ({ ...entry, path: entry.url.pathname.replace(/\/+$/, "") }))
    .filter(entry => path === entry.path || path.startsWith(`${entry.path}/`))
    .sort((first, second) => second.path.length - first.path.length)
  const longest = matching[0]?.path
  if (longest === undefined) return atOrigin[0]?.identifier
  const atPath = matching.filter(entry => entry.path === longest)
  return (atPath.find(entry => entry.url.search === url.search) ?? atPath.find(entry => !entry.url.search))?.identifier
}

async function verifyToken(token: string, auth: McpOAuthAuth, state: McpOAuthState, resource: string | readonly string[] | undefined, path: string): Promise<McpTokenResult> {
  const refuse = (reason: McpTokenInvalidReason, detail: string, clientId?: string, cause?: unknown): [McpTokenInvalidError, undefined] =>
    [mcpErrors.AUTH_MCP_TOKEN_INVALID({ cause, clientId, detail, reason }), undefined]
  if (!resource?.length) return refuse("wrong_resource", `${path} is not a resource of \`mcpOAuth()\`.`)
  const resolved = await resolveJwks(auth)
  if (!resolved.value) return refuse("no_keys", "the Auth has no signing keys.")
  const audience = typeof resource === "string" ? resource : [...resource]
  const verifyWith = (entry: CachedJwks) => verifyJwsAccessToken(token, {
    jwksFetch: async () => entry.jwks,
    verifyOptions: { algorithms: entry.algorithms, audience, clockTolerance: clockToleranceSeconds, issuer: state.issuer, requiredClaims: ["exp", "sub"] },
  })
  let payload: Record<string, unknown>
  try {
    payload = await verifyWith(resolved.value)
  }
  catch (error) {
    if (!resolved.cached || !isKeyMismatchError(error)) {
      return refuse(verifyFailure(error), error instanceof Error ? error.message : "the signature or a claim does not match.", undefined, error)
    }
    const slot = getJwksSlot(auth)
    if (slot.entry === resolved.value) slot.entry = undefined
    const refreshed = slot.entry ?? await fetchFreshJwks(auth, slot)
    if (!refreshed) return refuse("no_keys", "the Auth has no signing keys.")
    if (refreshed.fingerprint === resolved.value.fingerprint) {
      return refuse(verifyFailure(error), error instanceof Error ? error.message : "the signature or a claim does not match.", undefined, error)
    }
    try {
      payload = await verifyWith(refreshed)
    }
    catch (retryError) {
      return refuse(verifyFailure(retryError), retryError instanceof Error ? retryError.message : "the signature or a claim does not match.", undefined, retryError)
    }
  }
  const clientId = typeof payload.azp === "string" ? payload.azp : typeof payload.client_id === "string" ? payload.client_id : undefined
  if (payload.cnf !== undefined) return refuse("sender_constrained", "sender-constrained access tokens are not supported; use a bearer token.", clientId)

  const context = await auth.$context
  const userId = String(payload.sub)
  const consentId = payload[mcpConsentClaim]
  const canQueryConsent = Boolean(clientId) && (typeof consentId === "string" || consentId === undefined)
  const consentWhere = (resolvedUserId: string) => [
    { field: "clientId", value: clientId! },
    { field: "userId", value: resolvedUserId },
    ...(typeof consentId === "string" ? [{ field: "id", value: consentId }] : []),
  ]
  const scope = payload.scope
  const scopes = typeof scope === "string" ? scope.split(/\s+/).filter(Boolean) : Array.isArray(scope) ? scope.filter((entry): entry is string => typeof entry === "string") : []
  const sessionId = typeof payload.sid === "string" && !scopes.includes("offline_access") ? payload.sid : undefined

  const [userResult, clientResult, consentResult, sessionResult] = await Promise.allSettled([
    context.internalAdapter.findUserById(userId),
    clientId ? context.adapter.findOne({ model: "oauthClient", where: [{ field: "clientId", value: clientId }] }) : Promise.resolve(undefined),
    canQueryConsent ? context.adapter.findOne({ model: "oauthConsent", where: consentWhere(userId) }) : Promise.resolve(undefined),
    sessionId ? context.adapter.findOne({ model: "session", where: [{ field: "id", value: sessionId }] }) : Promise.resolve(undefined),
  ])

  if (userResult.status === "rejected") throw userResult.reason
  const user = userResult.value
  if (!isRecord(user) || typeof user.id !== "string" || banned(user)) return refuse("user_gone", "the user does not exist or is banned.", clientId)
  const policy = findAccessPolicyPlugin(context.options.plugins)
  // SAFETY: `findUserById` returns the Auth user record, and its `id` is checked above.
  if (policy && !await policy.allows(user as Parameters<typeof policy.allows>[0], `mcp:${user.id}`)) return refuse("not_allowed", "`access.policy` or `VITEHUB_MEMBERS` does not allow the user.", clientId)
  if (clientResult.status === "rejected") throw clientResult.reason
  const client = clientResult.value
  if (!clientId || !isRecord(client) || client.disabled) return refuse("client_disabled", "the OAuth client does not exist or is disabled.", clientId)
  if (client.skipConsent !== true) {
    let consent: unknown
    if (canQueryConsent) {
      if (user.id !== userId) {
        consent = await context.adapter.findOne({ model: "oauthConsent", where: consentWhere(user.id) })
      }
      else {
        if (consentResult.status === "rejected") throw consentResult.reason
        consent = consentResult.value
      }
    }
    const grantedAt = isRecord(consent) && consent.createdAt instanceof Date ? Math.floor(consent.createdAt.getTime() / 1000) : undefined
    const usesMcpOAuth = context.options.plugins?.some(plugin => plugin.id === mcpRegistrationPluginId)
    const coversToken = typeof consentId === "string" ? isRecord(consent) : consentId === undefined && grantedAt !== undefined
      && typeof payload.iat === "number" && (usesMcpOAuth ? payload.iat > grantedAt : payload.iat >= grantedAt)
    if (!coversToken) return refuse("grant_revoked", "the person disconnected the client after it got the token, or has not granted it access.", clientId)
  }
  if (sessionId) {
    if (sessionResult.status === "rejected") throw sessionResult.reason
    const session = sessionResult.value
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
    const clientIds = clients.flatMap(client => isRecord(client) && typeof client.clientId === "string" ? [client.clientId] : [])
    const counts = await mapWithLimit(clientIds, mcpCleanupConcurrency, async (clientId) => {
      const where = [{ field: "clientId", value: clientId }]
      const uses = await Promise.all(["oauthConsent", "oauthAccessToken", "oauthRefreshToken"].map(model => adapter.count({ model, where })))
      if (uses.some(count => count > 0)) return 0
      await adapter.deleteMany({ model: "oauthClientResource", where })
      return await adapter.deleteMany({ model: "oauthClient", where })
    })
    return [undefined, { deleted: counts.reduce((sum, count) => sum + count, 0) }]
  }
  catch (error) {
    return [mcpErrors.AUTH_MCP_CLEANUP_FAILED({ cause: error }), undefined]
  }
}

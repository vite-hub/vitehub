import * as v from "valibot"

import { isApiKeyProvider } from "../api-key.ts"
import { isBlueskyProvider } from "../bluesky.ts"
import { isConnectionDefinition, isConnectionInstances } from "../definition.ts"
import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import { isMcpEndpoint } from "../transport.ts"
import { blueskyGrantSchema } from "./bluesky-session.ts"
import { chatgptTokenMetadata } from "./chatgpt-flow.ts"

import type { ConnectionStore } from "../store.ts"
import type { ConnectionDefinition, ConnectionInstancesDefinition, ConnectionProvider, ConnectionTokenResponse, ConnectionValue } from "../types.ts"

const STANDARD_FETCH_METHODS = new Set(["DELETE", "GET", "HEAD", "OPTIONS", "POST", "PUT"])
const FORBIDDEN_FETCH_METHODS = new Set(["CONNECT", "TRACE", "TRACK"])
const HTTP_TOKEN_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export function normalizeFetchMethod(input: string | undefined): string {
  if (input === undefined || input === "GET") return "GET"
  if (input === "POST" || input === "PUT" || input === "DELETE" || input === "HEAD" || input === "OPTIONS") return input
  if (HTTP_TOKEN_PATTERN.test(input)) {
    const upper = input.toUpperCase()
    if (!FORBIDDEN_FETCH_METHODS.has(upper)) {
      return STANDARD_FETCH_METHODS.has(upper) ? upper : input
    }
  }
  return new Request("https://invalid.local", { method: input }).method
}

export interface StoredToken {
  address?: ConnectionAddress
  bluesky?: v.InferOutput<typeof blueskyGrantSchema>
  chatgpt?: v.InferOutput<typeof chatgptTokenMetadata>
  client?: { id: string, key: string, secret?: string }
  grantId?: string
  accountId?: string
  accessToken: string
  expiresAt?: number
  refreshToken?: string
  scopes: string[]
  tokenType: string
}

export interface OAuthClient {
  issuer?: string
  account?: ConnectionProvider["account"]
  authorizationEndpoint: string
  authorizationParams?: Readonly<Record<string, string>>
  chatgpt?: true
  clientId: string
  clientSecret?: string
  id: string
  identityScopes?: readonly string[]
  registered?: string
  resource?: string
  revocationEndpoint?: string
  tokenEndpoint: string
}

const addressSchema = v.object({
  clientId: v.optional(v.string()),
  authorizationOrigin: v.optional(v.string()),
  issuer: v.optional(v.string()),
  mcp: v.optional(v.string()),
  origins: v.array(v.string()),
  resolvedIssuer: v.optional(v.string()),
  resolvedTokenEndpoint: v.optional(v.string()),
  revocationOrigin: v.optional(v.string()),
  tokenEndpoint: v.optional(v.string()),
})

export type ConnectionAddress = v.InferOutput<typeof addressSchema>

export const storedTokenSchema = v.object({
  address: v.optional(addressSchema),
  bluesky: v.optional(blueskyGrantSchema),
  chatgpt: v.optional(chatgptTokenMetadata),
  client: v.optional(v.object({ id: v.string(), key: v.string(), secret: v.optional(v.string()) })),
  grantId: v.optional(v.string()),
  accountId: v.optional(v.string()),
  accessToken: v.string(),
  expiresAt: v.optional(v.number()),
  refreshToken: v.optional(v.string()),
  scopes: v.array(v.string()),
  tokenType: v.string(),
})

export const tokenResponseSchema = v.object({
  earliest_refresh_at: v.optional(v.pipe(v.number(), v.finite())),
  access_token: v.string(),
  expires_in: v.optional(v.number()),
  id_token: v.optional(v.string()),
  refresh_token: v.optional(v.string()),
  scope: v.optional(v.string()),
  token_type: v.optional(v.string()),
})

export const apiKeyVerificationSchema = v.union([
  v.boolean(),
  v.object({ account: v.optional(v.object({ email: v.optional(v.string()), id: v.pipe(v.string(), v.minLength(1)) })) }),
])

export const sealedValueSchema = v.object({ unseal: v.function() })

const inheritedActorsSchema = v.optional(v.array(v.pipe(v.string(), v.startsWith("agent:"), v.minLength(7), v.maxLength(518))))

export const approvalInputSchema = v.variant("kind", [
  v.object({ grantId: v.optional(v.string()), inherited: inheritedActorsSchema, input: v.unknown(), kind: v.literal("method") }),
  v.object({ grantId: v.optional(v.string()), inherited: inheritedActorsSchema, body: v.optional(v.string()), headers: v.optional(v.record(v.string(), v.string())), kind: v.literal("fetch"), tool: v.optional(v.string()), schemaHash: v.optional(v.string()), method: v.string(), redirect: v.optional(v.picklist(["error", "follow", "manual"])), url: v.string() }),
])

export function isDiscovered(provider: ConnectionProvider): boolean {
  return provider.mcp !== undefined && (!provider.authorizationEndpoint || !provider.tokenEndpoint || provider.clientId === undefined)
}

export async function resolveValue(value: ConnectionValue | undefined): Promise<string | undefined> {
  return typeof value === "string" || value === undefined ? value : await value()
}

export function tokenKey(name: string): string {
  return `connection/${name}`
}

export function toStoredToken(
  now: () => number,
  response: ConnectionTokenResponse,
  previous?: StoredToken,
  requestedScopes?: readonly string[],
): StoredToken {
  return {
    chatgpt: previous?.chatgpt ? { ...previous.chatgpt, idToken: response.id_token ?? previous.chatgpt.idToken, earliestRefreshAt: response.earliest_refresh_at === undefined ? undefined : response.earliest_refresh_at * 1000 } : undefined,
    accountId: previous?.accountId,
    ...(previous?.client ? { client: previous.client } : {}),
    grantId: previous?.grantId,
    accessToken: response.access_token,
    expiresAt: response.expires_in === undefined ? undefined : now() + response.expires_in * 1000,
    refreshToken: response.refresh_token ?? previous?.refreshToken,
    scopes: splitScopes(response.scope) ?? (requestedScopes ? [...requestedScopes] : previous?.scopes ?? []),
    tokenType: response.token_type ?? "Bearer",
  }
}

export function splitScopes(scope: string | undefined): string[] | undefined {
  return scope?.split(/\s+/).filter(Boolean)
}

export function parseToken(value: string, name: string): StoredToken {
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  }
  catch {
    throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_STORED_DATA({ connection: name, problem: "token" })
  }
  const token = v.safeParse(storedTokenSchema, parsed)
  if (!token.success) {
    throw connectionsErrorDiagnostics.CONNECTIONS_NOT_CONNECTED({ connection: name })
  }
  return token.output
}

export async function providerMessage(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = await response.clone().json()
    const parsed = v.safeParse(v.object({ error: v.object({ message: v.string() }) }), body)
    return parsed.success ? parsed.output.error.message.slice(0, 300) : undefined
  }
  catch {
    return undefined
  }
}

/** Google refresh tokens stay valid after use, so a refresh without a known outcome can run again. */
export function keepsRefreshToken(provider: ConnectionDefinition["provider"]): boolean {
  return "tokenEndpoint" in provider && provider.tokenEndpoint === "https://oauth2.googleapis.com/token"
}

export function requireRefreshGrant(name: string, definition: ConnectionDefinition, stale: StoredToken, current: StoredToken): void {
  if (keepsRefreshToken(definition.provider) && stale.grantId !== current.grantId) throw connectionsErrorDiagnostics.CONNECTIONS_UNAVAILABLE({ connection: name })
}

export function usesKey(definition: ConnectionDefinition): boolean {
  return isApiKeyProvider(definition.provider) || isBlueskyProvider(definition.provider)
}

export function rejectsCredential(definition: ConnectionDefinition, url: string, response: Response): boolean {
  if (response.status !== 401) return false
  if (isMcpEndpoint(definition.provider.mcp, url)) return true
  return /\berror\s*=\s*"?invalid_token\b/i.test(response.headers.get("www-authenticate") ?? "")
}

export async function readResponse(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  }
  catch {
    throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "invalid-json" })
  }
}

export type ConnectionModule = ConnectionDefinition | ConnectionInstancesDefinition

export function isConnectionModule(value: unknown): value is ConnectionModule {
  return isConnectionDefinition(value) || isConnectionInstances(value)
}

const LEASE_BACKOFF_INITIAL_MS = 50
const LEASE_BACKOFF_MAX_MS = 500

const RELEASE_ATTEMPTS = 3

export async function releaseOwnedLease(leases: ConnectionStore["refreshLeases"], name: string, owner: string): Promise<void> {
  for (let attempt = 0; attempt < RELEASE_ATTEMPTS; attempt++) {
    try { return await leases.release(name, owner) }
    catch {
      // A settled operation retries, so one failed delete cannot leave a lease that later quarantines a healthy Connection.
    }
  }
}

export async function verifyMutationRevision(store: ConnectionStore, name: string, owner: string, revision: string): Promise<boolean> {
  let current = false
  try {
    current = ((await store.secrets.inspect(tokenKey(name)))?.revision ?? "unconnected") === revision
    return current
  }
  finally {
    if (!current) await releaseOwnedLease(store.refreshLeases, name, owner)
  }
}

export function leaseBackoffMs(attempt: number, remainingMs: number): number {
  const base = Math.min(LEASE_BACKOFF_MAX_MS, LEASE_BACKOFF_INITIAL_MS * 2 ** Math.min(attempt, 4))
  const jittered = Math.round(base * (0.75 + Math.random() * 0.5))
  return Math.max(1, Math.min(remainingMs, LEASE_BACKOFF_MAX_MS, jittered))
}

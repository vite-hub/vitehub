import * as v from "valibot"

import { blueskySessionSchema, isBlueskyProvider, normalizeHandle } from "../bluesky.ts"
import { isApiKeyProvider } from "../api-key.ts"
import { isConnectionError } from "../errors.ts"
import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"

import type { BlueskySession } from "../bluesky.ts"
import type { ConnectionBlueskyProvider, ConnectionDefinition, ConnectionTokenResponse } from "../types.ts"

export type { BlueskySession } from "../bluesky.ts"

export const blueskyGrantSchema = v.object({
  handle: v.optional(v.string()),
  password: v.string(),
  service: v.optional(v.string()),
})

type BlueskyGrant = v.InferOutput<typeof blueskyGrantSchema>

async function configuredHandle(provider: ConnectionBlueskyProvider): Promise<string> {
  const value = typeof provider.handle === "function" ? await provider.handle() : provider.handle
  const handle = value && normalizeHandle(value)
  if (!handle) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_PROVIDER({ problem: "bluesky" })
  return handle
}

export async function requireBlueskyBinding(name: string, provider: ConnectionDefinition["provider"], grant?: BlueskyGrant): Promise<void> {
  if (!isBlueskyProvider(provider)) {
    if (!grant) return
  }
  else if (grant?.service === provider.service && grant.handle && grant.handle === await configuredHandle(provider)) {
    return
  }
  throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey: true, connection: name })
}

/** The runtime request, which turns a redirect into an error when `redirect` is `"error"`, and the runtime clock. */
export interface BlueskySessionContext {
  now: () => number
  request: (input: string, init: RequestInit) => Promise<Response>
}

/** The XRPC error name of a response body, such as `ExpiredToken`. */
export function xrpcError(body: unknown): string | undefined {
  const parsed = v.safeParse(v.object({ error: v.pipe(v.string(), v.maxLength(100)) }), body)
  return parsed.success ? parsed.output.error : undefined
}

/** A 401, or the XRPC `ExpiredToken` error that a Bluesky PDS sends with 400. API keys do not expire. */
export async function credentialExpired(definition: ConnectionDefinition, response: Response): Promise<boolean> {
  if (isApiKeyProvider(definition.provider)) return false
  if (response.status === 401) return true
  if (response.status !== 400 || !isBlueskyProvider(definition.provider)) return false
  return xrpcError(await response.clone().json().catch(() => undefined)) === "ExpiredToken"
}

async function claims(jwt: string): Promise<unknown> {
  try {
    const { decodeJwt } = await import("jose")
    return decodeJwt(jwt)
  }
  catch (error) {
    return { error }
  }
}

/** The session as an OAuth token response. `expires_in` comes from the `exp` claim of the access token. */
export async function blueskyTokenResponse(session: BlueskySession, now: number): Promise<ConnectionTokenResponse> {
  const exp = v.safeParse(v.object({ exp: v.number() }), await claims(session.accessJwt))
  return {
    access_token: session.accessJwt,
    refresh_token: session.refreshJwt,
    token_type: "Bearer",
    ...(exp.success ? { expires_in: (exp.output.exp * 1000 - now) / 1000 } : {}),
  }
}

/** Sign in with the app password. It goes only to the provider `service`, and a redirect fails the request. */
export async function createBlueskySession(context: BlueskySessionContext, provider: ConnectionBlueskyProvider, password: string, signal: AbortSignal): Promise<BlueskySession & { service: string }> {
  const service = provider.service
  const handle = await configuredHandle(provider)
  return { ...await signIn(context, service, handle, password, signal), handle, service }
}

async function signIn(context: BlueskySessionContext, service: string, handle: string, password: string, signal: AbortSignal): Promise<BlueskySession> {
  const response = await context.request(`${service}/xrpc/com.atproto.server.createSession`, {
    body: JSON.stringify({ identifier: handle, password }),
    headers: { accept: "application/json", "content-type": "application/json" },
    method: "POST",
    redirect: "error",
    signal,
  })
  const body: unknown = await response.json().catch(() => undefined)
  if (response.status === 401) throw connectionsErrorDiagnostics.CONNECTIONS_KEY_REJECTED({ provider: "bluesky" })
  if (!response.ok) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ message: xrpcError(body), problem: "token-request", provider: "bluesky", status: response.status })
  const session = v.safeParse(blueskySessionSchema, body)
  if (!session.success) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "no-token", provider: "bluesky" })
  if (normalizeHandle(session.output.handle) !== handle) {
    throw connectionsErrorDiagnostics.CONNECTIONS_KEY_REJECTED({ actual: normalizeHandle(session.output.handle), expected: handle, provider: "bluesky" })
  }
  return session.output
}

/**
 * Rotate the session tokens. When the PDS rejects the refresh token, sign in again with the stored
 * app password. `onDispatch` runs before the first request, and `onResponse` runs once the PDS answered.
 */
export async function refreshBlueskySession(
  context: BlueskySessionContext,
  token: { accountId?: string, bluesky?: BlueskyGrant, refreshToken?: string },
  input: { name: string, onDispatch: () => void, onResponse: () => void, signal: AbortSignal },
): Promise<ConnectionTokenResponse> {
  const { name, onResponse, signal } = input
  const grant = token.bluesky
  if (!grant?.service || !grant.handle) throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey: true, connection: name })
  input.onDispatch()
  const response = await context.request(`${grant.service}/xrpc/com.atproto.server.refreshSession`, {
    headers: { accept: "application/json", authorization: `Bearer ${token.refreshToken ?? ""}` },
    method: "POST",
    redirect: "error",
    signal,
  })
  let body: unknown = await response.json().catch(() => undefined)
  if (response.status === 400 || response.status === 401) {
    body = await signIn(context, grant.service, grant.handle, grant.password, signal).catch((error: unknown) => {
      onResponse()
      if (isConnectionError(error, ["CONNECTIONS_KEY_REJECTED"])) throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey: true, connection: name })
      throw error
    })
  }
  else if (!response.ok) {
    onResponse()
    throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ message: xrpcError(body), problem: "token-request", provider: "bluesky", status: response.status })
  }
  onResponse()
  const session = v.safeParse(blueskySessionSchema, body)
  if (!session.success) throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "no-token", provider: "bluesky" })
  if (session.output.did !== token.accountId) throw connectionsErrorDiagnostics.CONNECTIONS_NEEDS_RECONNECT({ apiKey: true, connection: name })
  return await blueskyTokenResponse(session.output, context.now())
}

/** Whether a failed `deleteSession` means the session had already ended, for example after its refresh token expired. */
export async function blueskySessionEnded(response: Response): Promise<boolean> {
  if (response.status !== 400 && response.status !== 401) return false
  return ["ExpiredToken", "InvalidToken", "AuthenticationRequired"].includes(xrpcError(await response.json().catch(() => undefined)) ?? "")
}

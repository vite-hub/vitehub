import { readBody } from "@vite-hub/runtime/body"
import { privateDestination } from "@vite-hub/runtime/internal/egress"
import * as v from "valibot"

import { codeChallenge } from "./oauth-crypto.ts"
import { isApiKeyProvider, isSafeEndpoint } from "../api-key.ts"
import { isBlueskyProvider } from "../bluesky.ts"
import { isChatGPTProvider } from "../chatgpt.ts"
import { connectionsErrorDiagnostics } from "../error-diagnostics.ts"
import { isFederatedProvider } from "../federated.ts"
import { isDiscovered } from "./runtime-helpers.ts"

import type { ConnectionStore } from "../store.ts"
import type { ConnectionDefinition } from "../types.ts"

const DISCOVERY_TIMEOUT_MS = 30_000

/** The authorization server of an MCP endpoint, from its metadata. */
export interface AuthorizationServer {
  authorizationEndpoint: string
  issuer: string
  registrationEndpoint?: string
  /** The RFC 8707 resource of the MCP endpoint, from its protected resource metadata. */
  resource: string
  revocationEndpoint?: string
  tokenEndpoint: string
}

/** A client that ViteHub registered at an authorization server (RFC 7591). */
export interface RegisteredClient {
  clientId: string
  clientSecret?: string
  /** When the client secret expires, in milliseconds. */
  secretExpiresAt?: number
}

const safeEndpoint = v.pipe(v.string(), v.check(isSafeEndpoint))
const resourceMetadataSchema = v.object({
  resource: v.optional(v.string()),
  authorization_servers: v.optional(v.array(v.string())),
})
const serverMetadataSchema = v.object({
  issuer: v.pipe(v.string(), v.minLength(1)),
  authorization_endpoint: safeEndpoint,
  token_endpoint: safeEndpoint,
  registration_endpoint: v.optional(safeEndpoint),
  revocation_endpoint: v.optional(safeEndpoint),
})
const registrationSchema = v.object({
  client_id: v.pipe(v.string(), v.minLength(1)),
  client_secret: v.optional(v.string()),
  client_secret_expires_at: v.optional(v.number()),
})
const storedClientSchema = v.object({
  clientId: v.pipe(v.string(), v.minLength(1)),
  clientSecret: v.optional(v.string()),
  secretExpiresAt: v.optional(v.number()),
})

export function withoutTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "")
}

export function normalizedIssuer(value: string): string {
  const url = URL.parse(value)
  return url && url.href === url.origin + "/" ? url.origin : url?.href ?? value
}

async function challengeMetadataUrl(mcp: string, request: typeof fetch): Promise<string | undefined> {
  try {
    const response = await request(mcp, { headers: { accept: "application/json, text/event-stream" }, redirect: "manual", signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) })
    await response.body?.cancel()
    if (response.status !== 401) return undefined
    const url = /\bresource_metadata="([^"]+)"/i.exec(response.headers.get("www-authenticate") ?? "")?.[1]
    return url && isSafeEndpoint(url) && new URL(url).origin === new URL(mcp).origin ? url : undefined
  }
  catch {
    return undefined
  }
}

function resourceMetadataUrls(resource: string): string[] {
  const url = new URL(resource)
  const path = withoutTrailingSlash(url.pathname)
  return [...new Set([`${url.origin}/.well-known/oauth-protected-resource${path}`, `${url.origin}/.well-known/oauth-protected-resource`])]
}

function serverMetadataUrls(issuer: string): string[] {
  const url = new URL(issuer)
  const path = withoutTrailingSlash(url.pathname)
  if (!path) return [`${url.origin}/.well-known/oauth-authorization-server`, `${url.origin}/.well-known/openid-configuration`]
  return [
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
    `${url.origin}/.well-known/openid-configuration${path}`,
    `${url.origin}${path}/.well-known/openid-configuration`,
  ]
}

async function readJson(request: typeof fetch, url: string, init: RequestInit = {}): Promise<{ body: unknown, status: number } | undefined> {
  try {
    const response = await request(url, {
      ...init,
      headers: { accept: "application/json", ...init.headers },
      redirect: "error",
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    })
    return { body: JSON.parse(await readBody(response, { maxBytes: 1024 * 1024 })), status: response.status }
  }
  catch {
    return undefined
  }
}

async function discoverAuthorizationServer(mcp: string, request: typeof fetch, connection: string, expected?: string): Promise<AuthorizationServer> {
  const target = new URL(mcp)
  const invalid = () => connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ message: `authorization server for ${mcp}`, problem: "discovery", provider: connection })
  if (!isSafeEndpoint(mcp) || privateDestination(new URL(mcp))) throw invalid()
  let issuer: string | undefined
  let resource = mcp
  const advertised = await challengeMetadataUrl(mcp, request)
  for (const url of [...(advertised ? [advertised] : []), ...resourceMetadataUrls(mcp)]) {
    const response = await readJson(request, url)
    const metadata = response && response.status < 300 ? v.safeParse(resourceMetadataSchema, response.body) : undefined
    if (!metadata?.success) continue
    issuer = metadata.output.authorization_servers?.[0]
    const named = metadata.output.resource
    if (named) {
      if (!isSafeEndpoint(named)) throw invalid()
      const parent = new URL(named)
      const path = withoutTrailingSlash(parent.pathname)
      if (parent.origin !== target.origin || !(target.pathname === path || target.pathname.startsWith(path + "/"))) throw invalid()
      resource = named
    }
    break
  }
  issuer ??= expected ?? target.origin
  if (!isSafeEndpoint(issuer)) throw invalid()
  const origin = new URL(issuer).origin
  if (privateDestination(new URL(issuer)) || (expected ? normalizedIssuer(issuer) !== normalizedIssuer(expected) : origin !== target.origin)) throw invalid()
  for (const url of serverMetadataUrls(issuer)) {
    const response = await readJson(request, url)
    const metadata = response && response.status < 300 ? v.safeParse(serverMetadataSchema, response.body) : undefined
    if (!metadata?.success || normalizedIssuer(metadata.output.issuer) !== normalizedIssuer(expected ?? issuer)) continue
    const server = metadata.output
    const endpoints = [server.authorization_endpoint, server.token_endpoint, server.registration_endpoint, server.revocation_endpoint]
    if (endpoints.some(endpoint => endpoint && new URL(endpoint).origin !== origin)) throw invalid()
    return {
      authorizationEndpoint: server.authorization_endpoint,
      issuer: server.issuer,
      resource,
      tokenEndpoint: server.token_endpoint,
      ...(server.registration_endpoint ? { registrationEndpoint: server.registration_endpoint } : {}),
      ...(server.revocation_endpoint ? { revocationEndpoint: server.revocation_endpoint } : {}),
    }
  }
  throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ message: `authorization server metadata at ${issuer}`, problem: "discovery", provider: connection })
}

const storedServerSchema = v.object({
  authorizationEndpoint: safeEndpoint,
  issuer: safeEndpoint,
  registrationEndpoint: v.optional(safeEndpoint),
  resource: safeEndpoint,
  revocationEndpoint: v.optional(safeEndpoint),
  tokenEndpoint: safeEndpoint,
})

export async function authorizationServerKey(mcp: string, expected?: string) {
  return `connections-server/${await codeChallenge(JSON.stringify([mcp, expected && normalizedIssuer(expected)]))}`
}

/** The discovery record that a Connection of this provider uses. */
export async function storedServerKey(provider: ConnectionDefinition["provider"] | undefined): Promise<string | undefined> {
  if (!provider || isApiKeyProvider(provider) || isFederatedProvider(provider) || isBlueskyProvider(provider) || isChatGPTProvider(provider) || !provider.mcp || !isDiscovered(provider)) return
  return await authorizationServerKey(provider.mcp, provider.issuer)
}

/** Keep discovery stable across workers, including the callback, refresh and revocation. */
export async function authorizationServerFor(mcp: string, request: typeof fetch, connection: string, store: ConnectionStore, expected?: string): Promise<AuthorizationServer> {
  const key = await authorizationServerKey(mcp, expected)
  await store.removal?.retain(connection, key)
  const { secrets } = store
  const current = await secrets.read(key)
  if (current) return v.parse(storedServerSchema, JSON.parse(current.value))
  const server = await discoverAuthorizationServer(mcp, request, connection, expected)
  try {
    await secrets.replace({ expectedRevision: null, key, value: JSON.stringify(server) })
    return server
  }
  catch (error) {
    const winner = await secrets.read(key)
    if (!winner) throw error
    return v.parse(storedServerSchema, JSON.parse(winner.value))
  }
}

async function clientKey(issuer: string, redirectUri: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${withoutTrailingSlash(issuer)}\n${redirectUri}`)))
  return `connections-client/${Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("")}`
}

export interface ClientRegistrations {
  /**
   * The client registered at `server` for `redirectUri`. It registers one the first time, and again after
   * `forget()` or when the client secret expired. Concurrent callers share the client that is stored first.
   */
  client: (server: AuthorizationServer, input: { clientName: string, connection: string, redirectUri: string, scopes: readonly string[] }) => Promise<RegisteredClient & { key: string }>
  /** Forget a client that the authorization server rejected, so the next sign-in registers a new one. */
  forget: (key: string, clientId: string) => Promise<void>
  /** The client stored under `key`, if any. */
  stored: (key: string) => Promise<RegisteredClient | undefined>
  usableStored: (key: string) => Promise<RegisteredClient | undefined>
}

/** Registered clients, sealed in the Connections secret store under `connections-client/<hash>`. */
export function clientRegistrations(options: { now: () => number, request: typeof fetch, getStore: () => Promise<ConnectionStore> }): ClientRegistrations {
  const { now, request } = options

  async function read(key: string): Promise<{ client?: RegisteredClient, revision: string | null }> {
    const stored = await (await options.getStore()).secrets.read(key)
    if (!stored) return { revision: null }
    let value: unknown
    try {
      value = JSON.parse(stored.value)
    }
    catch {
      // Corrupted stored client JSON fails schema validation below.
    }
    const client = v.safeParse(storedClientSchema, value)
    return { ...(client.success ? { client: client.output } : {}), revision: stored.revision ?? null }
  }

  const usable = (client: RegisteredClient | undefined): client is RegisteredClient =>
    client !== undefined && (!client.secretExpiresAt || client.secretExpiresAt > now() + 60_000)

  return {
    async client(server, input) {
      const key = await clientKey(server.issuer, input.redirectUri)
      const store = await options.getStore()
      await store.removal?.retain(input.connection, key)
      const current = await read(key)
      if (usable(current.client)) return { ...current.client, key }
      if (!server.registrationEndpoint) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_DEFINITION({ connection: input.connection, problem: "registration" })
      const loopback = new URL(input.redirectUri).protocol === "http:"
      const response = await readJson(request, server.registrationEndpoint, {
        body: JSON.stringify({
          application_type: loopback ? "native" : "web",
          client_name: input.clientName,
          grant_types: ["authorization_code", "refresh_token"],
          redirect_uris: [input.redirectUri],
          response_types: ["code"],
          ...(input.scopes.length ? { scope: input.scopes.join(" ") } : {}),
          token_endpoint_auth_method: "none",
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      })
      const registration = response && response.status < 300 ? v.safeParse(registrationSchema, response.body) : undefined
      if (!registration?.success) {
        throw connectionsErrorDiagnostics.CONNECTIONS_PROVIDER_FAILED({ problem: "registration", provider: input.connection, status: response?.status })
      }
      const expiresAt = registration.output.client_secret_expires_at
      const client: RegisteredClient = {
        clientId: registration.output.client_id,
        ...(registration.output.client_secret ? { clientSecret: registration.output.client_secret } : {}),
        ...(expiresAt ? { secretExpiresAt: expiresAt * 1000 } : {}),
      }
      try {
        await store.secrets.replace({ expectedRevision: current.revision, key, value: JSON.stringify(client) })
        return { ...client, key }
      }
      catch (error) {
        const winner = await read(key)
        if (!usable(winner.client)) throw error
        return { ...winner.client, key }
      }
    },
    stored: async key => (await read(key)).client,
    async usableStored(key) {
      const { client } = await read(key)
      return usable(client) ? client : undefined
    },
    async forget(key, clientId) {
      const current = await read(key)
      if (current.client?.clientId !== clientId || current.revision === null) return
      await (await options.getStore()).secrets.replace({ expectedRevision: current.revision, key, value: JSON.stringify({ forgotten: clientId }) }).catch(() => undefined)
    },
  }
}

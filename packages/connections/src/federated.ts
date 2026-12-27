/**
 * Connections that the host signs in: the app stores no credential and there is no grant.
 *
 * Invariants:
 * - `connect()` runs once per attempt, before the request starts. A missing binding, a missing token, or a failed
 *   exchange therefore never marks a write as sent.
 * - On Cloudflare the binding is read from the env of the current request. A `federated_credentials` binding signs
 *   outside the Worker. An `oidc_tokens` binding gives the Worker an identity token to exchange.
 * - After an exchange one provider object keeps one short-lived credential. Callers share its renewal, except on Cloudflare.
 * - Nothing falls back to a stored key. An error never holds a token, a key, or a response body.
 */
import { readEnv } from "@vite-hub/internal/env"
import { getActiveCloudflareEnv, ownValue } from "@vite-hub/internal/runtime/cloudflare-env-lookup"
import { readVercelRuntimeOidcToken } from "@vite-hub/internal/runtime/vercel-oidc"

import { apiKeyOrigin, isSafeEndpoint } from "./api-key.ts"
import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"

import type { OidcExchangeOptions } from "@vite-hub/internal/runtime/oidc-exchange"
import type { ConnectionApiCatalog, ConnectionDefinition, ConnectionFederatedProvider, ConnectionRequestPolicy } from "./types.ts"

const EXCHANGE_TIMEOUT_MS = 30_000

type FederatedHost = Pick<ConnectionFederatedProvider, "approvalContext" | "connect" | "identity" | "revokeAt">

interface FederatedCredentialBinding {
  fetch: (request: Request) => Promise<Response>
}

interface OidcTokenBinding {
  getToken: () => Promise<string>
}

function requestBinding(binding: string): unknown {
  const value = ownValue(getActiveCloudflareEnv(), binding)
  if (!value) throw connectionsErrorDiagnostics.CONNECTIONS_FEDERATED_BINDING_MISSING({ binding })
  return value
}

export interface FederatedProviderOptions<TApis extends object> {
  /** Exact origins that receive signed requests, for example `["https://dynamodb.eu-west-1.amazonaws.com"]`. */
  origins: readonly string[]
  /** Typed API catalogs. Requests to their root URLs are also signed. */
  apis?: { readonly [TApi in keyof TApis]: ConnectionApiCatalog }
  /** Pacing, retries, and a timeout for provider requests. Each attempt is signed again. */
  requests?: ConnectionRequestPolicy
}

export function federatedRefusal(connection: string, { identity, revokeAt }: ConnectionFederatedProvider): ReturnType<typeof connectionsErrorDiagnostics.CONNECTIONS_INVALID_REQUEST> {
  return connectionsErrorDiagnostics.CONNECTIONS_INVALID_REQUEST({ connection, identity, problem: "federated", revokeAt })
}

export function federatedGrant(provider: ConnectionFederatedProvider): string {
  if (provider.approvalContext !== undefined) return `${provider.id}:${JSON.stringify([provider.identity, provider.approvalContext])}`
  return `${provider.id}:${provider.identity}`
}

export function isFederatedProvider(provider: ConnectionDefinition["provider"]): provider is ConnectionFederatedProvider {
  return Object.hasOwn(provider, "kind") && "kind" in provider && provider.kind === "federated"
}

export function federatedProvider<TApis extends object>(id: ConnectionFederatedProvider["id"], options: FederatedProviderOptions<TApis>, host: FederatedHost): ConnectionFederatedProvider<TApis> {
  const origins = options.origins.map(origin => origin.includes("*") ? undefined : apiKeyOrigin(origin)).filter(origin => origin !== undefined)
  const catalogs: readonly ConnectionApiCatalog[] = Object.values(options.apis ?? {})
  if (!origins.length || origins.length !== options.origins.length || !catalogs.every(catalog => isSafeEndpoint(catalog.rootUrl))) {
    throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_PROVIDER({ problem: id })
  }
  return {
    ...host,
    kind: "federated",
    id,
    origins,
    // SAFETY: An omitted catalog map is the empty map of the default `object` API type.
    apis: options.apis ?? ({} as ConnectionFederatedProvider<TApis>["apis"]),
    ...(options.requests ? { requests: options.requests } : {}),
  }
}

export function workerBinding(binding: string, trust: string): FederatedHost {
  return {
    identity: `Worker binding ${binding}`,
    revokeAt: `Remove \`${binding}\` from \`federated_credentials\` in the Wrangler config and deploy, or remove the Worker from ${trust}.`,
    connect: async () => {
      // SAFETY: Wrangler gives a `federated_credentials` binding this shape.
      const credentials = requestBinding(binding) as FederatedCredentialBinding
      return async (url, init) => await credentials.fetch(new Request(url, init))
    },
  }
}

export function exchangeOptions(request: typeof fetch): OidcExchangeOptions {
  return {
    fail: message => connectionsErrorDiagnostics.CONNECTIONS_OIDC_EXCHANGE_FAILED({ message }),
    fetch: async (input, init) => await request(input, { ...init, signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS) }),
    token: async () => {
      const token = await readVercelRuntimeOidcToken() ?? readEnv(globalThis.process?.env ?? {}, "VERCEL_OIDC_TOKEN")
      if (!token) throw connectionsErrorDiagnostics.CONNECTIONS_OIDC_TOKEN_MISSING()
      return token
    },
  }
}

function oidcBinding(binding: string): OidcTokenBinding {
  const value = requestBinding(binding)
  if (!value || typeof value !== "object" || !("getToken" in value) || typeof value.getToken !== "function") {
    throw connectionsErrorDiagnostics.CONNECTIONS_FEDERATED_BINDING_MISSING({ binding })
  }
  // SAFETY: Wrangler's OIDC binding exposes getToken as a method that returns a promise of a token.
  return value as OidcTokenBinding
}

/** Exchange options that read the identity token from a Cloudflare `oidc_tokens` binding. */
export function workerExchangeOptions(request: typeof fetch, binding: string): OidcExchangeOptions {
  oidcBinding(binding)
  const options = exchangeOptions(request)
  return {
    ...options,
    shareExchange: false,
    token: async () => {
      const credentials = oidcBinding(binding)
      return await credentials.getToken().catch(() => {
        throw options.fail(`Cloudflare issued no OIDC token for \`${binding}\`.`)
      })
    },
  }
}

export function sendWithBearer(request: typeof fetch, accessToken: string): Awaited<ReturnType<ConnectionFederatedProvider["connect"]>> {
  return async (url, init) => {
    const headers = new Headers(init.headers)
    headers.set("authorization", `Bearer ${accessToken}`)
    return await request(url, { ...init, headers })
  }
}

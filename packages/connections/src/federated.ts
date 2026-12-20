/**
 * Connections that the host signs in: the app stores no credential and there is no grant.
 *
 * Invariants:
 * - `connect()` runs once per attempt, before the request starts. A missing binding, a missing token, or a failed
 *   exchange therefore never marks a write as sent.
 * - On Cloudflare the binding is read from the env of the current request and signs outside the Worker.
 * - On Vercel one provider object keeps one short-lived credential, and callers share its renewal.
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

type FederatedHost = Pick<ConnectionFederatedProvider, "connect" | "identity" | "revokeAt">

interface FederatedCredentialBinding {
  fetch: (request: Request) => Promise<Response>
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
      const credentials = ownValue(getActiveCloudflareEnv(), binding) as FederatedCredentialBinding | undefined
      if (!credentials) throw connectionsErrorDiagnostics.CONNECTIONS_FEDERATED_BINDING_MISSING({ binding })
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

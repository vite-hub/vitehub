import { googleWorkloadIdentityToken } from "@vite-hub/internal/runtime/oidc-exchange"

import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { exchangeOptions, federatedProvider, workerBinding } from "./federated.ts"

import type { CredentialSource, GoogleAccessToken } from "@vite-hub/internal/runtime/oidc-exchange"
import type { FederatedProviderOptions } from "./federated.ts"
import type { ConnectionFederatedProvider } from "./types.ts"

export type GoogleCloudProviderOptions<TApis extends object = object> = FederatedProviderOptions<TApis> & ({
  /** Cloudflare: the name of a `federated_credentials` binding with `"provider": "gcp"`. It holds the pool, the service account, and the scopes. */
  binding: string
  scopes?: never
  serviceAccount?: never
  workloadIdentityProvider?: never
} | {
  /** Vercel: `projects/<NUMBER>/locations/global/workloadIdentityPools/<POOL>/providers/<PROVIDER>`. */
  workloadIdentityProvider: string
  /** The service account to impersonate. Without it, Google sees the federated identity. */
  serviceAccount?: string
  /** Default: `["https://www.googleapis.com/auth/cloud-platform"]`. */
  scopes?: string[]
  binding?: never
})

/**
 * A Google Cloud API that the app calls through Workload Identity Federation, without a service account key.
 *
 * On Cloudflare a `federated_credentials` binding adds the access token. On Vercel the app exchanges its OIDC token
 * for a short-lived one. For Gmail and other user accounts use `google()` from `@vite-hub/connections/google`.
 */
export function googleCloud<const TApis extends object = object>(options: GoogleCloudProviderOptions<TApis>): ConnectionFederatedProvider<TApis> {
  const { binding, scopes, serviceAccount, workloadIdentityProvider } = options
  if (serviceAccount !== undefined && !serviceAccount.trim()) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_PROVIDER({ problem: "google-cloud" })
  if (binding && !scopes && !serviceAccount && !workloadIdentityProvider) return federatedProvider("google-cloud", options, workerBinding(binding, "the Workload Identity provider in Google Cloud"))
  if (binding || !workloadIdentityProvider) throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_PROVIDER({ problem: "google-cloud" })
  let token: CredentialSource<GoogleAccessToken> | undefined
  return federatedProvider("google-cloud", options, {
    identity: serviceAccount ?? workloadIdentityProvider,
    revokeAt: `Remove this project from \`${workloadIdentityProvider}\` in Google Cloud.`,
    connect: async (request) => {
      token ??= googleWorkloadIdentityToken({ ...exchangeOptions(request), scopes, serviceAccount, workloadIdentityProvider })
      const { accessToken } = await token()
      return async (url, init) => {
        const headers = new Headers(init.headers)
        headers.set("authorization", `Bearer ${accessToken}`)
        return await request(url, { ...init, headers })
      }
    },
  })
}

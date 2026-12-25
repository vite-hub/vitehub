import { entraClientAssertionToken } from "@vite-hub/internal/runtime/oidc-exchange"

import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import { exchangeOptions, federatedProvider, sendWithBearer, workerExchangeOptions } from "./federated.ts"

import type { CredentialSource, OidcAccessToken } from "@vite-hub/internal/runtime/oidc-exchange"
import type { FederatedProviderOptions } from "./federated.ts"
import type { ConnectionFederatedProvider } from "./types.ts"

export interface AzureProviderOptions<TApis extends object = object> extends FederatedProviderOptions<TApis> {
  /** The Microsoft Entra tenant of the app registration. */
  tenantId: string
  /** The application (client) ID of the app registration that trusts the OIDC issuer of the host. */
  clientId: string
  /** The Azure service to get a token for, for example `https://management.azure.com/.default`. */
  scope: string
  /** Cloudflare: the name of an `oidc_tokens` binding with the audience `api://AzureADTokenExchange` and `"alg": "RS256"`. */
  binding?: string
}

/**
 * An Azure API that the app calls as a Microsoft Entra app registration, without a client secret.
 *
 * The app exchanges the OIDC token of its host for a short-lived access token: from an `oidc_tokens` binding on
 * Cloudflare, or from the Function on Vercel.
 */
export function azure<const TApis extends object = object>(options: AzureProviderOptions<TApis>): ConnectionFederatedProvider<TApis> {
  const { binding, clientId, scope, tenantId } = options
  if (!clientId || !scope || !tenantId || binding === "") throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_PROVIDER({ problem: "azure" })
  let token: CredentialSource<OidcAccessToken> | undefined
  return federatedProvider("azure", options, {
    identity: clientId,
    approvalContext: JSON.stringify([tenantId, scope]),
    revokeAt: `Remove the federated credential of this project from the app registration \`${clientId}\` in Microsoft Entra.`,
    connect: async (request) => {
      const exchange = binding ? workerExchangeOptions(request, binding) : exchangeOptions(request)
      token ??= entraClientAssertionToken({ ...exchange, clientId, scope, tenantId })
      return sendWithBearer(request, (await token()).accessToken)
    },
  })
}

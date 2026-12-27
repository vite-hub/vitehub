import { entraClientAssertionToken } from "@vite-hub/internal/runtime/oidc-exchange"

import { getFilesSdkPeerInstall } from "../internal/files-sdk-peers.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"
import { exchangeFailed, vercelOidcToken } from "./keyless.ts"

import type { AzureAdapterOptions } from "files-sdk/azure"
import type { AzureBlobStoreConfig } from "../types.ts"

/** The Microsoft Entra credential of a store with `managedIdentity` or `tenantId`, or `undefined` for a store with a stored key. */
export async function azureIdentity({ clientId, driver, managedIdentity, tenantId }: AzureBlobStoreConfig): Promise<AzureAdapterOptions["credential"]> {
  if (managedIdentity) {
    const { ManagedIdentityCredential } = await importOptionalPeer(() => import("@azure/identity"), "@azure/identity", driver, getFilesSdkPeerInstall(driver))
    return new ManagedIdentityCredential({ clientId })
  }
  if (!tenantId || !clientId) return undefined
  const source = entraClientAssertionToken({ clientId, fail: exchangeFailed, scope: "https://storage.azure.com/.default", tenantId, token: vercelOidcToken })
  return {
    getToken: async () => {
      const { accessToken, expiresAt } = await source()
      return { expiresOnTimestamp: expiresAt, token: accessToken }
    },
  }
}

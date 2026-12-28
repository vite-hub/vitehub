import { assertAzureIdentityOptions } from "../internal/azure-identity-options.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"
import { getFilesSdkPeerInstall } from "../internal/files-sdk-peers.ts"
import { azureIdentity } from "./azure-identity.ts"
import { withAzureConditions } from "./files-sdk-conditional.ts"
import { createFilesSdkDriver } from "./files-sdk.ts"

import type { BlobDriverAdapter, AzureBlobStoreConfig } from "../types.ts"

export function createDriver(options: AzureBlobStoreConfig): BlobDriverAdapter<AzureBlobStoreConfig> {
  assertAzureIdentityOptions(options, "azure")
  return createFilesSdkDriver(options, async (options) => {
    const { azure } = await importOptionalPeer(() => import("files-sdk/azure"), "files-sdk/azure", options.driver, getFilesSdkPeerInstall(options.driver))
    return withAzureConditions(azure({ ...options, credential: await azureIdentity(options) }))
  })
}

import { importOptionalPeer } from "../internal/optional-peer.ts"
import { getFilesSdkPeerInstall } from "../internal/files-sdk-peers.ts"
import { azureIdentity } from "./azure-identity.ts"
import { createFilesSdkDriver } from "./files-sdk.ts"

import type { BlobDriverAdapter, AzureBlobStoreConfig } from "../types.ts"

export function createDriver(options: AzureBlobStoreConfig): BlobDriverAdapter<AzureBlobStoreConfig> {
  return createFilesSdkDriver(options, async (options) => {
    const { azure } = await importOptionalPeer(() => import("files-sdk/azure"), "files-sdk/azure", options.driver, getFilesSdkPeerInstall(options.driver))
    return azure({ ...options, credential: await azureIdentity(options) })
  })
}

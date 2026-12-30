import { importOptionalPeer } from "../internal/optional-peer.ts"
import { getFilesSdkPeerInstall } from "../internal/files-sdk-peers.ts"
import { createFilesSdkDriver } from "./files-sdk.ts"
import { createKeylessS3Adapter } from "./s3-keyless.ts"
import { isSupabaseStorageEndpoint } from "../internal/driver-capabilities.ts"
import { signS3Request } from "./s3-sign.ts"

import type { BlobDriverAdapter, S3BlobStoreConfig } from "../types.ts"

export function createDriver(options: S3BlobStoreConfig): BlobDriverAdapter<S3BlobStoreConfig> {
  const supabase = isSupabaseStorageEndpoint(options.endpoint)
  const driver = createFilesSdkDriver(options, async options => await createKeylessS3Adapter(options)
    ?? (await importOptionalPeer(() => import("files-sdk/s3"), "files-sdk/s3", options.driver, getFilesSdkPeerInstall(options.driver))).s3({ ...options, ...supabase && { conditional: true } }))
  if (!supabase) return driver
  const { bucket, credentials, endpoint, forcePathStyle, region } = options
  return { ...driver, sign: (pathname, signOptions) => signS3Request({ bucket, client: { credentials, endpoint, forcePathStyle, region }, driver: "s3" }, pathname, signOptions) }
}

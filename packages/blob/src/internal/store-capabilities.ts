import { azureCapabilities, cloudflareCapabilities, fsCapabilities, gcsCapabilities, minioCapabilities, netlifyBlobsCapabilities, vercelCapabilities } from "../capabilities.ts"
import { getOptionalBucket } from "../drivers/cloudflare-native.ts"
import { s3StoreCapabilities } from "./driver-capabilities.ts"
import { cloudflareHttpCapabilities } from "./capability-variants.ts"

import type { BlobCapabilities } from "../capabilities.ts"
import type { ResolvedBlobStoreConfig } from "../types.ts"

/** The capabilities of a configured store, read before its driver loads. */
export function blobStoreCapabilities(store: ResolvedBlobStoreConfig): BlobCapabilities {
  switch (store.driver) {
    case "azure": return azureCapabilities
    case "cloudflare": return getOptionalBucket(store) || store.localFallback ? cloudflareCapabilities : cloudflareHttpCapabilities
    case "fs": return fsCapabilities
    case "gcs": return gcsCapabilities
    case "minio": return minioCapabilities
    case "netlify-blobs": return netlifyBlobsCapabilities
    case "s3": return s3StoreCapabilities(store.endpoint)
    case "vercel": return vercelCapabilities
  }
}

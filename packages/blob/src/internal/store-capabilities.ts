import { fsCapabilities, gcsCapabilities, minioCapabilities, netlifyBlobsCapabilities, vercelCapabilities } from "../capabilities.ts"
import { getOptionalBucket } from "../drivers/cloudflare-native.ts"
import { cloudflareBindingCapabilities } from "../drivers/cloudflare-runtime.ts"
import { s3StoreCapabilities } from "./driver-capabilities.ts"
import { azureStoreCapabilities, cloudflareHttpCapabilities, vercelUnsignedCapabilities } from "./capability-variants.ts"

import type { BlobCapabilities } from "../capabilities.ts"
import type { ResolvedBlobStoreConfig, ResolvedCloudflareR2BlobStoreConfig } from "../types.ts"

/** The capabilities of a configured store, read before its driver loads. */
export function blobStoreCapabilities(store: ResolvedBlobStoreConfig): BlobCapabilities {
  switch (store.driver) {
    case "azure": return azureStoreCapabilities(store)
    case "cloudflare": return cloudflareStoreCapabilities(store)
    case "fs": return fsCapabilities
    case "gcs": return gcsCapabilities
    case "minio": return minioCapabilities
    case "netlify-blobs": return netlifyBlobsCapabilities
    case "s3": return s3StoreCapabilities(store.endpoint)
    case "vercel": return store.token || globalThis.process?.env?.BLOB_READ_WRITE_TOKEN ? vercelCapabilities : vercelUnsignedCapabilities
  }
}

function cloudflareStoreCapabilities(store: ResolvedCloudflareR2BlobStoreConfig): BlobCapabilities {
  if (!getOptionalBucket(store)) return store.localFallback ? fsCapabilities : cloudflareHttpCapabilities
  return cloudflareBindingCapabilities(store)
}

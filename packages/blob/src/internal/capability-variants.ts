import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { azureCapabilities } from "../capabilities.ts"
import { filesSdkCapabilities, r2NeedsBinding, r2SignMaxSize, r2SignNeedsCredentials } from "./capability-parts.ts"

import type { BlobCapabilities } from "../capabilities.ts"
import type { ResolvedBlobStoreConfig } from "../types.ts"

const vercelNeedsToken = "Vercel Blob signs uploads with `BLOB_READ_WRITE_TOKEN`. This store has no token and only uses Vercel OIDC."

export const cloudflareHttpCapabilities: BlobCapabilities = defineDriverCapabilities("cloudflare", {
  cacheControl: true,
  createOnly: false,
  ifMatch: false,
  metadata: true,
  multipart: true,
  nativeRange: false,
  signContentLength: true,
  signCreateOnly: true,
  signGet: true,
  signMaxSize: false,
  signPut: true,
}, {
  createOnly: r2NeedsBinding("has no conditional write"),
  ifMatch: r2NeedsBinding("has no conditional write"),
  nativeRange: r2NeedsBinding("reads the object and slices the byte range locally"),
  signGet: r2SignNeedsCredentials,
  signMaxSize: r2SignMaxSize,
  signPut: r2SignNeedsCredentials,
})

export const s3CompatibleCapabilities: BlobCapabilities = filesSdkCapabilities("s3", false)
export const azureUnsignedCapabilities: BlobCapabilities = filesSdkCapabilities("azure", false, "This Azure store has no credential that can sign new URLs.")
export const gcsUnsignedCapabilities: BlobCapabilities = filesSdkCapabilities("gcs", false, "This GCS store has no Google Cloud signing identity.")

export function azureStoreCapabilities(store: Extract<ResolvedBlobStoreConfig, { driver: "azure" }>): BlobCapabilities {
  return (store.sasToken || store.secretEnv?.sasToken)
    && !(store.accountKey || store.secretEnv?.accountKey || store.connectionString || store.secretEnv?.connectionString)
    ? azureUnsignedCapabilities
    : azureCapabilities
}

export const cloudflareUnsignedCapabilities: BlobCapabilities = defineDriverCapabilities("cloudflare", {
  cacheControl: true,
  createOnly: true,
  ifMatch: true,
  metadata: true,
  multipart: true,
  nativeRange: true,
  signContentLength: false,
  signCreateOnly: false,
  signGet: false,
  signMaxSize: false,
  signPut: false,
}, {
  signContentLength: r2SignNeedsCredentials,
  signCreateOnly: r2SignNeedsCredentials,
  signGet: r2SignNeedsCredentials,
  signMaxSize: r2SignMaxSize,
  signPut: r2SignNeedsCredentials,
})

export const vercelUnsignedCapabilities: BlobCapabilities = defineDriverCapabilities("vercel", {
  cacheControl: false,
  createOnly: true,
  ifMatch: true,
  metadata: false,
  multipart: true,
  nativeRange: false,
  signContentLength: false,
  signCreateOnly: false,
  signGet: false,
  signMaxSize: false,
  signPut: false,
}, {
  cacheControl: "ViteHub does not set a cache header on Vercel Blob objects.",
  metadata: "Vercel Blob keeps no custom metadata.",
  nativeRange: "Vercel Blob reads the object and slices the byte range locally.",
  signContentLength: "A Vercel Blob client token cannot bind an exact size.",
  signCreateOnly: vercelNeedsToken,
  signGet: "Vercel Blob has no expiring read URL. Serve the object with `blob.serve()`.",
  signMaxSize: vercelNeedsToken,
  signPut: vercelNeedsToken,
})

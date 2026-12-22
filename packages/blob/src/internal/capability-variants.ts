import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { azureCapabilities } from "../capabilities.ts"
import { filesSdkCapabilities, r2NeedsBinding, r2SignMaxSize, r2SignNeedsCredentials } from "./capability-parts.ts"

import type { BlobCapabilities } from "../capabilities.ts"
import type { ResolvedBlobStoreConfig } from "../types.ts"

const keylessSignedPut = "ViteHub signs a plain `PUT` URL on this provider, and that URL cannot bind this option."
const keylessMultipart = "This store has no stored key, so ViteHub reaches it over plain HTTP, without the multipart API of the provider SDK. Upload the file with one `put()`."
const federatedBindingCannotSign = "A Cloudflare federated credential binding signs each request outside the Worker, so the Worker has no key to sign a URL. Serve the object with `blob.serve()`."
const keylessGcsCannotSign = "A GCS store without a stored key has no Google signing identity. Serve the object with `blob.serve()`."

function keylessStoreCapabilities(driver: "gcs" | "s3", signNote?: string): BlobCapabilities {
  const flags = { cacheControl: true, createOnly: true, ifMatch: true, metadata: true, multipart: false, nativeRange: true, signContentLength: false, signCreateOnly: false, signMaxSize: false } as const
  const reasons = {
    multipart: keylessMultipart,
    signContentLength: signNote ?? keylessSignedPut,
    signCreateOnly: signNote ?? keylessSignedPut,
    signMaxSize: signNote ?? keylessSignedPut,
  }
  return signNote
    ? defineDriverCapabilities(driver, { ...flags, signGet: false, signPut: false }, { ...reasons, signGet: signNote, signPut: signNote })
    : defineDriverCapabilities(driver, { ...flags, signGet: true, signPut: true }, reasons)
}

/** An S3 store that reaches AWS through a Cloudflare `federated_credentials` binding. */
export const s3BindingCapabilities: BlobCapabilities = keylessStoreCapabilities("s3", federatedBindingCannotSign)
/** An S3 store that exchanges the Vercel OIDC token for temporary AWS credentials. */
export const s3RoleCapabilities: BlobCapabilities = keylessStoreCapabilities("s3")
/** A GCS store that reaches Google Cloud through a Cloudflare `federated_credentials` binding. */
export const gcsBindingCapabilities: BlobCapabilities = keylessStoreCapabilities("gcs", federatedBindingCannotSign)
/** A GCS store that exchanges the Vercel OIDC token for a Google access token. */
export const gcsWorkloadIdentityCapabilities: BlobCapabilities = keylessStoreCapabilities("gcs", keylessGcsCannotSign)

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
export const supabaseCapabilities: BlobCapabilities = filesSdkCapabilities("supabase", false)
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

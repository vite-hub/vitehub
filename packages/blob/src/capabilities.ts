import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { filesSdkCapabilities, r2NeedsBinding, r2SignMaxSize, r2SignNeedsCredentials } from "./internal/capability-parts.ts"

/**
 * What one Blob driver can do. Read it from `blob.capabilities` before a call that a driver may not support. A call
 * that needs a `false` flag returns `BLOB_OPERATION_UNSUPPORTED` with the reason.
 *
 * - `createOnly`: `put()` with `overwrite: false`.
 * - `ifMatch`: `put()` with `ifMatch`.
 * - `cacheControl`: `put()` and `createMultipartUpload()` with `cacheControl`.
 * - `metadata`: `put()` and `createMultipartUpload()` with `metadata`.
 * - `multipart`: `createMultipartUpload()` and `resumeMultipartUpload()`.
 * - `nativeRange`: `stream()` with `range` reads only the requested bytes from the provider instead of slicing locally.
 *   This flag does not restrict range reads.
 * - `signGet` and `signPut`: `sign()` with that method.
 * - `signContentLength`, `signCreateOnly`, and `signMaxSize`: that option of a signed `PUT`.
 */
export type BlobCapabilities = Readonly<{
  cacheControl: boolean
  createOnly: boolean
  ifMatch: boolean
  metadata: boolean
  multipart: boolean
  nativeRange: boolean
  signContentLength: boolean
  signCreateOnly: boolean
  signGet: boolean
  signMaxSize: boolean
  signPut: boolean
}>

export const fsCapabilities: BlobCapabilities = defineDriverCapabilities("fs", {
  cacheControl: true,
  createOnly: true,
  ifMatch: true,
  metadata: true,
  multipart: true,
  nativeRange: false,
  signContentLength: true,
  signCreateOnly: false,
  signGet: true,
  signMaxSize: true,
  signPut: true,
}, {
  nativeRange: "The fs driver reads the object and slices the byte range locally.",
  signCreateOnly: "The fs driver signs links to the app, and the app does not check that the object is new when the link is used.",
})

export const cloudflareCapabilities: BlobCapabilities = defineDriverCapabilities("cloudflare", {
  cacheControl: true,
  createOnly: true,
  ifMatch: true,
  metadata: true,
  multipart: true,
  nativeRange: true,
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

export const vercelCapabilities: BlobCapabilities = defineDriverCapabilities("vercel", {
  cacheControl: false,
  createOnly: true,
  ifMatch: true,
  metadata: false,
  multipart: true,
  nativeRange: false,
  signContentLength: false,
  signCreateOnly: true,
  signGet: false,
  signMaxSize: true,
  signPut: true,
}, {
  cacheControl: "ViteHub does not set a cache header on Vercel Blob objects.",
  metadata: "Vercel Blob keeps no custom metadata.",
  nativeRange: "Vercel Blob reads the object and slices the byte range locally.",
  signContentLength: "A Vercel Blob client token cannot bind an exact size. Bind the largest size with `maxSize`.",
  signGet: "Vercel Blob has no expiring read URL. Serve the object with `blob.serve()`.",
  signPut: "Vercel Blob signs uploads with `BLOB_READ_WRITE_TOKEN`. A store that only uses Vercel OIDC cannot sign.",
})

const noSignedUrls = "Netlify Blobs has no signed URL. Serve the object with `blob.serve()`, or upload it through `handleUpload()`."

export const netlifyBlobsCapabilities: BlobCapabilities = defineDriverCapabilities("netlify-blobs", {
  cacheControl: false,
  createOnly: true,
  ifMatch: true,
  metadata: true,
  multipart: false,
  nativeRange: false,
  signContentLength: false,
  signCreateOnly: false,
  signGet: false,
  signMaxSize: false,
  signPut: false,
}, {
  cacheControl: "Netlify Blobs keeps no cache header on an object.",
  multipart: "Netlify Blobs has no multipart upload. Upload the file with one `put()`.",
  nativeRange: "Netlify Blobs reads the object and slices the byte range locally.",
  signContentLength: noSignedUrls,
  signCreateOnly: noSignedUrls,
  signGet: noSignedUrls,
  signMaxSize: noSignedUrls,
  signPut: noSignedUrls,
})

export const s3Capabilities: BlobCapabilities = filesSdkCapabilities("s3", true)

export const minioCapabilities: BlobCapabilities = filesSdkCapabilities("minio", false)

export const gcsCapabilities: BlobCapabilities = filesSdkCapabilities("gcs", false)

export const azureCapabilities: BlobCapabilities = filesSdkCapabilities("azure", false)

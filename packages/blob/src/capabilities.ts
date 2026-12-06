import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

/**
 * What one Blob driver can do. Read it from `blob.capabilities` before a call that a driver may not support. A call
 * that needs a `false` flag returns `BLOB_OPERATION_UNSUPPORTED` with the reason.
 *
 * - `createOnly`: `put()` with `overwrite: false`.
 * - `ifMatch`: `put()` with `ifMatch`.
 * - `customMetadata`: `put()` and `createMultipartUpload()` with `customMetadata`.
 * - `multipart`: `createMultipartUpload()` and `resumeMultipartUpload()`.
 * - `signGet` and `signPut`: `sign()` with that method.
 * - `signContentLength`, `signCreateOnly`, and `signMaxSize`: that option of a signed `PUT`.
 */
export type BlobCapabilities = Readonly<{
  createOnly: boolean
  customMetadata: boolean
  ifMatch: boolean
  multipart: boolean
  signContentLength: boolean
  signCreateOnly: boolean
  signGet: boolean
  signMaxSize: boolean
  signPut: boolean
}>

export const fsCapabilities: BlobCapabilities = defineDriverCapabilities("fs", {
  createOnly: true,
  customMetadata: true,
  ifMatch: true,
  multipart: true,
  signContentLength: true,
  signCreateOnly: false,
  signGet: true,
  signMaxSize: true,
  signPut: true,
}, {
  signCreateOnly: "The fs driver signs links to the app, and the app does not check that the object is new when the link is used.",
})

const r2SignNeedsCredentials = "R2 signs links with the S3 API, so it needs `accountId`, `accessKeyId`, `secretAccessKey`, and `bucketName`."

export const cloudflareCapabilities: BlobCapabilities = defineDriverCapabilities("cloudflare", {
  createOnly: true,
  customMetadata: true,
  ifMatch: true,
  multipart: true,
  signContentLength: true,
  signCreateOnly: true,
  signGet: true,
  signMaxSize: false,
  signPut: true,
}, {
  signGet: r2SignNeedsCredentials,
  signMaxSize: "An R2 signed URL cannot bind a largest size. Bind the exact size with `contentLength`.",
  signPut: r2SignNeedsCredentials,
})

/** A `cloudflare` store without its R2 binding, which uses the R2 HTTP API. */
export const cloudflareHttpCapabilities: BlobCapabilities = defineDriverCapabilities("cloudflare", {
  createOnly: false,
  customMetadata: true,
  ifMatch: false,
  multipart: false,
  signContentLength: true,
  signCreateOnly: true,
  signGet: true,
  signMaxSize: false,
  signPut: true,
}, {
  createOnly: "Without its R2 binding, the store uses the R2 HTTP API, which has no conditional write. Add the binding.",
  ifMatch: "Without its R2 binding, the store uses the R2 HTTP API, which has no conditional write. Add the binding.",
  multipart: "Without its R2 binding, the store uses the R2 HTTP API, which has no multipart upload. Add the binding.",
  signGet: r2SignNeedsCredentials,
  signMaxSize: "An R2 signed URL cannot bind a largest size. Bind the exact size with `contentLength`.",
  signPut: r2SignNeedsCredentials,
})

export const vercelCapabilities: BlobCapabilities = defineDriverCapabilities("vercel", {
  createOnly: true,
  customMetadata: false,
  ifMatch: true,
  multipart: true,
  signContentLength: false,
  signCreateOnly: true,
  signGet: false,
  signMaxSize: true,
  signPut: true,
}, {
  customMetadata: "Vercel Blob keeps no custom metadata.",
  signContentLength: "A Vercel Blob client token cannot bind an exact size. Bind the largest size with `maxSize`.",
  signGet: "Vercel Blob has no expiring read URL. Serve the object with `blob.serve()`.",
  signPut: "Vercel Blob signs uploads with `BLOB_READ_WRITE_TOKEN`. A store that only uses Vercel OIDC cannot sign.",
})

const noSignedUrls = "Netlify Blobs has no signed URL. Serve the object with `blob.serve()`, or upload it through `handleUpload()`."

export const netlifyBlobsCapabilities: BlobCapabilities = defineDriverCapabilities("netlify-blobs", {
  createOnly: true,
  customMetadata: true,
  ifMatch: true,
  multipart: false,
  signContentLength: false,
  signCreateOnly: false,
  signGet: false,
  signMaxSize: false,
  signPut: false,
}, {
  multipart: "Netlify Blobs has no multipart upload. Upload the file with one `put()`.",
  signContentLength: noSignedUrls,
  signCreateOnly: noSignedUrls,
  signGet: noSignedUrls,
  signMaxSize: noSignedUrls,
  signPut: noSignedUrls,
})

const filesSdkMultipart = "ViteHub does not use the multipart upload of this provider yet. Upload the file with one `put()`."
const filesSdkSignedPut = "ViteHub signs a plain `PUT` URL on this provider, and that URL cannot bind this option."
const noConditionalWrite = "This provider has no conditional write."

function filesSdkCapabilities(driver: string, conditional: boolean, signNote?: string): BlobCapabilities {
  const flags = {
    customMetadata: true,
    multipart: false,
    signContentLength: false,
    signCreateOnly: false,
    signGet: true,
    signMaxSize: false,
    signPut: true,
  } as const
  const reasons = {
    multipart: filesSdkMultipart,
    signContentLength: filesSdkSignedPut,
    signCreateOnly: filesSdkSignedPut,
    signMaxSize: filesSdkSignedPut,
    ...(signNote ? { signGet: signNote, signPut: signNote } : {}),
  }
  return conditional
    ? defineDriverCapabilities(driver, { ...flags, createOnly: true, ifMatch: true }, reasons)
    : defineDriverCapabilities(driver, { ...flags, createOnly: false, ifMatch: false }, { ...reasons, createOnly: noConditionalWrite, ifMatch: noConditionalWrite })
}

/** An `s3` store on AWS. An S3-compatible endpoint uses {@link s3CompatibleCapabilities}. */
export const s3Capabilities: BlobCapabilities = filesSdkCapabilities("s3", true)

/** An `s3` store with an `endpoint` outside AWS, where ViteHub cannot rely on a conditional write. */
export const s3CompatibleCapabilities: BlobCapabilities = filesSdkCapabilities("s3", false)

export const minioCapabilities: BlobCapabilities = filesSdkCapabilities("minio", false)

export const gcsCapabilities: BlobCapabilities = filesSdkCapabilities("gcs", false)

export const azureCapabilities: BlobCapabilities = filesSdkCapabilities("azure", false, "Azure signs links only with an account key or a SAS signer.")

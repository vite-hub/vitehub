import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { BlobCapabilities } from "../capabilities.ts"

export const r2SignNeedsCredentials = "R2 signs links with the S3 API, so it needs `accountId`, `accessKeyId`, `secretAccessKey`, and `bucketName`."
export const r2SignMaxSize = "An R2 signed URL cannot bind a largest size. Bind the exact size with `contentLength`."

export function r2NeedsBinding(limit: string): string {
  return `Needs the R2 binding. Without it, the store uses the R2 HTTP API, which ${limit}.`
}

const filesSdkMultipart = "ViteHub uploads each part through the multipart API of the provider."
const gcsMultipart = "A GCS resumable upload takes its chunks in order, so ViteHub cannot upload parts in any order or in separate requests. Upload the file with one `put()`."
const filesSdkSignedPut = "ViteHub signs a plain `PUT` URL on this provider, and that URL cannot bind this option."
const awsOnlyConditionalWrite = "Only on AWS. An S3-compatible endpoint has no conditional write that ViteHub relies on."
const supabaseIfMatch = "Supabase Storage ignores `If-Match`, so the write could replace a newer object. Use `overwrite: false` to create an object once."
const supabaseSignMaxSize = "A Supabase signed `PUT` URL cannot bind a largest size. Bind the exact size with `contentLength`."
const noConditionalWrite = "This provider has no conditional write."

export function filesSdkCapabilities(driver: string, conditional: boolean, signNote?: string): BlobCapabilities {
  const multipart = driver !== "gcs"
  const flags = {
    cacheControl: true,
    metadata: true,
    multipart,
    nativeRange: true,
    signContentLength: false,
    signCreateOnly: false,
    signMaxSize: false,
  } as const
  const reasons = {
    multipart: multipart ? filesSdkMultipart : gcsMultipart,
    signContentLength: filesSdkSignedPut,
    signCreateOnly: filesSdkSignedPut,
    signMaxSize: filesSdkSignedPut,
  }
  if (driver === "supabase") return defineDriverCapabilities("s3", {
    ...flags, createOnly: true, ifMatch: false, signContentLength: true, signCreateOnly: true, signGet: true, signPut: true,
  }, { ...reasons, ifMatch: supabaseIfMatch, signMaxSize: supabaseSignMaxSize })
  if (signNote) return defineDriverCapabilities(driver, {
    ...flags, createOnly: false, ifMatch: false, signGet: false, signPut: false,
  }, { ...reasons, createOnly: noConditionalWrite, ifMatch: noConditionalWrite, signGet: signNote, signPut: signNote })
  return conditional
    ? defineDriverCapabilities(driver, { ...flags, createOnly: true, ifMatch: true, signGet: true, signPut: true }, { ...reasons, createOnly: awsOnlyConditionalWrite, ifMatch: awsOnlyConditionalWrite })
    : defineDriverCapabilities(driver, { ...flags, createOnly: false, ifMatch: false, signGet: true, signPut: true }, { ...reasons, createOnly: noConditionalWrite, ifMatch: noConditionalWrite })
}

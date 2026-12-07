import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { BlobCapabilities } from "../capabilities.ts"

export const r2SignNeedsCredentials = "R2 signs links with the S3 API, so it needs `accountId`, `accessKeyId`, `secretAccessKey`, and `bucketName`."
export const r2SignMaxSize = "An R2 signed URL cannot bind a largest size. Bind the exact size with `contentLength`."

export function r2NeedsBinding(limit: string): string {
  return `Needs the R2 binding. Without it, the store uses the R2 HTTP API, which ${limit}.`
}

const filesSdkMultipart = "ViteHub does not use the multipart upload of this provider yet. Upload the file with one `put()`."
const filesSdkSignedPut = "ViteHub signs a plain `PUT` URL on this provider, and that URL cannot bind this option."
const awsOnlyConditionalWrite = "Only on AWS. An S3-compatible endpoint has no conditional write that ViteHub relies on."
const noConditionalWrite = "This provider has no conditional write."

export function filesSdkCapabilities(driver: string, conditional: boolean, signNote?: string): BlobCapabilities {
  const flags = {
    cacheControl: true,
    metadata: true,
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
    ? defineDriverCapabilities(driver, { ...flags, createOnly: true, ifMatch: true }, { ...reasons, createOnly: awsOnlyConditionalWrite, ifMatch: awsOnlyConditionalWrite })
    : defineDriverCapabilities(driver, { ...flags, createOnly: false, ifMatch: false }, { ...reasons, createOnly: noConditionalWrite, ifMatch: noConditionalWrite })
}

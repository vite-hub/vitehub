import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { filesSdkCapabilities, r2NeedsBinding, r2SignMaxSize, r2SignNeedsCredentials } from "./capability-parts.ts"

import type { BlobCapabilities } from "../capabilities.ts"

export const cloudflareHttpCapabilities: BlobCapabilities = defineDriverCapabilities("cloudflare", {
  cacheControl: true,
  createOnly: false,
  ifMatch: false,
  metadata: true,
  multipart: false,
  signContentLength: true,
  signCreateOnly: true,
  signGet: true,
  signMaxSize: false,
  signPut: true,
}, {
  createOnly: r2NeedsBinding("has no conditional write"),
  ifMatch: r2NeedsBinding("has no conditional write"),
  multipart: r2NeedsBinding("has no multipart upload"),
  signGet: r2SignNeedsCredentials,
  signMaxSize: r2SignMaxSize,
  signPut: r2SignNeedsCredentials,
})

export const s3CompatibleCapabilities: BlobCapabilities = filesSdkCapabilities("s3", false)

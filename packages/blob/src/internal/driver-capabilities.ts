import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import { s3Capabilities } from "../capabilities.ts"
import { s3CompatibleCapabilities } from "./capability-variants.ts"

import type { BlobCapabilities } from "../capabilities.ts"
import type { BlobDriverAdapter } from "../types.ts"

function isAwsEndpoint(endpoint: string | undefined): boolean {
  if (!endpoint) return true
  try {
    return /(^|\.)amazonaws\.com(\.cn)?$/.test(new URL(endpoint).hostname)
  }
  catch {
    return false
  }
}

export function s3StoreCapabilities(endpoint: string | undefined): BlobCapabilities {
  return isAwsEndpoint(endpoint) ? s3Capabilities : s3CompatibleCapabilities
}

const missingMethod = (method: string) => `The driver has no \`${method}\` method.`

/** The capabilities of a driver: its own, or the ones that its methods give. */
export function blobDriverCapabilities(driver: BlobDriverAdapter<unknown>): BlobCapabilities {
  if (driver.capabilities) return driver.capabilities
  const conditional = Boolean(driver.putIf)
  const multipart = Boolean(driver.createMultipartUpload && driver.resumeMultipartUpload)
  const nativeRange = Boolean(driver.getStream)
  const sign = Boolean(driver.sign)
  return defineDriverCapabilities(driver.name, {
    cacheControl: true,
    createOnly: conditional,
    ifMatch: conditional,
    metadata: true,
    multipart,
    nativeRange,
    signContentLength: sign,
    signCreateOnly: sign,
    signGet: sign,
    signMaxSize: sign,
    signPut: sign,
  }, {
    createOnly: missingMethod("putIf"),
    ifMatch: missingMethod("putIf"),
    multipart: missingMethod("createMultipartUpload"),
    nativeRange: missingMethod("getStream"),
    signContentLength: missingMethod("sign"),
    signCreateOnly: missingMethod("sign"),
    signGet: missingMethod("sign"),
    signMaxSize: missingMethod("sign"),
    signPut: missingMethod("sign"),
  })
}

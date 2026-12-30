import { readEnv, trimmed } from "@vite-hub/internal/env"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { cloudflareCapabilities } from "../capabilities.ts"
import { isMaskedBlobRuntimeValue, readBlobSecretEnv } from "../config.ts"
import { downloadDisposition } from "../internal/active-content.ts"
import { cloudflareUnsignedCapabilities } from "../internal/capability-variants.ts"
import { blobRuntimeEnv, getActiveCloudflareEnv } from "../runtime/state.ts"

import type { BlobDriverSignOptions, CloudflareR2Jurisdiction, ResolvedCloudflareR2BlobStoreConfig } from "../types.ts"

export function runtimeValue(value: string | undefined, ...envNames: string[]): string | undefined {
  const current = trimmed(value)
  const env = getActiveCloudflareEnv() as Record<string, string | undefined> | undefined
    || (typeof process === "undefined" ? {} : process.env)
  return isMaskedBlobRuntimeValue(current) ? readEnv(env, ...envNames) : current
}

const R2_CREDENTIAL_ENV = {
  accessKeyId: ["R2_ACCESS_KEY_ID", "CLOUDFLARE_R2_ACCESS_KEY_ID"],
  secretAccessKey: ["R2_SECRET_ACCESS_KEY", "CLOUDFLARE_R2_SECRET_ACCESS_KEY"],
} as const

export function r2AccountId(options: ResolvedCloudflareR2BlobStoreConfig): string | undefined {
  return runtimeValue(options.accountId, "R2_ACCOUNT_ID", "CLOUDFLARE_R2_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID")
}

export function r2BucketName(options: ResolvedCloudflareR2BlobStoreConfig): string | undefined {
  return runtimeValue(options.bucketName, "BLOB_BUCKET_NAME", "CLOUDFLARE_R2_BUCKET_NAME", "R2_BUCKET_NAME")
}

export function cloudflareBindingCapabilities(options: ResolvedCloudflareR2BlobStoreConfig) {
  const configured = (option: keyof typeof R2_CREDENTIAL_ENV) => options.secretEnv?.[option] || runtimeValue(options[option], ...R2_CREDENTIAL_ENV[option])
  const named = options.secretEnv?.accessKeyId && options.secretEnv.secretAccessKey
  const signs = named || (r2AccountId(options)
    && configured("accessKeyId") && configured("secretAccessKey")
    && r2BucketName(options))
  return signs ? cloudflareCapabilities : cloudflareUnsignedCapabilities
}

/**
 * An R2 HTTP credential. The binding does not use it, so the driver reads it only for HTTP access and signed URLs.
 * When the config read it from an env variable, only that variable is read, and a missing variable fails with `BLOB_RUNTIME_ENV_MISSING`.
 */
export function r2Credential(options: ResolvedCloudflareR2BlobStoreConfig, option: keyof typeof R2_CREDENTIAL_ENV): string | undefined {
  const name = options.secretEnv?.[option]
  return name ? readBlobSecretEnv(blobRuntimeEnv(), name, option, options.driver) : runtimeValue(options[option], ...R2_CREDENTIAL_ENV[option])
}

/** Jurisdictional R2 buckets answer only on their own S3 API host. */
export function r2S3Endpoint(accountId: string, jurisdiction: CloudflareR2Jurisdiction | undefined): string {
  return jurisdiction
    ? `https://${accountId}.${jurisdiction}.r2.cloudflarestorage.com`
    : `https://${accountId}.r2.cloudflarestorage.com`
}

export function r2SignContext(options: ResolvedCloudflareR2BlobStoreConfig, pathname: string, signOptions: BlobDriverSignOptions) {
  const accountId = r2AccountId(options)
  const accessKeyId = r2Credential(options, "accessKeyId")
  const secretAccessKey = r2Credential(options, "secretAccessKey")
  const bucket = r2BucketName(options)
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    throw unsupportedOperation("BLOB", cloudflareCapabilities, signOptions.method === "GET" ? "signGet" : "signPut")
  }
  const headers: Record<string, string> = {}
  if (signOptions.method === "PUT") {
    if (signOptions.contentType) headers["Content-Type"] = signOptions.contentType
    if (signOptions.createOnly) headers["If-None-Match"] = "*"
  }
  const disposition = signOptions.method === "GET" ? downloadDisposition(pathname, signOptions.download) : undefined
  return { accessKeyId, bucket, disposition, endpoint: r2S3Endpoint(accountId, options.jurisdiction), headers, secretAccessKey }
}

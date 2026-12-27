import { getFilesSdkPeerInstall } from "../internal/files-sdk-peers.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"
import { createDriver as createNativeDriver, getOptionalBucket } from "./cloudflare-native.ts"
import { r2AccountId, r2BucketName, r2Credential, r2S3Endpoint, r2SignContext } from "./cloudflare-runtime.ts"
import { createFilesSdkDriver } from "./files-sdk.ts"
import { signS3Request } from "./s3-sign.ts"

import type { Adapter } from "files-sdk"
import type { BlobDriverAdapter, BlobSignedRequest, BlobDriverSignOptions, ResolvedCloudflareR2BlobStoreConfig } from "../types.ts"
import { cloudflareHttpCapabilities } from "../internal/capability-variants.ts"
import { blobErrorDiagnostics } from "../error-diagnostics.ts"

const s3PeerInstall = getFilesSdkPeerInstall("cloudflare")

type R2AdapterFactory = (resolved: ResolvedCloudflareR2BlobStoreConfig) => Adapter | Promise<Adapter>

function resolveHttpOptions(options: ResolvedCloudflareR2BlobStoreConfig): ResolvedCloudflareR2BlobStoreConfig {
  const bucketName = r2BucketName(options)
  if (!bucketName) {
    throw blobErrorDiagnostics.BLOB_R2_BUCKET_NAME_MISSING({ message: "Missing runtime environment variable `BLOB_BUCKET_NAME`, `CLOUDFLARE_R2_BUCKET_NAME`, or `R2_BUCKET_NAME` for Cloudflare R2 Blob." })
  }
  return {
    ...options,
    accountId: r2AccountId(options),
    accessKeyId: r2Credential(options, "accessKeyId"),
    bucketName,
    secretAccessKey: r2Credential(options, "secretAccessKey"),
  }
}

function createHttpDriver(options: ResolvedCloudflareR2BlobStoreConfig, createAdapter?: R2AdapterFactory) {
  return createFilesSdkDriver(options, createAdapter ?? (async resolved => (await importOptionalPeer(() => import("files-sdk/r2"), "files-sdk/r2", resolved.driver, s3PeerInstall)).r2({
    accountId: resolved.accountId,
    accessKeyId: resolved.accessKeyId,
    bucket: resolved.bucketName,
    defaultUrlExpiresIn: resolved.defaultUrlExpiresIn,
    ...(resolved.jurisdiction && resolved.accountId ? { endpoint: r2S3Endpoint(resolved.accountId, resolved.jurisdiction) } : {}),
    publicBaseUrl: resolved.publicBaseUrl,
    secretAccessKey: resolved.secretAccessKey,
  })))
}

async function signRequest(options: ResolvedCloudflareR2BlobStoreConfig, pathname: string, signOptions: BlobDriverSignOptions): Promise<BlobSignedRequest> {
  const { accessKeyId, bucket, endpoint, secretAccessKey } = r2SignContext(options, pathname, signOptions)
  return await signS3Request({
    bucket,
    client: { credentials: { accessKeyId, secretAccessKey }, endpoint, region: "auto" },
    driver: options.driver,
  }, pathname, signOptions)
}

export function createDriver(options: ResolvedCloudflareR2BlobStoreConfig, createHttpAdapter?: R2AdapterFactory): BlobDriverAdapter<ResolvedCloudflareR2BlobStoreConfig> {
  const nativeDriver = createNativeDriver(options)
  let httpDriver: BlobDriverAdapter<ResolvedCloudflareR2BlobStoreConfig> | undefined
  const activeDriver = () => {
    if (getOptionalBucket(options)) return nativeDriver
    const resolved = resolveHttpOptions(options)
    if (!httpDriver
      || httpDriver.options.accountId !== resolved.accountId
      || httpDriver.options.bucketName !== resolved.bucketName
      || httpDriver.options.accessKeyId !== resolved.accessKeyId
      || httpDriver.options.secretAccessKey !== resolved.secretAccessKey) {
      httpDriver = createHttpDriver(resolved, createHttpAdapter)
    }
    return httpDriver
  }

  return {
    name: "cloudflare",
    get capabilities() {
      return getOptionalBucket(options) ? nativeDriver.capabilities : cloudflareHttpCapabilities
    },
    options,
    copy: (from, to) => activeDriver().copy!(from, to),
    createMultipartUpload: (pathname, multipartOptions) => activeDriver().createMultipartUpload!(pathname, multipartOptions),
    delete: pathnames => activeDriver().delete(pathnames),
    get: pathname => activeDriver().get(pathname),
    getArrayBuffer: pathname => activeDriver().getArrayBuffer(pathname),
    getBounded: (pathname, maxBytes) => activeDriver().getBounded!(pathname, maxBytes),
    getStream: (pathname, streamOptions) => activeDriver().getStream!(pathname, streamOptions),
    head: pathname => activeDriver().head(pathname),
    list: options => activeDriver().list(options),
    put: (pathname, body, options) => activeDriver().put(pathname, body, options),
    putIf: (pathname, body, options, condition) => activeDriver().putIf!(pathname, body, options, condition),
    resumeMultipartUpload: (pathname, uploadId) => activeDriver().resumeMultipartUpload!(pathname, uploadId),
    sign: (pathname, signOptions) => signRequest(options, pathname, signOptions),
    url: async pathname => getOptionalBucket(options) ? undefined : await activeDriver().url?.(pathname),
  }
}

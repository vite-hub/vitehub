import { byteRangeBounds } from "../internal/byte-range.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"
import { createDriver as createNativeDriver, getOptionalBucket } from "./cloudflare-native.ts"
import { r2AccountId, r2BucketName, r2Credential, r2S3Endpoint, r2SignContext } from "./cloudflare-runtime.ts"
import { createFilesSdkDriver } from "./files-sdk.ts"

import type { BlobDriverAdapter, BlobSignedRequest, BlobDriverSignOptions, ResolvedCloudflareR2BlobStoreConfig } from "../types.ts"
import { cloudflareHttpCapabilities } from "../internal/capability-variants.ts"
import { blobErrorDiagnostics } from "../error-diagnostics.ts"

const s3PeerInstall = "@aws-sdk/client-s3 @aws-sdk/lib-storage @aws-sdk/s3-presigned-post @aws-sdk/s3-request-presigner"

function createHttpDriver(options: ResolvedCloudflareR2BlobStoreConfig): BlobDriverAdapter<ResolvedCloudflareR2BlobStoreConfig> {
  const bucketName = r2BucketName(options)
  if (!bucketName) {
    throw blobErrorDiagnostics.BLOB_R2_BUCKET_NAME_MISSING({ message: "Missing runtime environment variable `BLOB_BUCKET_NAME`, `CLOUDFLARE_R2_BUCKET_NAME`, or `R2_BUCKET_NAME` for Cloudflare R2 Blob." })
  }
  return createFilesSdkDriver({
    ...options,
    accountId: r2AccountId(options),
    accessKeyId: r2Credential(options, "accessKeyId"),
    bucketName,
    secretAccessKey: r2Credential(options, "secretAccessKey"),
  }, async resolved => (await importOptionalPeer(() => import("files-sdk/r2"), "files-sdk/r2", resolved.driver, s3PeerInstall)).r2({
    accountId: resolved.accountId,
    accessKeyId: resolved.accessKeyId,
    bucket: resolved.bucketName,
    defaultUrlExpiresIn: resolved.defaultUrlExpiresIn,
    ...(resolved.jurisdiction && resolved.accountId ? { endpoint: r2S3Endpoint(resolved.accountId, resolved.jurisdiction) } : {}),
    publicBaseUrl: resolved.publicBaseUrl,
    secretAccessKey: resolved.secretAccessKey,
  }))
}

async function signRequest(options: ResolvedCloudflareR2BlobStoreConfig, pathname: string, signOptions: BlobDriverSignOptions): Promise<BlobSignedRequest> {
  const { accessKeyId, bucket, disposition, endpoint, headers, secretAccessKey } = r2SignContext(options, pathname, signOptions)
  const [{ GetObjectCommand, PutObjectCommand, S3Client }, { getSignedUrl }] = await Promise.all([
    importOptionalPeer(() => import("@aws-sdk/client-s3"), "@aws-sdk/client-s3", options.driver, s3PeerInstall),
    importOptionalPeer(() => import("@aws-sdk/s3-request-presigner"), "@aws-sdk/s3-request-presigner", options.driver, s3PeerInstall),
  ])
  const client = new S3Client({
    credentials: { accessKeyId, secretAccessKey },
    endpoint,
    region: "auto",
    requestChecksumCalculation: "WHEN_REQUIRED",
  })
  const command = signOptions.method === "GET"
    ? new GetObjectCommand({ Bucket: bucket, Key: pathname, ResponseContentDisposition: disposition })
    : new PutObjectCommand({
        Bucket: bucket,
        ContentLength: signOptions.contentLength,
        ContentType: signOptions.contentType,
        IfNoneMatch: signOptions.createOnly ? "*" : undefined,
        Key: pathname,
      })
  const signableHeaders = new Set<string>()
  if (signOptions.method === "PUT") {
    if (signOptions.contentType) signableHeaders.add("content-type")
    if (signOptions.contentLength !== undefined) signableHeaders.add("content-length")
  }
  return {
    headers,
    method: signOptions.method,
    url: await getSignedUrl(client, command, {
      expiresIn: signOptions.expiresIn,
      signableHeaders: signableHeaders.size ? signableHeaders : undefined,
    }),
  }
}

export function createDriver(options: ResolvedCloudflareR2BlobStoreConfig): BlobDriverAdapter<ResolvedCloudflareR2BlobStoreConfig> {
  const nativeDriver = createNativeDriver(options)
  const activeDriver = () => getOptionalBucket(options) ? nativeDriver : createHttpDriver(options)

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
    async getStream(pathname, streamOptions = {}) {
      if (getOptionalBucket(options)) return nativeDriver.getStream!(pathname, streamOptions)
      const driver = activeDriver()
      const object = await driver.head(pathname)
      if (!object) return null
      if (streamOptions.etag && object.etag !== streamOptions.etag) return false
      const body = await driver.get(pathname)
      if (!body) return null
      const after = await driver.head(pathname)
      if (!after) return null
      if (after.etag !== object.etag || after.contentType !== object.contentType) return false
      const { range } = streamOptions
      const bounds = range ? byteRangeBounds(range, body.size) : { start: 0, end: body.size - 1 }
      return { body: (bounds ? body.slice(bounds.start, bounds.end + 1) : new Blob([])).stream(), object: { ...object, size: body.size } }
    },
    head: pathname => activeDriver().head(pathname),
    list: options => activeDriver().list(options),
    put: (pathname, body, options) => activeDriver().put(pathname, body, options),
    putIf: (pathname, body, options, condition) => activeDriver().putIf!(pathname, body, options, condition),
    resumeMultipartUpload: (pathname, uploadId) => activeDriver().resumeMultipartUpload!(pathname, uploadId),
    sign: (pathname, signOptions) => signRequest(options, pathname, signOptions),
    url: async pathname => getOptionalBucket(options) ? undefined : await activeDriver().url?.(pathname),
  }
}

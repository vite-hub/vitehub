import { isPlainObject } from "@vite-hub/internal/object"

import { downloadDisposition } from "../internal/active-content.ts"
import { getFilesSdkPeerInstall } from "../internal/files-sdk-peers.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"

import type { S3Client as AwsS3Client, S3ClientConfig } from "@aws-sdk/client-s3"
import type { BlobDriver, BlobDriverSignOptions, BlobSignedRequest } from "../types.ts"

interface S3SignTarget {
  bucket: string
  client: S3ClientConfig
  driver: BlobDriver
}

const maxCachedS3Clients = 64
const s3ClientCaches = new WeakMap<object, Map<string, AwsS3Client>>()
const cacheableS3ConfigKeys = new Set(["credentials", "endpoint", "forcePathStyle", "region"])

function s3ClientCacheKey(config: S3ClientConfig): string | undefined {
  for (const key of Object.keys(config)) {
    if (!cacheableS3ConfigKeys.has(key)) return undefined
  }
  const { credentials, endpoint, forcePathStyle, region } = config
  if (region !== undefined && typeof region !== "string") return undefined
  if (endpoint !== undefined && typeof endpoint !== "string") return undefined
  if (forcePathStyle !== undefined && typeof forcePathStyle !== "boolean") return undefined
  let accessKeyId = ""
  let secretAccessKey = ""
  let sessionToken = ""
  if (credentials !== undefined) {
    if (!isPlainObject(credentials)) return undefined
    for (const key of Object.keys(credentials)) {
      if (key !== "accessKeyId" && key !== "secretAccessKey" && key !== "sessionToken") return undefined
    }
    if (typeof credentials.accessKeyId !== "string" || typeof credentials.secretAccessKey !== "string") return undefined
    if (credentials.sessionToken !== undefined && typeof credentials.sessionToken !== "string") return undefined
    accessKeyId = credentials.accessKeyId
    secretAccessKey = credentials.secretAccessKey
    sessionToken = credentials.sessionToken ?? ""
  }
  return JSON.stringify([region ?? "", endpoint ?? "", forcePathStyle ?? false, accessKeyId, secretAccessKey, sessionToken])
}

function getS3Client(Ctor: typeof AwsS3Client, config: S3ClientConfig): AwsS3Client {
  const key = s3ClientCacheKey(config)
  if (!key) return new Ctor({ ...config, requestChecksumCalculation: "WHEN_REQUIRED" })
  let cache = s3ClientCaches.get(Ctor)
  if (!cache) {
    cache = new Map()
    s3ClientCaches.set(Ctor, cache)
  }
  const existing = cache.get(key)
  if (existing) {
    cache.delete(key)
    cache.set(key, existing)
    return existing
  }
  const created = new Ctor({ ...config, requestChecksumCalculation: "WHEN_REQUIRED" })
  if (cache.size >= maxCachedS3Clients) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, created)
  return created
}

/** Signs a request that binds `contentType`, `contentLength` and `createOnly`, for the S3 services that check them. */
export async function signS3Request(target: S3SignTarget, pathname: string, signOptions: BlobDriverSignOptions): Promise<BlobSignedRequest> {
  const install = getFilesSdkPeerInstall(target.driver)
  const [{ GetObjectCommand, PutObjectCommand, S3Client }, { getSignedUrl }] = await Promise.all([
    importOptionalPeer(() => import("@aws-sdk/client-s3"), "@aws-sdk/client-s3", target.driver, install),
    importOptionalPeer(() => import("@aws-sdk/s3-request-presigner"), "@aws-sdk/s3-request-presigner", target.driver, install),
  ])
  const client = getS3Client(S3Client, target.client)
  const headers: Record<string, string> = {}
  const disposition = signOptions.method === "GET" ? downloadDisposition(pathname, signOptions.download) : undefined
  const command = signOptions.method === "GET"
    ? new GetObjectCommand({ Bucket: target.bucket, Key: pathname, ResponseContentDisposition: disposition })
    : new PutObjectCommand({
        Bucket: target.bucket,
        ContentLength: signOptions.contentLength,
        ContentType: signOptions.contentType,
        IfNoneMatch: signOptions.createOnly ? "*" : undefined,
        Key: pathname,
      })
  const signableHeaders = new Set<string>()
  if (signOptions.method === "PUT") {
    if (signOptions.contentType) {
      headers["Content-Type"] = signOptions.contentType
      signableHeaders.add("content-type")
    }
    if (signOptions.createOnly) headers["If-None-Match"] = "*"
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

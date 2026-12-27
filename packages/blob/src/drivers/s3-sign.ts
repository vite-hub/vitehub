import { downloadDisposition } from "../internal/active-content.ts"
import { getFilesSdkPeerInstall } from "../internal/files-sdk-peers.ts"
import { importOptionalPeer } from "../internal/optional-peer.ts"

import type { S3ClientConfig } from "@aws-sdk/client-s3"
import type { BlobDriver, BlobDriverSignOptions, BlobSignedRequest } from "../types.ts"

interface S3SignTarget {
  bucket: string
  client: S3ClientConfig
  driver: BlobDriver
}

/** Signs a request that binds `contentType`, `contentLength` and `createOnly`, for the S3 services that check them. */
export async function signS3Request(target: S3SignTarget, pathname: string, signOptions: BlobDriverSignOptions): Promise<BlobSignedRequest> {
  const install = getFilesSdkPeerInstall(target.driver)
  const [{ GetObjectCommand, PutObjectCommand, S3Client }, { getSignedUrl }] = await Promise.all([
    importOptionalPeer(() => import("@aws-sdk/client-s3"), "@aws-sdk/client-s3", target.driver, install),
    importOptionalPeer(() => import("@aws-sdk/s3-request-presigner"), "@aws-sdk/s3-request-presigner", target.driver, install),
  ])
  const client = new S3Client({ ...target.client, requestChecksumCalculation: "WHEN_REQUIRED" })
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

import { BucketAlreadyOwnedByYou, CreateBucketCommand, S3Client } from "@aws-sdk/client-s3"
import { beforeAll, describe, it } from "vitest"

import { minioCapabilities } from "../../src/capabilities.ts"
import { createDriver } from "../../src/drivers/minio.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { defineBlobConformance, defineBlobRoundTrips } from "./spec.ts"

const endpoint = process.env.BLOB_CONFORMANCE_MINIO_ENDPOINT

if (endpoint) {
  const accessKeyId = process.env.BLOB_CONFORMANCE_MINIO_ACCESS_KEY_ID ?? "minioadmin"
  const bucket = process.env.BLOB_CONFORMANCE_MINIO_BUCKET ?? "vitehub-conformance"
  const secretAccessKey = process.env.BLOB_CONFORMANCE_MINIO_SECRET_ACCESS_KEY ?? "minioadmin"
  const storage = createBlobStorage(createDriver({ accessKeyId, bucket, driver: "minio", endpoint, forcePathStyle: true, region: "us-east-1", secretAccessKey }), "default", { images: false })
  beforeAll(async () => {
    const client = new S3Client({ credentials: { accessKeyId, secretAccessKey }, endpoint, forcePathStyle: true, region: "us-east-1" })
    await client.send(new CreateBucketCommand({ Bucket: bucket })).catch((error: unknown) => {
      if (!(error instanceof BucketAlreadyOwnedByYou)) throw error
    })
    client.destroy()
  })
  defineBlobConformance(minioCapabilities, () => storage)
  defineBlobRoundTrips(minioCapabilities, () => storage)
}
else {
  describe.skip("blob capabilities on MinIO", () => {
    it("runs when BLOB_CONFORMANCE_MINIO_ENDPOINT points to a MinIO server")
  })
}

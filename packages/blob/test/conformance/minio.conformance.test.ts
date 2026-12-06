import { describe, it } from "vitest"

import { minioCapabilities } from "../../src/capabilities.ts"
import { createDriver } from "../../src/drivers/minio.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { defineBlobConformance } from "./spec.ts"

const endpoint = process.env.BLOB_CONFORMANCE_MINIO_ENDPOINT

if (endpoint) {
  const storage = createBlobStorage(createDriver({
    accessKeyId: process.env.BLOB_CONFORMANCE_MINIO_ACCESS_KEY_ID ?? "minioadmin",
    bucket: process.env.BLOB_CONFORMANCE_MINIO_BUCKET ?? "vitehub-conformance",
    driver: "minio",
    endpoint,
    forcePathStyle: true,
    region: "us-east-1",
    secretAccessKey: process.env.BLOB_CONFORMANCE_MINIO_SECRET_ACCESS_KEY ?? "minioadmin",
  }), "default", { images: false })
  defineBlobConformance(minioCapabilities, () => storage)
}
else {
  describe.skip("blob capabilities on MinIO", () => {
    it("runs when BLOB_CONFORMANCE_MINIO_ENDPOINT points to a MinIO server")
  })
}

import { BucketAlreadyOwnedByYou, CreateBucketCommand, S3Client } from "@aws-sdk/client-s3"
import { beforeAll, describe, expect, it } from "vitest"

import { minioCapabilities } from "../../src/capabilities.ts"
import { normalizeBlobOptions } from "../../src/config.ts"
import { createDriver } from "../../src/drivers/minio.ts"
import { createDriver as createS3Driver } from "../../src/drivers/s3.ts"
import { blob } from "../../src/index.ts"
import { s3CompatibleCapabilities } from "../../src/internal/capability-variants.ts"
import { setBlobRuntimeConfig } from "../../src/runtime/state.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { ok, stubEnv } from "../support/storage.ts"
import { defineBlobConformance, defineBlobRoundTrips } from "./spec.ts"

const endpoint = process.env.BLOB_CONFORMANCE_MINIO_ENDPOINT

if (endpoint) {
  const accessKeyId = process.env.BLOB_CONFORMANCE_MINIO_ACCESS_KEY_ID ?? "minioadmin"
  const bucket = process.env.BLOB_CONFORMANCE_MINIO_BUCKET ?? "vitehub-conformance"
  const secretAccessKey = process.env.BLOB_CONFORMANCE_MINIO_SECRET_ACCESS_KEY ?? "minioadmin"
  const options = { bucket, endpoint, forcePathStyle: true, region: "us-east-1" }
  const credentials = { accessKeyId, secretAccessKey }
  const prefix = `conformance/${crypto.randomUUID()}/`
  const minio = createDriver({ ...options, ...credentials, driver: "minio" })
  const s3 = createS3Driver({ ...options, credentials, driver: "s3" })
  beforeAll(async () => {
    const client = new S3Client({ credentials, endpoint, forcePathStyle: true, region: options.region })
    await client.send(new CreateBucketCommand({ Bucket: bucket })).catch((error: unknown) => {
      if (!(error instanceof BucketAlreadyOwnedByYou)) throw error
    }).finally(() => client.destroy())
    return async () => {
      const storage = createBlobStorage(minio, "default", { images: false })
      ok(await storage.delete({ prefix }))
    }
  })
  for (const [driver, capabilities] of [[minio, minioCapabilities], [s3, s3CompatibleCapabilities]] as const) {
    describe(driver.name, () => {
      const storage = createBlobStorage(driver, "default", { images: false })
      const path = (name: string) => `${prefix}${driver.name}/${name}`
      defineBlobConformance(capabilities, () => storage, { path })
      defineBlobRoundTrips(capabilities, () => storage, { path })
    })
  }
  it("serves the same object when switching between MinIO and S3", async ({ onTestFinished }) => {
    onTestFinished(() => setBlobRuntimeConfig(undefined))
    stubEnv({
      AWS_ACCESS_KEY_ID: accessKeyId,
      AWS_PROFILE: undefined,
      AWS_SECRET_ACCESS_KEY: secretAccessKey,
      AWS_SESSION_TOKEN: undefined,
      MINIO_ACCESS_KEY_ID: accessKeyId,
      MINIO_SECRET_ACCESS_KEY: secretAccessKey,
    })
    const minioConfig = normalizeBlobOptions({ ...options, driver: "minio" })
    const s3Config = normalizeBlobOptions({ ...options, driver: "s3" })
    const key = `${prefix}shared/report.bin`
    const bytes = Uint8Array.from({ length: 1000 }, (_, index) => index % 251)
    setBlobRuntimeConfig(minioConfig)
    expect(blob.capabilities).toBe(minioCapabilities)
    ok(await blob.put(key, bytes, { contentType: "application/x-report", metadata: { owner: "test" } }))

    setBlobRuntimeConfig(s3Config)
    expect(blob.capabilities).toBe(s3CompatibleCapabilities)
    expect(ok(await blob.head(key))).toMatchObject({ contentType: "application/x-report", metadata: { owner: "test" }, size: bytes.length })
    const [error] = await blob.put(key, "replacement", { overwrite: false })
    expect(error?.code).toBe("BLOB_OPERATION_UNSUPPORTED")
    const serve = (range: string) => blob.serve(new Request("https://example.test/report", { headers: { range } }), key)
    const partial = await serve("bytes=100-199")
    expect(partial.status).toBe(206)
    expect(partial.headers.get("content-range")).toBe("bytes 100-199/1000")
    expect(new Uint8Array(await partial.arrayBuffer())).toEqual(bytes.slice(100, 200))
    const invalid = await serve("bytes=5000-")
    expect(invalid.status).toBe(416)
    expect(invalid.headers.get("content-range")).toBe("bytes */1000")
    const copy = `${prefix}shared/saved.bin`
    ok(await blob.copy(key, copy))
    const page = { prefix: `${prefix}shared/`, limit: 1 }
    const first = ok(await blob.list(page))
    expect(first.items.map(item => item.pathname)).toEqual([key])
    expect(first.cursor).toBeTruthy()
    const second = ok(await blob.list({ ...page, cursor: first.cursor }))
    expect(second.items.map(item => item.pathname)).toEqual([copy])
    expect(second.cursor).toBeNull()
    ok(await blob.delete(key))

    setBlobRuntimeConfig(minioConfig)
    expect(ok(await blob.head(key))).toBeNull()
    const saved = await blob.serve(new Request("https://example.test/saved"), copy)
    expect(saved.status).toBe(200)
    expect(new Uint8Array(await saved.arrayBuffer())).toEqual(bytes)
  })
}
else {
  describe.skip("blob capabilities on MinIO", () => {
    it("runs when BLOB_CONFORMANCE_MINIO_ENDPOINT points to a MinIO server")
  })
}

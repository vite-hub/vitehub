import { BlobServiceClient } from "@azure/storage-blob"
import { beforeAll, describe, it } from "vitest"

import { azureCapabilities, gcsCapabilities, s3Capabilities } from "../../src/capabilities.ts"
import { createDriver as createAzureDriver } from "../../src/drivers/azure.ts"
import { createDriver as createGcsDriver } from "../../src/drivers/gcs.ts"
import { createDriver as createS3Driver } from "../../src/drivers/s3.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { ok } from "../support/storage.ts"
import { defineBlobConformance, defineBlobRoundTrips } from "./spec.ts"

import type { BlobCapabilities } from "../../src/capabilities.ts"
import type { BlobDriverAdapter } from "../../src/types.ts"

const { BLOB_CONFORMANCE_AZURE_CONNECTION_STRING: connectionString, BLOB_CONFORMANCE_AZURE_CONTAINER: container = "vitehub-conformance", BLOB_CONFORMANCE_GCS_BUCKET: gcsBucket, BLOB_CONFORMANCE_S3_BUCKET: s3Bucket } = process.env

function defineCloudStore(name: string, capabilities: BlobCapabilities, driver: BlobDriverAdapter<unknown> | undefined, options: { createBucket?: () => Promise<unknown>, signedLinksReachable?: boolean, signsContentType?: boolean } = {}): void {
  if (!driver) {
    describe.skip(name, () => {
      it("runs when the BLOB_CONFORMANCE_* variables of the provider point to a test bucket")
    })
    return
  }
  describe(name, () => {
    const storage = createBlobStorage(driver, "default", { images: false })
    const clean = async () => { ok(await storage.delete({ prefix: "conformance/" })) }
    beforeAll(async () => {
      await options.createBucket?.()
      await clean()
      return clean
    })
    defineBlobConformance(capabilities, () => storage)
    defineBlobRoundTrips(capabilities, () => storage, options)
  })
}

defineCloudStore("AWS S3", s3Capabilities, s3Bucket ? createS3Driver({ bucket: s3Bucket, driver: "s3" }) : undefined)
defineCloudStore("Google Cloud Storage", gcsCapabilities, gcsBucket ? createGcsDriver({ bucket: gcsBucket, driver: "gcs" }) : undefined)
defineCloudStore("Azure Blob Storage", azureCapabilities, connectionString ? createAzureDriver({ connectionString, container, driver: "azure" }) : undefined, {
  createBucket: () => BlobServiceClient.fromConnectionString(connectionString!).getContainerClient(container).createIfNotExists(),
  signedLinksReachable: !connectionString?.includes("http://"),
  signsContentType: false,
})

import { resolve } from "pathe"
import { describe, expect, it } from "vitest"

import { normalizeBlobOptions } from "../src/config.ts"
import { resolveBlobViteConfig } from "../src/vite-config.ts"

import type { BlobStoreConfig } from "../src/types.ts"

const env = { AZURE_ONE: "connection-one", AZURE_TWO: "connection-two", MEDIA_TOKEN: "media-token", UPLOADS_TOKEN: "uploads-token" }

function stores(left: BlobStoreConfig, right: BlobStoreConfig, dev = false, overrides: Record<string, string> = {}) {
  return () => normalizeBlobOptions({ stores: { default: left, media: right } }, { dev, env: { ...env, ...overrides } })
}

function shared(location: string) {
  return expect.objectContaining({
    code: "BLOB_STORES_SHARE_LOCATION",
    why: `The Blob stores "default" and "media" use the same storage: ${location}. Each store reads, lists, and serves the objects of the other.`,
  })
}

describe("Blob stores on one storage location", () => {
  it("rejects the config of the issue in the build and in vite dev", () => {
    const blob = {
      serve: { access: "public" as const, store: "media" },
      stores: { default: { base: ".data/files", driver: "fs" as const }, media: { base: ".data/files", driver: "fs" as const } },
    }
    const location = `the folder ${resolve(".data/files")}`
    expect(() => resolveBlobViteConfig(blob, { env: {} })).toThrow(shared(location))
    expect(() => resolveBlobViteConfig(blob, { dev: true, env: {} })).toThrow(shared(location))
  })

  it.each([
    ["./a", "a/"],
    ["a", resolve("a")],
    ["a/../a", "./a/."],
  ])("matches the fs bases %s and %s after path resolution", (left, right) => {
    expect(stores({ base: left, driver: "fs" }, { base: right, driver: "fs" })).toThrow(shared(`the folder ${resolve("a")}`))
  })

  it("rejects an fs base inside another fs base, and allows sibling folders", () => {
    expect(stores({ base: ".data/files", driver: "fs" }, { base: ".data/files/media", driver: "fs" })).toThrow(shared(`the folder ${resolve(".data/files/media")}`))
    expect(stores({ base: ".data/files/media", driver: "fs" }, { base: ".data/files", driver: "fs" })).toThrow(shared(`the folder ${resolve(".data/files/media")}`))
    expect(stores({ base: ".data/files", driver: "fs" }, { base: ".data/files-media", driver: "fs" })).not.toThrow()
    expect(stores({ driver: "fs" }, { driver: "fs" })).not.toThrow()
  })

  it("rejects two Cloudflare R2 stores with one binding or one bucket", () => {
    expect(stores({ bucketName: "private", driver: "cloudflare" }, { bucketName: "media", driver: "cloudflare" })).toThrow(shared("the R2 binding `BLOB`"))
    expect(stores({ binding: "FILES", driver: "cloudflare" }, { binding: "FILES", driver: "cloudflare" })).toThrow(shared("the R2 binding `FILES`"))
    expect(stores({ binding: "FILES", bucketName: "files", driver: "cloudflare" }, { binding: "MEDIA", bucketName: "files", driver: "cloudflare" })).toThrow(shared("the R2 bucket `files`"))
    expect(stores({ binding: "FILES", bucketName: "files", driver: "cloudflare" }, { binding: "MEDIA", bucketName: "media", driver: "cloudflare" })).not.toThrow()
    expect(stores({ binding: "FILES", bucketName: "files", driver: "cloudflare", jurisdiction: "eu" }, { binding: "MEDIA", bucketName: "files", driver: "cloudflare" })).not.toThrow()
    expect(stores({ binding: "FILES", driver: "cloudflare" }, { binding: "MEDIA", driver: "cloudflare" }, true)).not.toThrow()
  })

  it("rejects the local folder that an R2 store uses in vite dev", () => {
    expect(stores({ driver: "cloudflare" }, { base: ".vitehub/data/blob", driver: "fs" }, true)).toThrow(shared(`the folder ${resolve(".vitehub/data/blob")}`))
    expect(stores({ driver: "cloudflare" }, { base: ".vitehub/data/blob", driver: "fs" })).not.toThrow()
  })

  it("rejects S3-style stores with one bucket on one endpoint", () => {
    expect(stores({ bucket: "files", driver: "s3" }, { bucket: "files", driver: "s3", region: "eu-west-1" })).toThrow(shared("the S3 bucket `files`"))
    expect(stores({ bucket: "files", driver: "s3", endpoint: "https://S3.example.com/" }, { bucket: "files", driver: "s3", endpoint: "https://s3.example.com" }))
      .toThrow(shared("the bucket `files` at https://s3.example.com"))
    expect(stores({ bucket: "files", driver: "minio" }, { bucket: "files", driver: "s3", endpoint: "http://localhost:9000" })).toThrow(shared("the bucket `files` at http://localhost:9000"))
    expect(stores({ driver: "minio" }, { driver: "minio" })).toThrow(shared("the bucket `vitehub-blob` at http://localhost:9000"))
    expect(stores({ bucket: "files", driver: "s3" }, { bucket: "media", driver: "s3" })).not.toThrow()
    expect(stores({ bucket: "files", driver: "s3" }, { bucket: "files", driver: "s3", endpoint: "https://s3.example.com" })).not.toThrow()
  })

  it("rejects two Vercel Blob stores with one token", () => {
    expect(stores({ driver: "vercel" }, { driver: "vercel" })).toThrow(shared("the Vercel Blob store of the project"))
    expect(stores({ driver: "vercel", token: env.MEDIA_TOKEN }, { driver: "vercel", token: env.MEDIA_TOKEN })).toThrow(shared("the Vercel Blob store of `MEDIA_TOKEN`"))
    expect(stores({ driver: "vercel", token: env.UPLOADS_TOKEN }, { driver: "vercel", token: env.MEDIA_TOKEN })).not.toThrow()
    expect(stores({ driver: "vercel" }, { driver: "vercel", token: env.MEDIA_TOKEN })).not.toThrow()
  })

  it("rejects GCS, Azure, and Netlify Blobs stores with one bucket, container, or store", () => {
    expect(stores({ bucket: "files", driver: "gcs" }, { bucket: "files", driver: "gcs", projectId: "other" })).toThrow(shared("the GCS bucket `files`"))
    expect(stores({ bucket: "files", driver: "gcs" }, { bucket: "media", driver: "gcs" })).not.toThrow()

    expect(stores({ accountName: "acme", container: "files", driver: "azure" }, { accountName: "acme", container: "files", driver: "azure" }))
      .toThrow(shared("the Azure container `files` of the account `acme`"))
    expect(stores({ container: "files", driver: "azure" }, { container: "files", driver: "azure" })).toThrow(shared("the Azure container `files`"))
    expect(stores({ connectionString: env.AZURE_ONE, container: "files", driver: "azure" }, { connectionString: env.AZURE_ONE, container: "files", driver: "azure" }))
      .toThrow(shared("the Azure container `files` of the account in `AZURE_ONE`"))
    expect(stores({ accountName: "acme", container: "files", driver: "azure" }, { accountName: "other", container: "files", driver: "azure" })).not.toThrow()
    expect(stores({ connectionString: env.AZURE_ONE, container: "files", driver: "azure" }, { connectionString: env.AZURE_TWO, container: "files", driver: "azure" })).not.toThrow()

    expect(stores({ driver: "netlify-blobs", name: "files" }, { driver: "netlify-blobs", name: "files" })).toThrow(shared("the Netlify Blobs store `files`"))
    expect(stores({ driver: "netlify-blobs" } as BlobStoreConfig, { driver: "netlify-blobs" } as BlobStoreConfig)).toThrow(shared("the Netlify Blobs store `vitehub-blob`"))
    expect(stores({ driver: "netlify-blobs", name: "files" }, { driver: "netlify-blobs", name: "media" })).not.toThrow()
    expect(stores({ deployScoped: true, driver: "netlify-blobs", name: "files" }, { driver: "netlify-blobs", name: "files" })).not.toThrow()
  })

  it("allows stores of different providers", () => {
    expect(stores({ bucket: "files", driver: "s3" }, { bucket: "files", driver: "gcs" })).not.toThrow()
    expect(stores({ driver: "fs" }, { bucketName: "files", driver: "cloudflare" })).not.toThrow()
  })

  it("rejects a filesystem base nested under the root", () => {
    expect(stores({ base: "/", driver: "fs" }, { base: "/data/blob", driver: "fs" })).toThrow(shared(`the folder ${resolve("/data/blob")}`))
  })

  it("uses the account, not the binding, for remote R2", () => {
    const first = { accountId: "first-account", binding: "FILES", bucketName: "files", driver: "cloudflare", remote: true } as const
    expect(stores(first, { ...first, accountId: "other-account" }, true)).not.toThrow()
    expect(stores(first, { ...first, binding: "OTHER" }, true)).toThrow(shared("the R2 bucket `files`"))
    expect(stores(first, { ...first, bucketName: "other" }, true)).not.toThrow()
    expect(stores(first, { ...first, bucketName: "other" })).toThrow(shared("the R2 binding `FILES`"))
  })

  it("matches effective S3 URLs without folding the endpoint path", () => {
    const first = { bucket: "files", driver: "s3" } as const
    const endpoint = "https://storage.example/TeamA"
    expect(stores({ ...first, endpoint }, { ...first, endpoint: "https://storage.example/teama" })).not.toThrow()
    expect(stores(first, { ...first, endpoint }, false, { AWS_ENDPOINT_URL: "https://other.example", AWS_ENDPOINT_URL_S3: "https://STORAGE.example:443/TeamA" }))
      .toThrow(shared(`the bucket \`files\` at ${endpoint}`))
    expect(stores(first, { ...first, endpoint }, false, { AWS_ENDPOINT_URL: endpoint, AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "true" })).not.toThrow()
  })

  it("matches the Azure account default but honors explicit service URLs", () => {
    const first = { accountName: "devstoreaccount1", container: "files", driver: "azure" } as const
    expect(stores(first, { container: "files", driver: "azure" }, false, { AZURE_STORAGE_ACCOUNT_NAME: first.accountName }))
      .toThrow(shared("the Azure container `files` of the account `devstoreaccount1`"))
    expect(stores({ ...first, endpoint: "http://localhost:10000/devstoreaccount1" }, { ...first, endpoint: "http://localhost:10001/devstoreaccount1" })).not.toThrow()
  })

  it("matches a Netlify site from the deployment context", () => {
    const first = { driver: "netlify-blobs", name: "files" } as const
    const overrides = { NETLIFY_BLOBS_CONTEXT: btoa(JSON.stringify({ siteID: "current-site", token: "unused" })) }
    expect(stores(first, { ...first, siteID: "other-site" }, false, overrides)).not.toThrow()
    expect(stores(first, { ...first, siteID: "current-site" }, false, overrides)).toThrow(shared("the Netlify Blobs store `files` of the site `current-site`"))
  })

  it("compares Vercel store IDs across configured tokens and OIDC", () => {
    const first = { driver: "vercel" } as const
    const token = "vercel_blob_rw_example_first"
    const overrides = { BLOB_READ_WRITE_TOKEN: token, BLOB_STORE_ID: "store_other", BLOB_SECOND_TOKEN: "vercel_blob_rw_example_second" }
    expect(stores(first, { ...first, token }, false, overrides)).not.toThrow()
    expect(stores(first, { ...first, token }, false, { ...overrides, BLOB_STORE_ID: "store_example" })).toThrow(shared("the Vercel Blob store"))
    expect(stores({ ...first, token }, { ...first, token: overrides.BLOB_SECOND_TOKEN }, false, overrides)).toThrow(shared("the Vercel Blob store"))
  })
})

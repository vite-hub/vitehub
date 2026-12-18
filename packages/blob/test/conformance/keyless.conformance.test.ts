import { afterAll, beforeAll, describe, vi } from "vitest"

import { createDriver as createGcsDriver } from "../../src/drivers/gcs.ts"
import { createDriver as createS3Driver } from "../../src/drivers/s3.ts"
import { gcsBindingCapabilities, gcsWorkloadIdentityCapabilities, s3BindingCapabilities, s3RoleCapabilities } from "../../src/internal/capability-variants.ts"
import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "../../src/runtime/state.ts"
import { createBlobStorage } from "../../src/storage.ts"
import { fakeGcs, fakeIdentityProviders, fakeS3, routeFetch } from "../fixtures/keyless-providers.ts"
import { defineBlobConformance, defineBlobRoundTrips } from "./spec.ts"

const options = { images: false } as const

describe("S3 through a Cloudflare federated credential binding", () => {
  const s3 = fakeS3("media", "eu-west-1")
  const storage = createBlobStorage(createS3Driver({ binding: "MEDIA_AWS", bucket: "media", driver: "s3", region: "eu-west-1" }), "default", options)
  beforeAll(() => setActiveCloudflareEnv({ MEDIA_AWS: { fetch: s3.handle } }))
  afterAll(() => clearActiveCloudflareEnv())
  defineBlobConformance(s3BindingCapabilities, () => storage)
  defineBlobRoundTrips(s3BindingCapabilities, () => storage)
})

describe("S3 with a role that trusts the Vercel OIDC issuer", () => {
  const providers = fakeIdentityProviders()
  const s3 = fakeS3("media", "eu-west-1", { sessionToken: () => providers.latest.awsSessionToken })
  const storage = createBlobStorage(createS3Driver({ bucket: "media", driver: "s3", region: "eu-west-1", roleArn: "arn:aws:iam::123456789012:role/media" }), "default", options)
  beforeAll(() => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    vi.stubGlobal("fetch", routeFetch({ [s3.host]: s3.handle, "sts.eu-west-1.amazonaws.com": providers.aws }))
  })
  afterAll(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  defineBlobConformance(s3RoleCapabilities, () => storage)
  defineBlobRoundTrips(s3RoleCapabilities, () => storage)
})

describe("GCS through a Cloudflare federated credential binding", () => {
  const gcs = fakeGcs("media")
  const storage = createBlobStorage(createGcsDriver({ binding: "MEDIA_GCP", bucket: "media", driver: "gcs" }), "default", options)
  beforeAll(() => setActiveCloudflareEnv({ MEDIA_GCP: { fetch: gcs.handle } }))
  afterAll(() => clearActiveCloudflareEnv())
  defineBlobConformance(gcsBindingCapabilities, () => storage)
  defineBlobRoundTrips(gcsBindingCapabilities, () => storage)
})

describe("GCS with Workload Identity Federation from Vercel", () => {
  const providers = fakeIdentityProviders()
  const gcs = fakeGcs("media", { accessToken: () => providers.latest.googleAccessToken })
  const storage = createBlobStorage(createGcsDriver({
    bucket: "media",
    driver: "gcs",
    serviceAccount: "blob@app.iam.gserviceaccount.com",
    workloadIdentityProvider: "projects/1/locations/global/workloadIdentityPools/vercel/providers/vercel",
  }), "default", options)
  beforeAll(() => {
    vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
    vi.stubGlobal("fetch", routeFetch({ "iamcredentials.googleapis.com": providers.google, "storage.googleapis.com": gcs.handle, "sts.googleapis.com": providers.google }))
  })
  afterAll(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })
  defineBlobConformance(gcsWorkloadIdentityCapabilities, () => storage)
  defineBlobRoundTrips(gcsWorkloadIdentityCapabilities, () => storage)
})

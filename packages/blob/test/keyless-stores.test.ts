import { afterEach, describe, expect, it, vi } from "vitest"

import { normalizeBlobOptions } from "../src/config.ts"
import { createDriver as createGcsDriver } from "../src/drivers/gcs.ts"
import { createDriver as createS3Driver } from "../src/drivers/s3.ts"
import { findMissingStorePeers } from "../src/internal/files-sdk-peers.ts"
import { getBlobVercelRuntimePackages } from "../src/internal/nitro-runtime.ts"
import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "../src/runtime/state.ts"
import { createBlobStorage } from "../src/storage.ts"
import { fakeGcs, fakeIdentityProviders, fakeS3, LEAKED_BODY, routeFetch } from "./fixtures/keyless-providers.ts"

import type { BlobStorage, GcsBlobStoreConfig, S3BlobStoreConfig } from "../src/types.ts"

const roleArn = "arn:aws:iam::123456789012:role/media"
const workloadIdentityProvider = "projects/1/locations/global/workloadIdentityPools/vercel/providers/vercel"

function s3Store(options: Partial<S3BlobStoreConfig> = {}): BlobStorage {
  return createBlobStorage(createS3Driver({ bucket: "media", driver: "s3", region: "eu-west-1", ...options }), "default", { images: false })
}

function gcsStore(options: Partial<GcsBlobStoreConfig> = {}): BlobStorage {
  return createBlobStorage(createGcsDriver({ bucket: "media", driver: "gcs", ...options }), "default", { images: false })
}

function causes(error: unknown): { code?: unknown, message: string }[] {
  const chain: { code?: unknown, message: string }[] = []
  for (let current = error; current instanceof Error; current = current.cause) chain.push({ code: Reflect.get(current, "code"), message: current.message })
  return chain
}

function vercelProviders(options: { lifetimeSeconds?: number } = {}) {
  const providers = fakeIdentityProviders(options)
  const s3 = fakeS3("media", "eu-west-1", { sessionToken: () => providers.latest.awsSessionToken })
  const gcs = fakeGcs("media", { accessToken: () => providers.latest.googleAccessToken })
  vi.stubEnv("VERCEL_OIDC_TOKEN", "oidc-token")
  vi.stubGlobal("fetch", routeFetch({
    [s3.host]: s3.handle,
    "iamcredentials.googleapis.com": providers.google,
    "storage.googleapis.com": gcs.handle,
    "sts.eu-west-1.amazonaws.com": providers.aws,
    "sts.googleapis.com": providers.google,
  }))
  return { gcs, providers, s3 }
}

afterEach(() => {
  clearActiveCloudflareEnv()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe.each([
  ["S3 through a binding", () => {
    const s3 = fakeS3("media", "eu-west-1")
    setActiveCloudflareEnv({ MEDIA: { fetch: s3.handle } })
    return s3Store({ binding: "MEDIA" })
  }],
  ["S3 with a role", () => {
    vercelProviders()
    return s3Store({ roleArn })
  }],
  ["GCS through a binding", () => {
    const gcs = fakeGcs("media")
    setActiveCloudflareEnv({ MEDIA: { fetch: gcs.handle } })
    return gcsStore({ binding: "MEDIA" })
  }],
  ["GCS with Workload Identity", () => {
    vercelProviders()
    return gcsStore({ serviceAccount: "blob@app.iam.gserviceaccount.com", workloadIdentityProvider })
  }],
] as const)("%s", (_name, open) => {
  it("puts, reads, lists, copies, and deletes objects", async () => {
    const storage = open()
    const [putError, put] = await storage.put("docs/a b.txt", "hello", { cacheControl: "max-age=60", contentType: "text/plain", metadata: { owner: "ana" } })
    expect(putError).toBeUndefined()
    expect(put).toMatchObject({ pathname: "docs/a b.txt", size: 5 })
    expect(await (await storage.get("docs/a b.txt"))[1]?.text()).toBe("hello")
    expect((await storage.head("docs/a b.txt"))[1]).toMatchObject({ contentType: "text/plain", etag: put?.etag, metadata: { owner: "ana" }, size: 5 })
    expect((await storage.head("docs/missing.txt"))[1]).toBeNull()

    expect((await storage.put("docs/deep/b.txt", new Uint8Array([1, 2, 3])))[0]).toBeUndefined()
    expect((await storage.copy("docs/a b.txt", "copies/a.txt"))[1]).toMatchObject({ pathname: "copies/a.txt", size: 5 })
    const [, folded] = await storage.list({ folded: true, prefix: "docs/" })
    expect(folded?.items.map(item => item.pathname)).toEqual(["docs/a b.txt"])
    expect(folded?.folders).toEqual(["docs/deep/"])
    const [, first] = await storage.list({ limit: 2 })
    const [, second] = await storage.list({ cursor: first?.cursor, limit: 2 })
    expect([...first!.items, ...second!.items].map(item => item.pathname)).toEqual(["copies/a.txt", "docs/a b.txt", "docs/deep/b.txt"])

    expect((await storage.delete(["copies/a.txt", "docs/missing.txt"]))[0]).toBeUndefined()
    expect((await storage.head("copies/a.txt"))[1]).toBeNull()
  })

  it("writes only when the condition holds", async () => {
    const storage = open()
    const [, created] = await storage.put("note.txt", "one", { overwrite: false })
    expect(created?.etag).toBeTruthy()
    expect((await storage.put("note.txt", "two", { overwrite: false }))[0]?.code).toBe("BLOB_CONFLICT")
    expect((await storage.put("note.txt", "two", { ifMatch: "\"999\"" }))[0]?.code).toBe("BLOB_CONFLICT")
    expect((await storage.put("missing.txt", "two", { ifMatch: created!.etag! }))[0]?.code).toBe("BLOB_CONFLICT")
    const [replaceError, replaced] = await storage.put("note.txt", "two", { ifMatch: created!.etag! })
    expect(replaceError).toBeUndefined()
    expect(replaced?.etag).not.toBe(created?.etag)
    expect(await (await storage.get("note.txt"))[1]?.text()).toBe("two")
  })

  it("reads a byte range", async () => {
    const storage = open()
    await storage.put("range.txt", "abcdefghij")
    const [, stream] = await storage.stream("range.txt", { range: { length: 3, offset: 2 } })
    expect(await new Response(stream?.body).text()).toBe("cde")
  })
})

describe("stores that reach the provider through a Cloudflare binding", () => {
  it("uses the regional S3 host for dotted buckets on plain and conditional writes", async () => {
    const urls: string[] = []
    setActiveCloudflareEnv({ MEDIA: { fetch: async (request: Request) => {
      urls.push(request.url)
      return new Response(null, { headers: { etag: '"1"' } })
    } } })
    const storage = s3Store({ binding: "MEDIA", bucket: "media.example" })
    expect((await storage.put("a b.txt", "a"))[0]).toBeUndefined()
    expect((await storage.put("c.txt", "c", { overwrite: false }))[0]).toBeUndefined()
    expect(urls).toEqual(["https://s3.eu-west-1.amazonaws.com/media.example/a%20b.txt", "https://s3.eu-west-1.amazonaws.com/media.example/c.txt"])
  })

  it("finds the binding in the env of each request", async () => {
    const first = fakeS3("media", "eu-west-1")
    const second = fakeS3("media", "eu-west-1")
    const storage = s3Store({ binding: "MEDIA" })
    setActiveCloudflareEnv({ MEDIA: { fetch: first.handle } })
    await storage.put("a.txt", "a")
    setActiveCloudflareEnv({ MEDIA: { fetch: second.handle } })
    await storage.put("b.txt", "b")
    expect([...first.table.objects.keys()]).toEqual(["a.txt"])
    expect([...second.table.objects.keys()]).toEqual(["b.txt"])
    expect(first.requests[0]?.url).toBe("https://media.s3.eu-west-1.amazonaws.com/a.txt")
  })

  it.each([
    ["S3", () => s3Store({ binding: "MEDIA" })],
    ["GCS", () => gcsStore({ binding: "MEDIA" })],
  ])("fails with a diagnostic when the %s binding is missing", async (_name, open) => {
    const [error] = await open().put("a.txt", "a")
    expect(error?.code).toBe("BLOB_OPERATION_FAILED")
    expect(causes(error)).toContainEqual({ code: "BLOB_FEDERATED_BINDING_MISSING", message: expect.stringContaining("`MEDIA`") })
  })

  it.each([
    ["S3", () => s3Store({ binding: "MEDIA" }), () => s3Store({ binding: "MEDIA", publicBaseUrl: "https://cdn.example/" })],
    ["GCS", () => gcsStore({ binding: "MEDIA" }), () => gcsStore({ binding: "MEDIA", publicBaseUrl: "https://cdn.example/" })],
  ])("never signs a %s URL", async (_name, open, openPublic) => {
    setActiveCloudflareEnv({ MEDIA: { fetch: fakeS3("media", "eu-west-1").handle } })
    for (const method of ["GET", "PUT"] as const) {
      const [error] = await open().sign("a.txt", { expiresIn: 60, method })
      expect(error?.code).toBe("BLOB_OPERATION_UNSUPPORTED")
      expect(error?.message).toContain("federated credential binding")
    }
    expect((await open().url("a.txt"))[1]).toBeNull()
    expect((await openPublic().url("a b.txt"))[1]).toBe("https://cdn.example/a%20b.txt")
  })
})

describe("stores that exchange the Vercel OIDC token", () => {
  it("renews the AWS credentials 5 minutes before they expire", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { providers, s3 } = vercelProviders()
    const storage = s3Store({ publicBaseUrl: "https://cdn.example/", roleArn })
    await storage.put("a.txt", "a")
    await storage.put("b.txt", "b")
    vi.advanceTimersByTime(54 * 60 * 1000)
    await storage.put("c.txt", "c")
    expect(providers.exchanges).toEqual([`aws:${roleArn}`])
    vi.advanceTimersByTime(2 * 60 * 1000)
    await storage.put("d.txt", "d")
    expect(providers.exchanges).toEqual([`aws:${roleArn}`, `aws:${roleArn}`])
    expect(s3.requests.map(request => request.headers.get("x-amz-security-token"))).toEqual(["session-1", "session-1", "session-1", "session-2"])
  })

  it("renews the AWS credentials before a signed URL would outlive them", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { providers } = vercelProviders()
    const storage = s3Store({ roleArn })
    const token = async (expiresIn: number) => new URL((await storage.sign("a.txt", { expiresIn, method: "GET" }))[1]!.url).searchParams.get("X-Amz-Security-Token")
    expect(await token(600)).toBe("session-1")
    vi.advanceTimersByTime(45 * 60 * 1000)
    expect(await token(600)).toBe("session-1")
    expect(await token(1200)).toBe("session-2")
    expect(providers.exchanges).toHaveLength(2)
  })

  it("renews the Google token and impersonates the service account", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    const { gcs, providers } = vercelProviders()
    const storage = gcsStore({ serviceAccount: "blob@app.iam.gserviceaccount.com", workloadIdentityProvider })
    await storage.put("a.txt", "a")
    vi.advanceTimersByTime(56 * 60 * 1000)
    await storage.put("b.txt", "b")
    expect(providers.exchanges).toEqual([
      `google://iam.googleapis.com/${workloadIdentityProvider}`,
      "impersonate:blob@app.iam.gserviceaccount.com",
      `google://iam.googleapis.com/${workloadIdentityProvider}`,
      "impersonate:blob@app.iam.gserviceaccount.com",
    ])
    expect(gcs.requests.map(request => request.headers.get("authorization"))).toEqual(["Bearer impersonated-2", "Bearer impersonated-4"])
  })

  it("signs dotted bucket URLs on the regional S3 host", async () => {
    vercelProviders()
    const storage = s3Store({ bucket: "media.example", roleArn })
    const [, signed] = await storage.sign("a.txt", { expiresIn: 60, method: "GET" })
    expect(signed?.url).toContain("https://s3.eu-west-1.amazonaws.com/media.example/a.txt?")
  })

  it("signs S3 URLs with the temporary credentials and refuses longer ones", async () => {
    vercelProviders()
    const storage = s3Store({ roleArn })
    const [error, signed] = await storage.sign("a.txt", { expiresIn: 600, method: "GET" })
    expect(error).toBeUndefined()
    const url = new URL(signed!.url)
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600")
    expect(url.searchParams.get("X-Amz-Security-Token")).toBe("session-1")
    for (const method of ["GET", "PUT"] as const) {
      const [refused] = await storage.sign("a.txt", { expiresIn: 3600, method })
      expect(refused?.code).toBe("BLOB_OPERATION_UNSUPPORTED")
      expect(refused?.message).toContain("at most 3300 seconds")
    }
  })

  it("refuses to sign a GCS URL", async () => {
    vercelProviders()
    const [error] = await gcsStore({ workloadIdentityProvider }).sign("a.txt", { expiresIn: 60, method: "GET" })
    expect(error?.code).toBe("BLOB_OPERATION_UNSUPPORTED")
    expect(error?.message).toContain("no Google signing identity")
  })

  it.each([
    ["S3", () => s3Store({ roleArn })],
    ["GCS", () => gcsStore({ workloadIdentityProvider })],
  ])("fails with a diagnostic when the %s store has no OIDC token", async (_name, open) => {
    vercelProviders()
    vi.stubEnv("VERCEL_OIDC_TOKEN", "")
    const [error] = await open().put("a.txt", "a")
    expect(error?.code).toBe("BLOB_OPERATION_FAILED")
    expect(causes(error)).toContainEqual(expect.objectContaining({ code: "BLOB_OIDC_TOKEN_MISSING" }))
  })

  it.each([
    ["S3", () => s3Store({ roleArn }), "sts.eu-west-1.amazonaws.com, HTTP 403"],
    ["GCS", () => gcsStore({ workloadIdentityProvider }), "sts.googleapis.com, HTTP 400"],
  ])("names the host and status when the %s exchange fails, without the response body", async (_name, open, where) => {
    vercelProviders()
    vi.stubEnv("VERCEL_OIDC_TOKEN", "rejected-token")
    const [error] = await open().put("a.txt", "a")
    expect(error?.code).toBe("BLOB_OPERATION_FAILED")
    expect(causes(error)).toContainEqual({ code: "BLOB_OIDC_EXCHANGE_FAILED", message: expect.stringContaining(where) })
    const text = JSON.stringify(causes(error))
    expect(text).not.toContain(LEAKED_BODY)
    expect(text).not.toContain("rejected-token")
  })

  it("keeps a GCS error body out of the error", async () => {
    vercelProviders()
    vi.stubGlobal("fetch", routeFetch({
      "sts.googleapis.com": async () => Response.json({ access_token: "token", expires_in: 3600 }),
      "storage.googleapis.com": async () => new Response(LEAKED_BODY, { status: 500 }),
    }))
    const [error] = await gcsStore({ workloadIdentityProvider }).put("a.txt", "a")
    const text = JSON.stringify(causes(error))
    expect(text).toContain("Google Cloud Storage answered HTTP 500.")
    expect(text).not.toContain(LEAKED_BODY)
  })
})

describe("keyless store config", () => {
  it.each([
    { binding: "MEDIA_AWS", bucket: "media", driver: "s3", region: "eu-west-1" },
    { bucket: "media", driver: "s3", region: "eu-west-1", roleArn },
    { binding: "MEDIA_GCP", bucket: "archive", driver: "gcs" },
    { bucket: "archive", driver: "gcs", workloadIdentityProvider },
    { bucket: "archive", driver: "gcs", serviceAccount: "blob@app.iam.gserviceaccount.com", workloadIdentityProvider },
  ] as const)("keeps literal identity settings in %o without requiring secret variables", (store) => {
    const config = normalizeBlobOptions(store, { env: {} })
    expect(config?.store).toEqual(store)
    expect(getBlobVercelRuntimePackages(config!).map(pkg => pkg.name)).toEqual(["@vite-hub/blob"])
  })

  it.each([
    [{ binding: "", bucket: "media", driver: "s3", region: "eu-west-1" }, "non-empty `binding`"],
    [{ bucket: "media", driver: "s3", region: "eu-west-1", roleArn: "" }, "non-empty `roleArn`"],
    [{ binding: "  ", bucket: "media", driver: "gcs" }, "non-empty `binding`"],
    [{ bucket: "media", driver: "gcs", workloadIdentityProvider: "" }, "non-empty `workloadIdentityProvider`"],
    [{ bucket: "media", driver: "gcs", serviceAccount: "", workloadIdentityProvider }, "non-empty `serviceAccount`"],
    [{ binding: "MEDIA", bucket: "media", driver: "s3", roleArn, region: "eu-west-1" }, "sets both `binding` and `roleArn`"],
    [{ binding: "MEDIA", bucket: "media", driver: "s3" }, "without `region`"],
    [{ bucket: "media", driver: "s3", region: "example.invalid/path", roleArn }, "AWS region name"],
    [{ bucket: "example.invalid/path", driver: "s3", region: "eu-west-1", roleArn }, "S3 bucket name"],
    [{ bucket: "media", driver: "s3", endpoint: "https://s3.example", region: "eu-west-1", roleArn }, "sets `endpoint` with `roleArn`"],
    [{ bucket: "media", defaultUrlExpiresIn: 7200, driver: "s3", region: "eu-west-1", roleArn }, "above 3300"],
    [{ binding: "MEDIA", bucket: "media", driver: "gcs", keyFilename: "key.json" }, "sets `keyFilename` with `binding`"],
    [{ bucket: "media", driver: "gcs", serviceAccount: "blob@app.iam.gserviceaccount.com" }, "without `workloadIdentityProvider`"],
  ] as const)("refuses %o", (store, message) => {
    expect(() => normalizeBlobOptions(store, { env: {} })).toThrow(expect.objectContaining({ code: "BLOB_KEYLESS_OPTIONS_INVALID", message: expect.stringContaining(message) }))
  })

  it("asks for no provider SDK for a keyless store", () => {
    const missing = () => {
      throw Object.assign(new Error("missing"), { code: "ERR_MODULE_NOT_FOUND" })
    }
    expect(findMissingStorePeers([
      { binding: "MEDIA", bucket: "media", driver: "s3", region: "eu-west-1" },
      { bucket: "media", driver: "gcs", workloadIdentityProvider },
    ], missing)).toEqual([])
    expect(findMissingStorePeers([{ bucket: "media", driver: "gcs" }], missing)).toEqual([{ driver: "gcs", peers: ["@google-cloud/storage"] }])
  })
})

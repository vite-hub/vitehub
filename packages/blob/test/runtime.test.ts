import { existsSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { ensureBlob } from "../src/ensure.ts"
import { normalizeBlobOptions, resolveRuntimeBlobSecrets } from "../src/config.ts"
import { blob } from "../src/runtime/storage.ts"
import { createBlobStorage } from "../src/storage.ts"
import {
  blobRuntimeEnv,
  clearActiveCloudflareEnv,
  runWithActiveCloudflareEnv,
  setActiveCloudflareEnv,
  setBlobRuntimeConfig,
  setBlobRuntimeStorage,
} from "../src/runtime/state.ts"
import { blobResult } from "../src/errors.ts"
import { blobErrorDiagnostics } from "../src/error-diagnostics.ts"
import type { Result } from "@vite-hub/runtime"

import type { BlobEnsureOptions, BlobErrorCode, ResolvedBlobModuleOptions } from "../src/types.ts"

it("forwards response options through the runtime Blob helper", async () => {
  const response = new Response(null, { status: 304 })
  const storage = { serve: vi.fn(async () => response) }
  setBlobRuntimeStorage(storage as unknown as ReturnType<typeof createBlobStorage>)
  const request = new Request("https://example.test/photo")
  const options = { cacheControl: "public, max-age=300", transform: { key: "v1", run: (original: Blob) => original } }
  expect(await blob.serve(request, "original", options)).toBe(response)
  expect(storage.serve).toHaveBeenCalledWith(request, "original", options)
})

it("reads store credentials from the Worker env before process.env", () => {
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  vi.stubEnv("VITEHUB_TEST_BLOB_TOKEN", "process-token")
  vi.stubEnv("VITEHUB_TEST_PROCESS_ONLY", "process-only")
  const store = { access: "public", driver: "vercel", secretEnv: { token: "VITEHUB_TEST_BLOB_TOKEN" }, token: "********" } as const

  expect(resolveRuntimeBlobSecrets(store, blobRuntimeEnv())).toEqual({ access: "public", driver: "vercel", token: "process-token" })
  runWithActiveCloudflareEnv({ BLOB: {}, VITEHUB_TEST_BLOB_TOKEN: "worker-token" }, () => {
    const env = blobRuntimeEnv()
    expect(resolveRuntimeBlobSecrets(store, env)).toEqual({ access: "public", driver: "vercel", token: "worker-token" })
    expect(env.VITEHUB_TEST_PROCESS_ONLY).toBe("process-only")
    expect(env).not.toHaveProperty("BLOB")
  })
})

/** Runs one request the way the Nitro Cloudflare middleware does: the request env is active for the whole handler. */
async function cloudflareRequest<T>(blobConfig: ResolvedBlobModuleOptions, env: Record<string, unknown>, handler: () => Promise<T>): Promise<T> {
  return await runWithActiveCloudflareEnv(env, async () => {
    try {
      setBlobRuntimeConfig(blobConfig)
      return await handler()
    }
    finally {
      clearActiveCloudflareEnv()
    }
  })
}

function expectBlobSuccess<TResult>(result: Result<TResult, BlobErrorCode>): TResult {
  const [error, value] = result
  expect(error).toBeUndefined()
  return value as TResult
}

const vercelBlobMock = vi.hoisted(() => ({
  del: vi.fn(async () => {}),
  get: vi.fn(async (pathname: string) => ({
    blob: {
      cacheControl: "public, max-age=0, must-revalidate",
      contentDisposition: "inline",
      contentType: "text/plain",
      etag: "\"etag\"",
      pathname,
      size: 5,
      uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
      url: `https://blob.example/${pathname}`,
    },
    headers: new Headers(),
    statusCode: 200,
    stream: new Response("value").body,
  })),
  head: vi.fn(async (pathname: string) => ({
    pathname,
    size: 5,
    uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
    url: `https://blob.example/${pathname}`,
  })),
  list: vi.fn(async (_options?: unknown) => ({
    blobs: [],
    hasMore: false,
  })),
  put: vi.fn(async (pathname: string) => ({
    contentType: "text/plain",
    key: pathname,
    pathname,
    size: 5,
    uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
    url: `https://blob.example/${pathname}`,
  })),
}))

const filesSdkMock = vi.hoisted(() => {
  const defaultPage = {
    items: [
      {
        etag: "\"etag\"",
        key: "notes/hello.txt",
        lastModified: "2026-01-01T00:00:00.000Z",
        metadata: {},
        size: 5,
        contentType: "text/plain",
      },
    ],
  }
  return {
    delimiter: false as "any" | "slash" | false,
    list: vi.fn(async (_options?: unknown): Promise<typeof defaultPage & { cursor?: string, prefixes?: string[] }> => defaultPage),
    minio: vi.fn(() => ({ provider: "minio" })),
    r2: vi.fn((options: unknown) => ({ options, provider: "r2" })),
    s3: vi.fn(() => ({ provider: "s3" })),
    vercelBlob: vi.fn((options: unknown) => ({ options, provider: "vercel-blob" })),
  }
})

vi.mock("@vercel/blob", () => vercelBlobMock)

vi.mock("files-sdk", () => ({
  Files: class {
    adapter: { options?: { access?: "private" | "public", token?: string }, provider?: string }

    constructor(options: { adapter?: { options?: { access?: "private" | "public", token?: string }, provider?: string } } = {}) {
      this.adapter = options.adapter || {}
    }

    get capabilities() {
      return { delimiter: this.adapter.provider === "vercel-blob" ? false : filesSdkMock.delimiter }
    }

    async delete(pathname: string) {
      if (this.adapter.provider === "vercel-blob") {
        await (vercelBlobMock.del as any)(pathname, { token: this.adapter.options?.token })
      }
    }

    async download(pathname: string) {
      const result = await (vercelBlobMock.get as any)(pathname, {
        access: this.adapter.options?.access,
        token: this.adapter.options?.token,
      })
      return new Response(result.stream, {
        headers: { "content-type": result.blob?.contentType || "text/plain" },
      })
    }

    async head(pathname: string) {
      const result = await (vercelBlobMock.head as any)(pathname, { token: this.adapter.options?.token })
      return {
        etag: "\"etag\"",
        key: result.pathname,
        lastModified: result.uploadedAt,
        size: result.size,
        contentType: "text/plain",
      }
    }

    async list(options?: unknown) {
      if (this.adapter.provider === "vercel-blob") {
        const result = await (vercelBlobMock.list as any)(options)
        return {
          cursor: result.cursor,
          items: result.blobs.map((blob: any) => ({
            etag: blob.etag,
            key: blob.pathname,
            lastModified: blob.uploadedAt,
            size: blob.size,
            contentType: blob.contentType,
          })),
        }
      }
      return await filesSdkMock.list(options)
    }

    async upload(pathname: string, body: Blob | Uint8Array | string, options: { contentType?: string } = {}) {
      const result = await (vercelBlobMock.put as any)(pathname, body, {
        access: this.adapter.options?.access,
        contentType: options.contentType,
        token: this.adapter.options?.token,
      })
      return {
        contentType: result.contentType,
        key: result.pathname,
        lastModified: result.uploadedAt,
        size: result.size,
      }
    }

    async url(pathname: string) {
      if (this.adapter.provider !== "vercel-blob") {
        throw new Error("URL not available")
      }
      return `https://blob.example/${pathname}`
    }
  },
}))

vi.mock("files-sdk/s3", () => ({
  s3: filesSdkMock.s3,
}))

vi.mock("files-sdk/minio", () => ({
  minio: filesSdkMock.minio,
}))

vi.mock("files-sdk/r2", () => ({
  r2: filesSdkMock.r2,
}))

vi.mock("files-sdk/vercel-blob", () => ({
  vercelBlob: filesSdkMock.vercelBlob,
}))

afterEach(() => {
  setActiveCloudflareEnv(undefined)
  setBlobRuntimeConfig(undefined)
  setBlobRuntimeStorage(undefined)
  vercelBlobMock.del.mockClear()
  vercelBlobMock.get.mockClear()
  vercelBlobMock.head.mockClear()
  vercelBlobMock.list.mockClear()
  vercelBlobMock.put.mockClear()
  filesSdkMock.delimiter = false
  filesSdkMock.list.mockReset().mockImplementation(async () => ({
    items: [
      {
        etag: "\"etag\"",
        key: "notes/hello.txt",
        lastModified: "2026-01-01T00:00:00.000Z",
        metadata: {},
        size: 5,
        contentType: "text/plain",
      },
    ],
  }))
  filesSdkMock.minio.mockClear()
  filesSdkMock.r2.mockClear()
  filesSdkMock.s3.mockClear()
  filesSdkMock.vercelBlob.mockClear()
  delete process.env.BLOB_READ_WRITE_TOKEN
  delete process.env.BLOB_STORE_ID
  delete process.env.CLOUDFLARE_ACCOUNT_ID
  delete process.env.CLOUDFLARE_R2_ACCOUNT_ID
  delete process.env.CLOUDFLARE_R2_ACCESS_KEY_ID
  delete process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY
  delete process.env.MINIO_ACCESS_KEY_ID
  delete process.env.MINIO_ROOT_PASSWORD
  delete process.env.MINIO_ROOT_USER
  delete process.env.MINIO_SECRET_ACCESS_KEY
  delete process.env.R2_ACCOUNT_ID
  delete process.env.R2_ACCESS_KEY_ID
  delete process.env.R2_BUCKET_NAME
  delete process.env.R2_SECRET_ACCESS_KEY
  vi.restoreAllMocks()
})

function createMemoryBucket() {
  const store = new Map<string, {
    body: Uint8Array
    contentType?: string
    customMetadata?: Record<string, string>
    uploaded: Date
  }>()

  return {
    async delete(pathname: string) {
      store.delete(pathname)
    },
    async get(pathname: string) {
      const current = store.get(pathname)
      if (!current) {
        return null
      }

      return {
        arrayBuffer: async () => current.body.buffer.slice(current.body.byteOffset, current.body.byteOffset + current.body.byteLength),
        customMetadata: current.customMetadata,
        httpEtag: "\"etag\"",
        httpMetadata: { contentType: current.contentType },
        key: pathname,
        size: current.body.byteLength,
        uploaded: current.uploaded,
      }
    },
    async head(pathname: string) {
      const current = store.get(pathname)
      if (!current) {
        return null
      }

      return {
        customMetadata: current.customMetadata,
        httpEtag: "\"etag\"",
        httpMetadata: { contentType: current.contentType },
        key: pathname,
        size: current.body.byteLength,
        uploaded: current.uploaded,
      }
    },
    async list(options: { cursor?: string, delimiter?: string, include?: string[], limit?: number, prefix?: string } = {}) {
      const objects = [...store.entries()]
        .filter(([key]) => !options.prefix || key.startsWith(options.prefix))
        .map(([key, value]) => ({
          customMetadata: value.customMetadata,
          httpEtag: "\"etag\"",
          httpMetadata: { contentType: value.contentType },
          key,
          size: value.body.byteLength,
          uploaded: value.uploaded,
        }))
      const delimitedPrefixes = options.delimiter
        ? [...new Set(objects.flatMap((object) => {
            const remainder = object.key.slice(options.prefix?.length || 0)
            const index = remainder.indexOf(options.delimiter!)
            return index >= 0 ? [`${options.prefix || ""}${remainder.slice(0, index + 1)}`] : []
          }))]
        : undefined
      return {
        delimitedPrefixes,
        objects: options.delimiter ? objects.filter((object) => !delimitedPrefixes?.some(prefix => object.key.startsWith(prefix))) : objects,
        truncated: false,
      }
    },
    async put(pathname: string, body: Blob | Uint8Array | string, options: { customMetadata?: Record<string, string>, httpMetadata?: { contentType?: string } }) {
      const arrayBuffer = await new Response(body as any).arrayBuffer()
      const value = {
        body: new Uint8Array(arrayBuffer),
        contentType: options.httpMetadata?.contentType,
        customMetadata: options.customMetadata,
        uploaded: new Date("2026-01-01T00:00:00.000Z"),
      }
      store.set(pathname, value)
      return {
        customMetadata: value.customMetadata,
        httpEtag: "\"etag\"",
        httpMetadata: { contentType: value.contentType },
        key: pathname,
        size: value.body.byteLength,
        uploaded: value.uploaded,
      }
    },
  }
}

describe("blob runtime", () => {
  it.each([false, true])("returns null for missing R2 metadata with serving %s", async (serve) => {
    setBlobRuntimeConfig({
      store: { binding: "BLOB", bucketName: "assets", driver: "cloudflare" },
      ...(serve ? { serve: { route: "/f", store: "default" } } : {}),
    })
    const bucket = createMemoryBucket()
    setActiveCloudflareEnv({ BLOB: bucket })

    expect(await blob.head("missing.txt")).toEqual([undefined, null])
    expect(await blob.get("missing.txt")).toEqual([undefined, null])
    expectBlobSuccess(await blob.put("exists.txt", "hello"))
    expect(expectBlobSuccess(await blob.head("exists.txt"))?.pathname).toBe("exists.txt")

    const cause = new Error("R2 unavailable")
    vi.spyOn(bucket, "head").mockRejectedValue(cause)
    const [error, value] = await blob.head("exists.txt")
    expect(error).toMatchObject({ code: "BLOB_OPERATION_FAILED", cause, why: "The Blob head operation failed on the \"default\" store." })
    expect(value).toBeUndefined()
  })

  it("returns provider failures as Blob results", async () => {
    const cause = new Error("provider unavailable")
    const storage = createBlobStorage({
      name: "failure",
      options: {},
      async delete() {},
      async get() { return null },
      async getArrayBuffer() { return null },
      async head() { return null },
      async list() { return { blobs: [], hasMore: false } },
      async put() { throw cause },
    }, "archive")

    const [error, value] = await storage.put("proof.txt", "value")

    expect(value).toBeUndefined()
    expect(error).toMatchObject({
      cause,
      code: "BLOB_OPERATION_FAILED",
      docs: "https://vitehub.dev/docs/blob/diagnostics/blob_operation_failed",
      fix: "Read `error.cause` for the provider error. Retry when the provider is available again.",
      name: "BLOB_OPERATION_FAILED",
      why: "The Blob put operation failed on the \"archive\" store.",
    })
  })

  it("returns provider initialization failures as Blob results", async () => {
    setBlobRuntimeConfig({
      store: {
        driver: "unavailable",
      } as never,
    })

    const [error, value] = await blob.get("proof.txt")

    expect(value).toBeUndefined()
    expect(error).toMatchObject({
      code: "BLOB_OPERATION_FAILED",
      name: "BLOB_OPERATION_FAILED",
      why: "The Blob get operation failed on the \"default\" store.",
    })
  })

  it("keeps invalid Blob calls throwing", async () => {
    const get = vi.fn(async () => null)
    const storage = createBlobStorage({
      name: "validation",
      options: {},
      async delete() {},
      get,
      async getArrayBuffer() { return null },
      async head() { return null },
      async list() { return { blobs: [], hasMore: false } },
      async put() { throw new Error("not reached") },
    })

    await expect(storage.get(Symbol("invalid") as never)).rejects.toBeInstanceOf(TypeError)
    expect(get).not.toHaveBeenCalled()
  })

  it("rehydrates the masked Vercel token", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "secret-token"
    setBlobRuntimeConfig({
      store: {
        access: "public",
        driver: "vercel",
        token: "********",
      },
    })

    const result = expectBlobSuccess(await blob.put("notes/hello.txt", "hello"))

    expect(result.pathname).toBe("notes/hello.txt")
    expect(result.url).toBe("https://blob.example/notes/hello.txt")
    expect(vercelBlobMock.put).toHaveBeenCalledWith("notes/hello.txt", "hello", expect.objectContaining({
      access: "public",
      token: "secret-token",
    }))
  })

  it("lets the Vercel SDK use OIDC when the project has BLOB_STORE_ID", async () => {
    process.env.BLOB_STORE_ID = "store_1"
    process.env.BLOB_READ_WRITE_TOKEN = "secret-token"
    setBlobRuntimeConfig({
      store: {
        access: "private",
        driver: "vercel",
        token: "********",
      },
    })

    expectBlobSuccess(await blob.put("notes/hello.txt", "hello"))

    expect(vercelBlobMock.put).toHaveBeenLastCalledWith("notes/hello.txt", "hello", expect.objectContaining({ access: "private" }))
    expect(vercelBlobMock.put).toHaveBeenLastCalledWith("notes/hello.txt", "hello", expect.not.objectContaining({ token: expect.anything() }))
  })

  it("passes a masked configured token to the Vercel SDK ahead of OIDC", async () => {
    const config = normalizeBlobOptions({ driver: "vercel", token: "build-token" }, {
      env: { BLOB_READ_WRITE_TOKEN: "build-token", BLOB_STORE_ID: "oidc-store" },
    })
    const runtimeConfig: ResolvedBlobModuleOptions = JSON.parse(JSON.stringify(config))
    process.env.BLOB_READ_WRITE_TOKEN = "runtime-token"
    process.env.BLOB_STORE_ID = "oidc-store"
    setBlobRuntimeConfig(runtimeConfig)

    expectBlobSuccess(await blob.put("notes/hello.txt", "hello"))

    expect(vercelBlobMock.put).toHaveBeenLastCalledWith("notes/hello.txt", "hello", expect.objectContaining({ token: "runtime-token" }))
  })

  it.each([undefined, false, true])("preserves Vercel list options and result shape with folded %s", async (folded) => {
    const { createDriver } = await import("../src/drivers/vercel.ts")
    const driver = createDriver({ access: "public", driver: "vercel", token: "default-token" })
    const reads: string[] = []
    vercelBlobMock.list.mockImplementationOnce(async () => ({
      blobs: [],
      cursor: "next-page",
      get folders() {
        reads.push("folders")
        return []
      },
      hasMore: true,
    }))

    const result = await driver.list({
      get folded() {
        reads.push("folded")
        return folded
      },
      get cursor() {
        reads.push("cursor")
        return "opaque+/=cursor"
      },
      get limit() {
        reads.push("limit")
        return 7
      },
      get prefix() {
        reads.push("prefix")
        return "a/"
      },
    })

    expect(reads).toEqual(folded ? ["folded", "cursor", "limit", "prefix", "folders"] : ["folded", "cursor", "limit", "prefix"])
    expect(vercelBlobMock.list).toHaveBeenCalledExactlyOnceWith({
      token: "default-token",
      cursor: "opaque+/=cursor",
      limit: 7,
      ...(folded ? { mode: "folded" } : {}),
      prefix: "a/",
    })
    expect(result).toEqual({ blobs: [], cursor: "next-page", ...(folded ? { folders: [] } : {}), hasMore: true })
  })

  it("preserves provider cursors for folded Vercel listings", async () => {
    setBlobRuntimeConfig({
      store: {
        access: "public",
        driver: "vercel",
        token: "default-token",
      },
    })
    ;(vercelBlobMock.list as any).mockImplementation(async (options: { cursor?: string } = {}) => {
      if (options.cursor === "page-2") {
        return {
          blobs: [
            {
              contentType: "text/plain",
              pathname: "a/z-last.txt",
              size: 4,
              uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
            },
          ],
          folders: [],
          hasMore: false,
        }
      }
      return {
        blobs: [
          {
            contentType: "text/plain",
            pathname: "a/root.txt",
            size: 4,
            uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
          },
        ],
        cursor: "page-2",
        folders: ["a/nested/"],
        hasMore: true,
      }
    })

    const firstPage = expectBlobSuccess(await blob.list({ folded: true, limit: 1, prefix: "a/" }))

    expect(firstPage).toMatchObject({
      blobs: [{ pathname: "a/root.txt" }],
      folders: ["a/nested/"],
      hasMore: true,
    })
    expect(firstPage.cursor).toBeDefined()

    const secondPage = expectBlobSuccess(await blob.list({ cursor: firstPage.cursor, folded: true, limit: 1, prefix: "a/" }))

    expect(vercelBlobMock.list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "page-2", mode: "folded" }))
    expect(secondPage).toMatchObject({
      blobs: [{ pathname: "a/z-last.txt" }],
      folders: [],
      hasMore: false,
    })
  })

  it("selects named stores from runtime config", async () => {
    setBlobRuntimeConfig({
      store: {
        access: "public",
        driver: "vercel",
        token: "default-token",
      },
      stores: {
        assets: {
          access: "public",
          driver: "vercel",
          token: "assets-token",
        },
        default: {
          access: "public",
          driver: "vercel",
          token: "default-token",
        },
      },
    })

    expectBlobSuccess(await blob.store("assets").put("notes/assets.txt", "value"))

    expect(vercelBlobMock.put).toHaveBeenCalledWith("notes/assets.txt", "value", expect.objectContaining({
      access: "public",
      token: "assets-token",
    }))
  })

  it("decorates objects from the served store with public URLs", async () => {
    setBlobRuntimeConfig({
      serve: {
        publicBaseUrl: "https://assets.example/",
        route: "/_vitehub/blob/",
        store: "assets",
      },
      store: {
        access: "public",
        driver: "vercel",
        token: "default-token",
      },
      stores: {
        assets: {
          access: "public",
          driver: "vercel",
          token: "assets-token",
        },
        default: {
          access: "public",
          driver: "vercel",
          token: "default-token",
        },
      },
    })
    ;(vercelBlobMock.list as any).mockResolvedValue({
      blobs: [{
        contentType: "text/plain",
        pathname: "notes/served.txt",
        size: 5,
        uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
      }],
      hasMore: false,
    })

    const put = expectBlobSuccess(await blob.store("assets").put("notes/served.txt", "value"))
    const head = expectBlobSuccess(await blob.store("assets").head("notes/served.txt"))
    const list = expectBlobSuccess(await blob.store("assets").list())
    const otherStore = expectBlobSuccess(await blob.put("notes/private.txt", "value"))

    expect(put.url).toBe("https://assets.example/_vitehub/blob/notes/served.txt")
    expect(head?.url).toBe("https://assets.example/_vitehub/blob/notes/served.txt")
    expect(list.blobs[0]?.url).toBe("https://assets.example/_vitehub/blob/notes/served.txt")
    expect(otherStore.url).toBe("https://blob.example/notes/private.txt")

    const reserved = expectBlobSuccess(await blob.store("assets").put("notes/query?draft#one.txt", "value"))
    expect(reserved.url).toBe("https://assets.example/_vitehub/blob/notes/query%3Fdraft%23one.txt")
  })

  it.each([
    ["assets", "/assets/notes/served.txt"],
    ["/", "/notes/served.txt"],
  ])("returns route-relative URLs for the %s Blob serving route", async (route, expectedUrl) => {
    setBlobRuntimeConfig({
      serve: {
        route,
        store: "assets",
      },
      store: {
        access: "public",
        driver: "vercel",
        token: "default-token",
      },
      stores: {
        assets: {
          access: "public",
          driver: "vercel",
          token: "assets-token",
        },
        default: {
          access: "public",
          driver: "vercel",
          token: "default-token",
        },
      },
    })

    const put = expectBlobSuccess(await blob.store("assets").put("notes/served.txt", "value"))

    expect(put.url).toBe(expectedUrl)
  })

  it("rejects missing named stores at runtime", async () => {
    setBlobRuntimeConfig({
      store: {
        access: "public",
        driver: "vercel",
        token: "default-token",
      },
      stores: {
        default: {
          access: "public",
          driver: "vercel",
          token: "default-token",
        },
      },
    })

    await expect(blob.store("missing").get("notes/missing.txt")).rejects.toMatchObject({
      code: "BLOB_R0027",
      message: "Unknown Blob store \"missing\". Configured stores: \"default\".",
    })
  })

  it("throws the missing Vercel credentials error instead of a provider failure", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", undefined)
    vi.stubEnv("BLOB_STORE_ID", undefined)
    onTestFinished(() => { vi.unstubAllEnvs() })
    setBlobRuntimeConfig({ store: { access: "private", driver: "vercel", token: "********" } })

    await expect(blob.put("notes/hello.txt", "hello")).rejects.toMatchObject({
      code: "BLOB_C0009",
      fix: expect.stringContaining("BLOB_READ_WRITE_TOKEN"),
    })
    expect(vercelBlobMock.put).not.toHaveBeenCalled()
  })

  it("keeps a configuration error from inside an operation in the Result", async () => {
    const cause = blobErrorDiagnostics.BLOB_C0009({ message: "Missing Vercel Blob credentials." })

    await expect(blobResult("serve", "default", async () => { throw cause })).resolves.toEqual([
      expect.objectContaining({ code: "BLOB_OPERATION_FAILED", cause }),
      undefined,
    ])
  })

  it("keeps a missing custom Vercel token env as the cause of the Result error", async () => {
    vi.stubEnv("MEDIA_BLOB_TOKEN", undefined)
    onTestFinished(() => { vi.unstubAllEnvs() })
    setBlobRuntimeConfig({ store: { access: "private", driver: "vercel", secretEnv: { token: "MEDIA_BLOB_TOKEN" }, token: "********" } })

    await expect(blob.put("notes/hello.txt", "hello")).resolves.toMatchObject([
      expect.objectContaining({ cause: expect.objectContaining({ code: "BLOB_R0044", message: expect.stringContaining("`MEDIA_BLOB_TOKEN`") }) }),
      undefined,
    ])
    expect(vercelBlobMock.put).not.toHaveBeenCalled()
  })

  it("shares store initialization across concurrent runtime operations", async () => {
    setBlobRuntimeConfig({ store: { bucket: "assets", driver: "s3" } })

    const results = await Promise.all([blob.list(), blob.list(), blob.list()])

    for (const result of results) expectBlobSuccess(result)
    expect(filesSdkMock.s3).toHaveBeenCalledOnce()
  })

  it("invalidates default and named stores when runtime configuration changes", async () => {
    const first = { access: "public" as const, driver: "vercel" as const, token: "first-token" }
    const second = { access: "public" as const, driver: "vercel" as const, token: "second-token" }
    setBlobRuntimeConfig({ store: first, stores: { default: first, assets: first } })
    expectBlobSuccess(await blob.put("first.txt", "first"))
    expectBlobSuccess(await blob.store("assets").put("first.txt", "first"))

    setBlobRuntimeConfig({ store: second, stores: { default: second, assets: second } })
    expectBlobSuccess(await blob.put("second.txt", "second"))
    expectBlobSuccess(await blob.store("assets").put("second.txt", "second"))

    expect(vercelBlobMock.put).toHaveBeenNthCalledWith(3, "second.txt", "second", expect.objectContaining({ token: "second-token" }))
    expect(vercelBlobMock.put).toHaveBeenNthCalledWith(4, "second.txt", "second", expect.objectContaining({ token: "second-token" }))
    setBlobRuntimeConfig(false)
    expect((await blob.list())[0]).toMatchObject({ cause: { code: "BLOB_R0023" } })
    expect((await blob.store("assets").list())[0]).toMatchObject({ cause: { code: "BLOB_R0023" } })
  })

  it("does not resolve inherited named stores at runtime", async () => {
    const inheritedStores = Object.create({
      inherited: {
        access: "public",
        driver: "vercel",
        token: "inherited-token",
      },
    }) as Record<string, { access: "public", driver: "vercel", token: string }>
    inheritedStores.default = {
      access: "public",
      driver: "vercel",
      token: "default-token",
    }
    setBlobRuntimeConfig({
      store: inheritedStores.default,
      stores: inheritedStores,
    })

    await expect(blob.store("inherited").get("notes/inherited.txt")).rejects.toMatchObject({
      code: "BLOB_R0027",
      message: "Unknown Blob store \"inherited\". Configured stores: \"default\".",
    })
    expect(vercelBlobMock.get).not.toHaveBeenCalled()
  })

  it("uses the active Cloudflare binding", async () => {
    setBlobRuntimeConfig({
      store: {
        binding: "BLOB",
        bucketName: "assets",
        driver: "cloudflare",
      },
    })
    setActiveCloudflareEnv({ BLOB: createMemoryBucket() })

    expectBlobSuccess(await blob.put("notes/hello.txt", "hello", {
      contentType: "text/plain",
      customMetadata: { test: "true" },
    }))

    const list = expectBlobSuccess(await blob.list())
    const head = expectBlobSuccess(await blob.head("notes/hello.txt"))
    const body = expectBlobSuccess(await blob.get("notes/hello.txt"))

    expect(list.blobs).toHaveLength(1)
    expect(head?.customMetadata).toEqual({ test: "true" })
    expect(body?.type).toBe("text/plain")
    expect(await body?.text()).toBe("hello")
    expect(filesSdkMock.r2).not.toHaveBeenCalled()

    expectBlobSuccess(await blob.delete("notes/hello.txt"))
    expect(await blob.head("notes/hello.txt")).toEqual([undefined, null])
  })

  it("serves byte ranges from the active Cloudflare binding in one read, without reading the whole object", async () => {
    setBlobRuntimeConfig({ store: { binding: "BLOB", bucketName: "assets", driver: "cloudflare" } })
    const reads: unknown[] = []
    const object = { httpEtag: "\"v1\"", httpMetadata: { contentType: "video/mp4" }, key: "video.mp4", size: 10, uploaded: new Date(0) }
    setActiveCloudflareEnv({
      BLOB: {
        async get(_key: string, options: { range?: { offset: number, length: number } } = {}) {
          reads.push(options)
          const bytes = new TextEncoder().encode("0123456789")
          const { range } = options
          return { ...object, body: new Blob([range ? bytes.slice(range.offset, range.offset + range.length) : bytes]).stream() }
        },
        async head() {
          reads.push("head")
          return object
        },
      },
    })

    const response = await blob.serve(new Request("https://example.test/video.mp4", { headers: { range: "bytes=4-6" } }), "video.mp4")

    expect(response.status).toBe(206)
    expect(await response.text()).toBe("456")
    expect(reads).toEqual([{ onlyIf: undefined, range: { offset: 4, length: 3 } }])
  })

  it("falls back to Files SDK R2 when no Cloudflare binding exists", async () => {
    process.env.CLOUDFLARE_R2_ACCOUNT_ID = "account"
    process.env.CLOUDFLARE_R2_ACCESS_KEY_ID = "access-key"
    process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY = "secret-key"
    process.env.R2_BUCKET_NAME = "runtime-assets"
    setBlobRuntimeConfig({
      store: {
        accountId: "********",
        accessKeyId: "********",
        binding: "BLOB",
        bucketName: "********",
        defaultUrlExpiresIn: 900,
        driver: "cloudflare",
        publicBaseUrl: "https://assets.example.com",
        secretAccessKey: "********",
      },
    })

    const list = expectBlobSuccess(await blob.list())

    expect(filesSdkMock.r2).toHaveBeenCalledWith({
      accountId: "account",
      accessKeyId: "access-key",
      bucket: "runtime-assets",
      defaultUrlExpiresIn: 900,
      publicBaseUrl: "https://assets.example.com",
      secretAccessKey: "secret-key",
    })
    expect(list.blobs).toEqual([
      expect.objectContaining({ pathname: "notes/hello.txt" }),
    ])
  })

  it("points the Files SDK R2 fallback at the jurisdiction host", async () => {
    process.env.R2_ACCOUNT_ID = "account"
    setBlobRuntimeConfig({
      store: {
        accountId: "********",
        accessKeyId: "access-key",
        binding: "BLOB",
        bucketName: "eu-assets",
        driver: "cloudflare",
        jurisdiction: "eu",
        secretAccessKey: "secret-key",
      },
    })

    expectBlobSuccess(await blob.list())

    expect(filesSdkMock.r2).toHaveBeenCalledWith(expect.objectContaining({
      accountId: "account",
      bucket: "eu-assets",
      endpoint: "https://account.eu.r2.cloudflarestorage.com",
    }))
  })

  it("rechecks the active Cloudflare binding after runtime storage is cached", async () => {
    process.env.CLOUDFLARE_R2_ACCOUNT_ID = "account"
    process.env.CLOUDFLARE_R2_ACCESS_KEY_ID = "access-key"
    process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY = "secret-key"
    process.env.R2_BUCKET_NAME = "runtime-assets"
    setBlobRuntimeConfig({
      store: {
        accountId: "********",
        accessKeyId: "********",
        binding: "BLOB",
        bucketName: "********",
        driver: "cloudflare",
        secretAccessKey: "********",
      },
    })
    setActiveCloudflareEnv({ BLOB: createMemoryBucket() })
    expectBlobSuccess(await blob.list())

    setActiveCloudflareEnv(undefined)
    expectBlobSuccess(await blob.list())

    expect(filesSdkMock.r2).toHaveBeenCalledWith(expect.objectContaining({
      accountId: "account",
      bucket: "runtime-assets",
    }))
  })

  it("keeps Cloudflare binding mode when the binding appears after driver creation", async () => {
    const { createDriver } = await import("../src/drivers/cloudflare.ts")
    const storage = createBlobStorage(createDriver({
      binding: "BLOB",
      bucketName: "assets",
      driver: "cloudflare",
    }))

    setActiveCloudflareEnv({ BLOB: createMemoryBucket() })
    expectBlobSuccess(await storage.put("notes/late-binding.txt", "hello"))

    expect(filesSdkMock.r2).not.toHaveBeenCalled()
    expect(await expectBlobSuccess(await storage.get("notes/late-binding.txt"))?.text()).toBe("hello")
  })

  it("returns folded folders from the active Cloudflare binding", async () => {
    setBlobRuntimeConfig({
      store: {
        binding: "BLOB",
        bucketName: "assets",
        driver: "cloudflare",
      },
    })
    setActiveCloudflareEnv({ BLOB: createMemoryBucket() })

    expectBlobSuccess(await blob.put("notes/hello.txt", "hello"))
    expectBlobSuccess(await blob.put("images/logo.png", "logo"))

    const list = expectBlobSuccess(await blob.list({ folded: true }))

    expect(list.blobs).toEqual([])
    expect(list.folders).toEqual(["images/", "notes/"])
  })

  const folderNames = ["a/", "B/", "_/", "\u00E4/", "Z/"]
  const codeUnitFolderOrder = ["B/", "Z/", "_/", "a/", "\u00E4/"]

  it("orders R2 folders by code unit, as the fs driver does", async () => {
    setBlobRuntimeConfig({ store: { binding: "BLOB", bucketName: "assets", driver: "cloudflare" } })
    setActiveCloudflareEnv({ BLOB: createMemoryBucket() })
    for (const folder of folderNames) expectBlobSuccess(await blob.put(`${folder}file.txt`, "x"))

    expect(expectBlobSuccess(await blob.list({ folded: true })).folders).toEqual(codeUnitFolderOrder)
  })

  it.each(["slash", false] as const)("orders files-sdk folders by code unit with delimiter %j", async (delimiter) => {
    filesSdkMock.delimiter = delimiter
    filesSdkMock.list.mockResolvedValueOnce(delimiter
      ? { items: [], prefixes: folderNames }
      : { items: folderNames.map(folder => ({ etag: "etag", key: `${folder}file.txt`, lastModified: "2026-01-01T00:00:00.000Z", metadata: {}, size: 1, contentType: "text/plain" })) })
    setBlobRuntimeConfig({ store: { bucket: "assets", driver: "s3" } })

    expect(expectBlobSuccess(await blob.list({ folded: true })).folders).toEqual(codeUnitFolderOrder)
  })

  it("loads non-core drivers through provider-specific driver imports", async () => {
    setBlobRuntimeConfig({
      store: {
        bucket: "assets",
        driver: "s3",
      },
    })

    const list = expectBlobSuccess(await blob.list())

    expect(filesSdkMock.s3).toHaveBeenCalledWith(expect.objectContaining({ driver: "s3" }))
    expect(list.blobs).toEqual([
      expect.objectContaining({
        pathname: "notes/hello.txt",
      }),
    ])
  })

  it.each([
    ["", ["docs/"]],
    ["doc", ["docs/"]],
    ["docs", ["docs/"]],
    ["docs/", ["docs/reports/"]],
    ["docs/re", ["docs/reports/"]],
  ])("returns exact folded files-sdk folder keys for prefix %j", async (prefix, folders) => {
    filesSdkMock.list.mockResolvedValueOnce({ items: [{
      etag: "etag",
      key: "docs/reports/one.txt",
      lastModified: "2026-01-01T00:00:00.000Z",
      metadata: {},
      size: 3,
      contentType: "text/plain",
    }] })
    setBlobRuntimeConfig({ store: { bucket: "assets", driver: "s3" } })

    const result = expectBlobSuccess(await blob.list({ folded: true, prefix }))
    expect(result).toMatchObject({ blobs: [], folders, hasMore: false })
  })

  it.each(["any", "slash"] as const)("folds files-sdk listings on the provider when the adapter supports delimiter %j", async (delimiter) => {
    filesSdkMock.delimiter = delimiter
    filesSdkMock.list
      .mockResolvedValueOnce({
        cursor: "page-2",
        items: [{ etag: "etag", key: "docs/readme.md", lastModified: "2026-01-01T00:00:00.000Z", metadata: {}, size: 3, contentType: "text/markdown" }],
        prefixes: ["docs/reports/", "docs/assets/"],
      })
      .mockResolvedValueOnce({ items: [], prefixes: ["docs/zz/"] })
    setBlobRuntimeConfig({ store: { bucket: "assets", driver: "s3" } })

    const firstPage = expectBlobSuccess(await blob.list({ folded: true, limit: 2, prefix: "docs/" }))
    const secondPage = expectBlobSuccess(await blob.list({ cursor: firstPage.cursor, folded: true, limit: 2, prefix: "docs/" }))

    expect(firstPage).toMatchObject({ cursor: "page-2", folders: ["docs/assets/", "docs/reports/"], hasMore: true })
    expect(firstPage.blobs.map(blob => blob.pathname)).toEqual(["docs/readme.md"])
    expect(secondPage).toMatchObject({ blobs: [], cursor: undefined, folders: ["docs/zz/"], hasMore: false })
    expect(filesSdkMock.list.mock.calls.map(([options]) => options)).toEqual([
      { cursor: undefined, delimiter: "/", limit: 2, prefix: "docs/" },
      { cursor: "page-2", delimiter: "/", limit: 2, prefix: "docs/" },
    ])
  })

  it.each([
    ["any", "doc", "", "docs/"],
    ["slash", "docs", "", "docs/"],
    ["any", "docs/re", "docs/", "docs/reports/"],
    ["slash", "docs/re", "docs/", "docs/reports/"],
  ] as const)("filters native %s listings for partial prefix %j", async (delimiter, prefix, parent, folder) => {
    filesSdkMock.delimiter = delimiter
    const matchingFile = { etag: "etag", key: `${prefix}adme.md`, lastModified: "2026-01-01T00:00:00.000Z", metadata: {}, size: 3, contentType: "text/markdown" }
    filesSdkMock.list
      .mockImplementationOnce(async (options) => {
        const { prefix: providerPrefix } = options as { prefix?: string }
        // S3 directory buckets reject a nonempty prefix unless it ends in a slash.
        if (providerPrefix && !providerPrefix.endsWith("/")) throw new Error("Prefix must end in '/'.")
        return {
          cursor: "page-2",
          items: [matchingFile, { ...matchingFile, key: `${parent}other.txt` }],
          prefixes: [`${parent}other/`, folder],
        }
      })
      .mockResolvedValueOnce({ cursor: "page-3", items: [], prefixes: [`${parent}other/`] })
      .mockResolvedValueOnce({ items: [], prefixes: [folder] })
    setBlobRuntimeConfig({ store: { bucket: "assets", driver: "s3" } })

    const first = expectBlobSuccess(await blob.list({ folded: true, limit: 4, prefix }))
    const second = expectBlobSuccess(await blob.list({ cursor: first.cursor, folded: true, limit: 4, prefix }))
    const third = expectBlobSuccess(await blob.list({ cursor: second.cursor, folded: true, limit: 4, prefix }))

    expect(first).toMatchObject({ cursor: "page-2", folders: [folder], hasMore: true })
    expect(first.blobs.map(blob => blob.pathname)).toEqual([matchingFile.key])
    expect(second).toMatchObject({ blobs: [], cursor: "page-3", folders: [], hasMore: true })
    expect(third).toMatchObject({ blobs: [], folders: [folder], hasMore: false })
    expect(filesSdkMock.list.mock.calls.map(([options]) => options)).toEqual([
      { cursor: undefined, delimiter: "/", limit: 4, prefix: parent },
      { cursor: "page-2", delimiter: "/", limit: 4, prefix: parent },
      { cursor: "page-3", delimiter: "/", limit: 4, prefix: parent },
    ])
  })

  it("resumes folded files-sdk listings within and across provider pages", async () => {
    const items = (keys: string[]) => keys.map(key => ({
      etag: "etag",
      key,
      lastModified: "2026-01-01T00:00:00.000Z",
      metadata: {},
      size: 5,
      contentType: "text/plain",
    }))
    const first = { cursor: "folders", items: items(["a/first.txt"]) }
    const folders = { cursor: "last", items: items(["a/nested/file.txt"]) }
    const last = { items: items(["a/second.txt", "a/third.txt"]) }
    filesSdkMock.list
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(folders)
      .mockResolvedValueOnce(last)
      .mockResolvedValueOnce(last)
    setBlobRuntimeConfig({ store: { bucket: "assets", driver: "s3" } })

    const firstPage = expectBlobSuccess(await blob.list({ folded: true, limit: 1, prefix: "a/" }))
    const secondPage = expectBlobSuccess(await blob.list({ cursor: firstPage.cursor, folded: true, limit: 1, prefix: "a/" }))
    const thirdPage = expectBlobSuccess(await blob.list({ cursor: secondPage.cursor, folded: true, limit: 1, prefix: "a/" }))

    expect(firstPage.blobs.map(blob => blob.pathname)).toEqual(["a/first.txt"])
    expect(secondPage.blobs.map(blob => blob.pathname)).toEqual(["a/second.txt"])
    expect(secondPage.folders).toEqual(["a/nested/"])
    expect(thirdPage.blobs.map(blob => blob.pathname)).toEqual(["a/third.txt"])
    expect(thirdPage).toMatchObject({ cursor: undefined, folders: [], hasMore: false })
    expect(filesSdkMock.list.mock.calls.map(([options]) => options)).toEqual([
      { cursor: undefined, limit: 1000, prefix: "a/" },
      { cursor: "folders", limit: 1000, prefix: "a/" },
      { cursor: "last", limit: 1000, prefix: "a/" },
      { cursor: "last", limit: 1000, prefix: "a/" },
    ])
  })

  it("rejects a repeated folded files-sdk cursor before requesting the page again", async () => {
    filesSdkMock.list
      .mockResolvedValueOnce({ cursor: "same", items: [] })
      .mockResolvedValueOnce({ cursor: "same", items: [] })
      .mockRejectedValueOnce(new Error("repeated-cursor sentinel"))
    const { createDriver } = await import("../src/drivers/s3.ts")
    const driver = createDriver({ bucket: "assets", driver: "s3" })

    await expect(driver.list({ folded: true })).rejects.toThrow("Blob provider listing returned a repeated pagination cursor.")
    expect(filesSdkMock.list).toHaveBeenCalledTimes(2)
  })

  it("rejects a repeated folded files-sdk cursor when the resumed page reaches the limit", async () => {
    const page = {
      cursor: "same",
      items: [{
        etag: "\"etag\"",
        key: "hello.txt",
        lastModified: "2026-01-01T00:00:00.000Z",
        metadata: {},
        size: 5,
        contentType: "text/plain",
      }],
    }
    filesSdkMock.list.mockResolvedValueOnce(page).mockResolvedValueOnce(page)
    const { createDriver } = await import("../src/drivers/s3.ts")
    const driver = createDriver({ bucket: "assets", driver: "s3" })
    const first = await driver.list({ folded: true, limit: 1 })

    await expect(driver.list({ cursor: first.cursor, folded: true, limit: 1 })).rejects.toThrow("Blob provider listing returned a repeated pagination cursor.")
    expect(filesSdkMock.list).toHaveBeenCalledTimes(2)
  })

  it("rejects folded files-sdk cycles across public pages", async () => {
    const item = { etag: "etag", key: "file.txt", lastModified: "2026-01-01T00:00:00.000Z", metadata: {}, size: 5, contentType: "text/plain" }
    filesSdkMock.list
      .mockResolvedValueOnce({ cursor: "A", items: [item] })
      .mockResolvedValueOnce({ cursor: "B", items: [item] })
      .mockResolvedValueOnce({ cursor: "A", items: [item] })
      .mockRejectedValueOnce(new Error("cycle sentinel"))
    const { createDriver } = await import("../src/drivers/s3.ts")
    const driver = createDriver({ bucket: "assets", driver: "s3" })

    const first = await driver.list({ folded: true, limit: 1 })
    const second = await driver.list({ cursor: first.cursor, folded: true, limit: 1 })
    await expect(driver.list({ cursor: second.cursor, folded: true, limit: 1 })).rejects.toThrow("Blob provider listing returned a repeated pagination cursor.")
    expect(filesSdkMock.list).toHaveBeenCalledTimes(3)
  })

  it("preserves cursor history while resuming inside a provider page", async () => {
    const item = { etag: "etag", key: "file.txt", lastModified: "2026-01-01T00:00:00.000Z", metadata: {}, size: 5, contentType: "text/plain" }
    filesSdkMock.list
      .mockResolvedValueOnce({ cursor: "A", items: [item] })
      .mockResolvedValueOnce({ cursor: "B", items: [item, item] })
      .mockResolvedValueOnce({ cursor: "B", items: [item, item] })
      .mockResolvedValueOnce({ cursor: "A", items: [item] })
    const { createDriver } = await import("../src/drivers/s3.ts")
    const driver = createDriver({ bucket: "assets", driver: "s3" })

    const first = await driver.list({ folded: true, limit: 1 })
    const second = await driver.list({ cursor: first.cursor, folded: true, limit: 1 })
    const third = await driver.list({ cursor: second.cursor, folded: true, limit: 1 })
    expect(third.hasMore).toBe(true)
    await expect(driver.list({ cursor: third.cursor, folded: true, limit: 1 })).rejects.toThrow("Blob provider listing returned a repeated pagination cursor.")
    expect(filesSdkMock.list).toHaveBeenCalledTimes(4)
  })

  const validFilesSdkCursor = Buffer.from(JSON.stringify({ index: 0 })).toString("base64url")
  it.each([
    ["invalid encoding", "!"],
    ["padded valid cursor", `${validFilesSdkCursor}==`],
    ["ignored punctuation", `${validFilesSdkCursor}?`],
    ["nonzero trailing bits", `${validFilesSdkCursor.slice(0, -1)}1`],
    ["invalid JSON", btoa("invalid JSON")],
    ["null", Buffer.from(JSON.stringify(null)).toString("base64url")],
    ["array", Buffer.from(JSON.stringify([])).toString("base64url")],
    ["missing index", Buffer.from(JSON.stringify({})).toString("base64url")],
    ["string index", Buffer.from(JSON.stringify({ index: "0" })).toString("base64url")],
    ["negative index", Buffer.from(JSON.stringify({ index: -1 })).toString("base64url")],
    ["fractional index", Buffer.from(JSON.stringify({ index: 0.5 })).toString("base64url")],
    ["invalid provider cursor history", Buffer.from(JSON.stringify({ index: 0, providerCursorHistory: [1] })).toString("base64url")],
    ["non-string provider cursor", Buffer.from(JSON.stringify({ index: 0, providerCursor: 1 })).toString("base64url")],
  ])("rejects malformed files-sdk cursor with %s before listing", async (_, cursor) => {
    const { createDriver } = await import("../src/drivers/s3.ts")
    const driver = createDriver({ bucket: "assets", driver: "s3" })

    await expect(driver.list({ cursor, folded: true })).rejects.toThrow()

    expect(filesSdkMock.list).not.toHaveBeenCalled()
  })

  it("rejects a files-sdk cursor index outside the fetched page", async () => {
    const page = {
      cursor: "next",
      items: [{
        etag: "etag",
        key: "first.txt",
        lastModified: "2026-01-01T00:00:00.000Z",
        metadata: {},
        size: 5,
        contentType: "text/plain",
      }],
    }
    filesSdkMock.list.mockResolvedValueOnce(page)
    const cursor = Buffer.from(JSON.stringify({ index: Number.MAX_SAFE_INTEGER })).toString("base64url")
    const { createDriver } = await import("../src/drivers/s3.ts")
    const driver = createDriver({ bucket: "assets", driver: "s3" })

    await expect(driver.list({ cursor, folded: true })).rejects.toMatchObject({ code: "BLOB_INVALID_CURSOR" })

    expect(filesSdkMock.list).toHaveBeenCalledOnce()
  })

  it("loads MinIO through its provider-specific driver import", async () => {
    process.env.MINIO_ROOT_PASSWORD = "password"
    process.env.MINIO_ROOT_USER = "minio"
    setBlobRuntimeConfig({
      store: {
        accessKeyId: "********",
        bucket: "assets",
        driver: "minio",
        endpoint: "http://minio:9000",
        forcePathStyle: true,
        region: "us-east-1",
        secretAccessKey: "********",
      },
    })

    const list = expectBlobSuccess(await blob.list())

    expect(filesSdkMock.minio).toHaveBeenCalledWith(expect.objectContaining({
      accessKeyId: "minio",
      bucket: "assets",
      driver: "minio",
      endpoint: "http://minio:9000",
      forcePathStyle: true,
      secretAccessKey: "password",
    }))
    expect(list.blobs).toEqual([
      expect.objectContaining({
        pathname: "notes/hello.txt",
      }),
    ])
  })

  it("decodes percent-encoded pathnames once before reaching drivers", async () => {
    const bucket = createMemoryBucket()
    setBlobRuntimeConfig({
      store: { binding: "BLOB", bucketName: "assets", driver: "cloudflare" },
    })
    setActiveCloudflareEnv({ BLOB: bucket })

    // Users pass URL-encoded pathnames; storage decodes exactly once.
    // Before the fix, the Cloudflare driver decoded again and "%25" → "%" → URIError on the next op.
    expectBlobSuccess(await blob.put("notes/100%25.txt", "value"))
    expectBlobSuccess(await blob.put("notes/h%C3%A9llo.txt", "unicode"))
    expectBlobSuccess(await blob.put("notes/space%20file.txt", "raw"))

    const list = expectBlobSuccess(await blob.list())
    const keys = list.blobs.map((b: { pathname: string }) => b.pathname).sort()
    expect(keys).toEqual([
      "notes/100%.txt",
      "notes/héllo.txt",
      "notes/space file.txt",
    ])

    expect(await expectBlobSuccess(await blob.get("notes/100%25.txt"))?.text()).toBe("value")
    expectBlobSuccess(await blob.delete("notes/h%C3%A9llo.txt"))
    expect(await blob.head("notes/h%C3%A9llo.txt")).toEqual([undefined, null])
  })

  it("passes decoded pathnames to the Vercel driver", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "secret-token"
    setBlobRuntimeConfig({
      store: { access: "public", driver: "vercel", token: "********" },
    })

    expectBlobSuccess(await blob.put("notes/100%25.txt", "value"))
    expectBlobSuccess(await blob.delete("notes/h%C3%A9llo.txt"))

    expect(vercelBlobMock.put).toHaveBeenCalledWith(
      "notes/100%.txt",
      "value",
      expect.anything(),
    )
    expect(vercelBlobMock.del).toHaveBeenCalledWith(
      ["notes/héllo.txt"],
      expect.anything(),
    )
  })

  it("accepts literal percent characters in blob pathnames", async () => {
    const bucket = createMemoryBucket()
    setBlobRuntimeConfig({
      store: { binding: "BLOB", bucketName: "assets", driver: "cloudflare" },
    })
    setActiveCloudflareEnv({ BLOB: bucket })

    expectBlobSuccess(await blob.put("notes/100%.txt", "value"))

    expect(await expectBlobSuccess(await blob.get("notes/100%.txt"))?.text()).toBe("value")
    expect(expectBlobSuccess(await blob.list()).blobs).toEqual([
      expect.objectContaining({
        pathname: "notes/100%.txt",
      }),
    ])
  })

  it("binds Blob access to the active Cloudflare request env", async () => {
    const config: ResolvedBlobModuleOptions = { store: { binding: "BLOB", bucketName: "assets", driver: "cloudflare" } }
    const env = { BLOB: createMemoryBucket() }
    await cloudflareRequest(config, env, async () => expectBlobSuccess(await blob.put("notes/worker.txt", "hello")))
    const list = await cloudflareRequest(config, env, async () => expectBlobSuccess(await blob.list()))

    expect(list).toMatchObject({
      blobs: [{
        pathname: "notes/worker.txt",
      }],
    })
  })

  it("uses the R2 binding without the HTTP credential env variables that the config names", async () => {
    // Test values only. The binding does not use the HTTP credentials, so the server can leave them out.
    const config = normalizeBlobOptions({ accessKeyId: "test-key", binding: "MEDIA", bucketName: "media", driver: "cloudflare", secretAccessKey: "test-secret" }, {
      env: { TEST_MEDIA_KEY: "test-key", TEST_MEDIA_SECRET: "test-secret" },
    })
    if (!config) throw new Error("Expected a store.")
    const env = { MEDIA: createMemoryBucket() }
    await cloudflareRequest(config, env, async () => expectBlobSuccess(await blob.put("notes/worker.txt", "hello")))
    expect(await cloudflareRequest(config, env, async () => expectBlobSuccess(await blob.list()))).toMatchObject({ blobs: [{ pathname: "notes/worker.txt" }] })
    expect(await cloudflareRequest(config, env, async () => blob.sign("notes/worker.txt", { expiresIn: 60, method: "GET" })))
      .toMatchObject([expect.objectContaining({ cause: expect.objectContaining({ code: "BLOB_R0044", message: expect.stringContaining("`TEST_MEDIA_KEY`") }) }), undefined])
    const signed = await cloudflareRequest(config, { ...env, R2_ACCOUNT_ID: "account", TEST_MEDIA_KEY: "worker-key", TEST_MEDIA_SECRET: "worker-secret" }, async () => expectBlobSuccess(await blob.sign("notes/worker.txt", { expiresIn: 60, method: "GET" })))
    expect(signed.url).toContain("worker-key")
  })

  it("rehydrates R2 HTTP fallback secrets from the Cloudflare request env", async () => {
    const config: ResolvedBlobModuleOptions = {
      store: {
        accountId: "********",
        accessKeyId: "********",
        binding: "BLOB",
        bucketName: "********",
        driver: "cloudflare",
        secretAccessKey: "********",
      },
    }

    await cloudflareRequest(config, {
      CLOUDFLARE_R2_ACCESS_KEY_ID: "worker-access-key",
      CLOUDFLARE_R2_SECRET_ACCESS_KEY: "worker-secret-key",
      R2_ACCOUNT_ID: "worker-account",
      R2_BUCKET_NAME: "worker-assets",
    }, async () => expectBlobSuccess(await blob.list()))

    expect(filesSdkMock.r2).toHaveBeenCalledWith(expect.objectContaining({
      accountId: "worker-account",
      accessKeyId: "worker-access-key",
      bucket: "worker-assets",
      secretAccessKey: "worker-secret-key",
    }))
  })

  it("keeps R2 HTTP fallback credentials isolated across request envs", async () => {
    const config: ResolvedBlobModuleOptions = {
      store: {
        accountId: "********",
        accessKeyId: "********",
        binding: "BLOB",
        bucketName: "********",
        driver: "cloudflare",
        secretAccessKey: "********",
      },
    }

    await cloudflareRequest(config, {
      CLOUDFLARE_R2_ACCESS_KEY_ID: "first-access-key",
      CLOUDFLARE_R2_SECRET_ACCESS_KEY: "first-secret-key",
      R2_ACCOUNT_ID: "first-account",
      R2_BUCKET_NAME: "first-assets",
    }, async () => expectBlobSuccess(await blob.list()))
    await cloudflareRequest(config, {
      CLOUDFLARE_R2_ACCESS_KEY_ID: "second-access-key",
      CLOUDFLARE_R2_SECRET_ACCESS_KEY: "second-secret-key",
      R2_ACCOUNT_ID: "second-account",
      R2_BUCKET_NAME: "second-assets",
    }, async () => expectBlobSuccess(await blob.list()))

    expect(filesSdkMock.r2).toHaveBeenNthCalledWith(1, expect.objectContaining({
      accountId: "first-account",
      accessKeyId: "first-access-key",
      bucket: "first-assets",
      secretAccessKey: "first-secret-key",
    }))
    expect(filesSdkMock.r2).toHaveBeenNthCalledWith(2, expect.objectContaining({
      accountId: "second-account",
      accessKeyId: "second-access-key",
      bucket: "second-assets",
      secretAccessKey: "second-secret-key",
    }))
  })

  it("keeps the Cloudflare binding available for deferred Blob tasks", async () => {
    const config: ResolvedBlobModuleOptions = { store: { binding: "BLOB", bucketName: "assets", driver: "cloudflare" } }
    const env = { BLOB: createMemoryBucket() }
    let deferred: Promise<void> | undefined
    await cloudflareRequest(config, env, async () => {
      deferred = (async () => {
        await Promise.resolve()
        expectBlobSuccess(await blob.put("notes/deferred.txt", "hello"))
      })()
    })

    await deferred
    const list = await cloudflareRequest(config, env, async () => expectBlobSuccess(await blob.list()))

    expect(list).toMatchObject({
      blobs: [{
        pathname: "notes/deferred.txt",
      }],
    })
  })

  it("keeps Cloudflare bindings isolated across overlapping requests", async () => {
    const config: ResolvedBlobModuleOptions = { store: { binding: "BLOB", bucketName: "assets", driver: "cloudflare" } }
    const envA = { BLOB: createMemoryBucket() }
    const envB = { BLOB: createMemoryBucket() }

    await Promise.all([
      cloudflareRequest(config, envA, async () => {
        await new Promise(resolve => setTimeout(resolve, 25))
        expectBlobSuccess(await blob.put("notes/slow.txt", "/slow"))
      }),
      cloudflareRequest(config, envB, async () => expectBlobSuccess(await blob.put("notes/fast.txt", "/fast"))),
    ])

    setActiveCloudflareEnv(envA)
    expect(await expectBlobSuccess(await blob.get("notes/slow.txt"))?.text()).toBe("/slow")
    expect(expectBlobSuccess(await blob.get("notes/fast.txt"))).toBeNull()

    setActiveCloudflareEnv(envB)
    expect(await expectBlobSuccess(await blob.get("notes/fast.txt"))?.text()).toBe("/fast")
    expect(expectBlobSuccess(await blob.get("notes/slow.txt"))).toBeNull()
  })

})

describe("blob runtime in vite dev", () => {
  async function localBase() {
    const base = await mkdtemp(join(tmpdir(), "vitehub-blob-dev-"))
    onTestFinished(() => rm(base, { force: true, recursive: true }))
    return base
  }

  it("keeps a Vercel Blob token in env on the local fs store", async () => {
    const base = await localBase()
    process.env.BLOB_READ_WRITE_TOKEN = "secret-token"
    setBlobRuntimeConfig(normalizeBlobOptions(undefined, { dev: true, env: { BLOB_FS_BASE: base, BLOB_READ_WRITE_TOKEN: "secret-token" } }))

    expectBlobSuccess(await blob.put("notes/hello.txt", "hello"))

    expect(await readFile(join(base, "notes/hello.txt"), "utf8")).toBe("hello")
    expect(vercelBlobMock.put).not.toHaveBeenCalled()
  })

  it("uses the real Vercel Blob store with remote: true and warns once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    process.env.BLOB_READ_WRITE_TOKEN = "secret-token"
    setBlobRuntimeConfig(normalizeBlobOptions({ remote: true }, { dev: true, env: { BLOB_READ_WRITE_TOKEN: "secret-token" } }))

    expectBlobSuccess(await blob.put("notes/hello.txt", "hello"))
    expectBlobSuccess(await blob.put("notes/again.txt", "again"))

    expect(vercelBlobMock.put).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls).toEqual([["[vitehub] Blob store \"default\" is remote: `vite dev` uses the real Vercel Blob store. Writes change real data."]])
  })

  it("uses the local fs store for the Cloudflare preset when the dev runner has no R2 binding", async () => {
    const base = await localBase()
    setBlobRuntimeConfig(normalizeBlobOptions(undefined, { dev: true, env: { BLOB_FS_BASE: base }, hosting: "cloudflare" }))

    expectBlobSuccess(await blob.put("notes/hello.txt", "hello"))
    expectBlobSuccess(await blob.copy("notes/hello.txt", "notes/copy.txt"))

    expect(await readFile(join(base, "notes/hello.txt"), "utf8")).toBe("hello")
    expect(await readFile(join(base, "notes/copy.txt"), "utf8")).toBe("hello")
    expect(filesSdkMock.r2).not.toHaveBeenCalled()
  })

  it("uses the local fs store for an explicit cloudflare store when the dev runner has no R2 binding", async () => {
    // quiver-airtable: `nuxt dev` on the Cloudflare host has no `TASK_ASSETS` binding, which only the build writes.
    const base = await localBase()
    setBlobRuntimeConfig(normalizeBlobOptions({ binding: "TASK_ASSETS", bucketName: "task-assets", driver: "cloudflare" }, { dev: true, env: { BLOB_FS_BASE: base }, hosting: "cloudflare" }))

    expectBlobSuccess(await blob.put("tasks/hello.txt", "hello"))

    expect(await expectBlobSuccess(await blob.get("tasks/hello.txt"))?.text()).toBe("hello")
    expect(await readFile(join(base, "tasks/hello.txt"), "utf8")).toBe("hello")
    expect(filesSdkMock.r2).not.toHaveBeenCalled()
  })

  it("uses the R2 binding of the dev runner for an explicit cloudflare store", async () => {
    const base = await localBase()
    setActiveCloudflareEnv({ TASK_ASSETS: createMemoryBucket() })
    setBlobRuntimeConfig(normalizeBlobOptions({ binding: "TASK_ASSETS", driver: "cloudflare" }, { dev: true, env: { BLOB_FS_BASE: base }, hosting: "cloudflare" }))

    expectBlobSuccess(await blob.put("tasks/hello.txt", "hello"))

    expect(await expectBlobSuccess(await blob.get("tasks/hello.txt"))?.text()).toBe("hello")
    expect(existsSync(join(base, "tasks/hello.txt"))).toBe(false)
  })

  it("enforces the R2 key limit on the local filesystem fallback", async () => {
    const base = await localBase()
    setBlobRuntimeConfig(normalizeBlobOptions({ binding: "TASK_ASSETS", driver: "cloudflare" }, { dev: true, env: { BLOB_FS_BASE: base }, hosting: "cloudflare" }))
    const pathname = Array(6).fill("x".repeat(180)).join("/")

    const [error] = await blob.put(pathname, "hello")

    expect(error?.code).toBe("BLOB_PATHNAME_TOO_LONG")
    expect(existsSync(join(base, pathname))).toBe(false)
  })

  it("uses the R2 binding of the dev runner for the Cloudflare preset", async () => {
    const base = await localBase()
    const bucket = createMemoryBucket()
    setActiveCloudflareEnv({ BLOB: bucket })
    setBlobRuntimeConfig(normalizeBlobOptions(undefined, { dev: true, env: { BLOB_FS_BASE: base }, hosting: "cloudflare" }))

    expectBlobSuccess(await blob.put("notes/hello.txt", "hello", { contentType: "text/markdown" }))
    expect(expectBlobSuccess(await blob.copy("notes/hello.txt", "notes/copy.txt"))).toMatchObject({ contentType: "text/markdown", pathname: "notes/copy.txt" })

    expect(await expectBlobSuccess(await blob.get("notes/hello.txt"))?.text()).toBe("hello")
    expect(await expectBlobSuccess(await blob.get("notes/copy.txt"))?.text()).toBe("hello")
    expect(existsSync(join(base, "notes/hello.txt"))).toBe(false)
  })

  it("uses the R2 API instead of the local binding with remote: true", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    process.env.CLOUDFLARE_R2_ACCOUNT_ID = "account"
    process.env.CLOUDFLARE_R2_ACCESS_KEY_ID = "access-key"
    process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY = "secret-key"
    setActiveCloudflareEnv({ BLOB: createMemoryBucket() })
    setBlobRuntimeConfig(normalizeBlobOptions({ bucketName: "assets", remote: true }, { dev: true, hosting: "cloudflare" }))

    expectBlobSuccess(await blob.list())

    expect(filesSdkMock.r2).toHaveBeenCalledWith(expect.objectContaining({ bucket: "assets" }))
  })
})

describe("ensureBlob", () => {
  it("accepts valid content", () => {
    expect(() => ensureBlob(new Blob(["hello"], { type: "text/plain" }), {
      maxSize: "1KB",
      types: ["text"],
    })).not.toThrow()
  })

  it("rejects invalid types", () => {
    expect(() => ensureBlob(new Blob(["hello"], { type: "text/plain" }), {
      types: ["image"],
    })).toThrow("File type is invalid")
  })

  it("accepts a type that a browser opens as a page only when the app lists it exactly", () => {
    const svg = new Blob(["content"], { type: "image/svg+xml" })
    expect(() => ensureBlob(svg, { types: ["image"] })).toThrow("File type is invalid, must be: image")
    expect(() => ensureBlob(svg, { types: ["image/svg+xml"] })).not.toThrow()
    expect(() => ensureBlob(new Blob(["content"], { type: "image/png" }), { types: ["image"] })).not.toThrow()
    for (const type of ["image/png,image/svg+xml", "image/png, text/html", "image/png,multipart/mixed;boundary=b"]) {
      expect(() => ensureBlob(new Blob(["content"], { type }), { types: ["image"] })).toThrow("File type is invalid, must be: image")
    }
    for (const type of ["text/html", "text/html;charset=utf-8", "text/xml", "text/html extra"]) {
      expect(() => ensureBlob(new Blob(["content"], { type }), { types: ["text"] })).toThrow("File type is invalid, must be: text")
    }
    expect(() => ensureBlob(new Blob(["content"], { type: "text/html" }), { types: ["text/html"] })).not.toThrow()
  })

  it("rejects fractional max sizes instead of truncating them", () => {
    const options = { maxSize: "1.5KB" as BlobEnsureOptions["maxSize"] }

    expect(() => ensureBlob(new Blob([]), options)).toThrow("Invalid file size format: 1.5KB")
  })
})

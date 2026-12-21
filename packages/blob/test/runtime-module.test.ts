import { mkdir, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { execFile } from "node:child_process"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { BlobNotFoundError, BlobStoreNotFoundError } from "@vercel/blob"
import { build as bundle } from "esbuild"
import { S3Client } from "@aws-sdk/client-s3"
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { normalizeBlobOptions } from "../src/config.ts"
import { createBundledVercelBlobDriver, createDriver as createInternalVercelBlobDriver } from "../src/drivers/vercel-bundled.ts"
import { renderBlobRuntimeModule } from "../src/internal/nitro-runtime.ts"
import { createBlobStorage } from "../src/storage.ts"
import { tempRoot } from "./support/temp-root.ts"

import type { BlobOptions, BlobStorage, ResolvedBlobModuleOptions } from "../src/types.ts"

const execFileAsync = promisify(execFile)
const playgroundDir = resolve(import.meta.dirname, "../../../playground/vite")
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
  list: vi.fn(async () => ({
    items: [],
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
vi.mock("@vercel/blob", async importOriginal => {
  const actual = await importOriginal<typeof import("@vercel/blob")>()
  return { ...vercelBlobMock, BlobNotFoundError: actual.BlobNotFoundError, BlobStoreNotFoundError: actual.BlobStoreNotFoundError }
})

vi.mock("files-sdk", () => ({
  Files: class {
    adapter: { options?: { access?: "private" | "public", token?: string }, provider?: string }

    constructor(options: { adapter?: { options?: { access?: "private" | "public", token?: string }, provider?: string } } = {}) {
      this.adapter = options.adapter || {}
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
      return `https://blob.example/${pathname}`
    }
  },
}))

vi.mock("files-sdk/vercel-blob", () => ({
  vercelBlob: (options: unknown) => ({ options, provider: "vercel-blob" }),
}))

async function createWorkspaceTempDir(prefix: string) {
  const baseDir = join(playgroundDir, ".vitest-tmp")
  await mkdir(baseDir, { recursive: true })
  return tempRoot(prefix, baseDir)
}

function resolveBlob(blob: BlobOptions, options?: Parameters<typeof normalizeBlobOptions>[1]): ResolvedBlobModuleOptions {
  const resolved = normalizeBlobOptions(blob, options)
  if (!resolved) throw new Error("Blob config must resolve to a store.")
  return resolved
}

async function writeRuntimeModule(
  rootDir: string,
  resolved: ResolvedBlobModuleOptions,
  options: { extra?: string, file?: string, host?: Parameters<typeof renderBlobRuntimeModule>[2] } = {},
) {
  const file = join(rootDir, options.file ?? "runtime.mjs")
  await mkdir(resolve(file, ".."), { recursive: true })
  const source = renderBlobRuntimeModule(file, resolved, options.host)
  await writeFile(file, options.extra ? `${source}\n${options.extra}\n` : source, "utf8")
  return file
}

async function importRuntimeModule<T = { blob: BlobStorage }>(file: string, cacheBust = false) {
  const href = pathToFileURL(file).href
  return await import(cacheBust ? `${href}?t=${Date.now()}` : href) as T
}

function stubVercelBlobApi() {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url)
    const pathname = url.searchParams.get("pathname") || "unknown"
    const blobUrl = `https://store.public.blob.vercel-storage.com/${pathname}`
    return Response.json({
      contentDisposition: "inline",
      contentType: "text/plain",
      downloadUrl: `${blobUrl}?download=1`,
      etag: '"etag"',
      pathname,
      url: blobUrl,
    })
  })
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

const testCredentialEnv = {
  TEST_ASSETS_BLOB_TOKEN: "assets-token",
  TEST_DEFAULT_BLOB_TOKEN: "default-token",
  TEST_R2_ACCESS_KEY_ID: "access-key",
  TEST_R2_SECRET_ACCESS_KEY: "secret-key",
}

afterEach(() => {
  delete process.env.BLOB_READ_WRITE_TOKEN
  delete process.env.MINIO_ACCESS_KEY_ID
  delete process.env.MINIO_ROOT_PASSWORD
  delete process.env.MINIO_ROOT_USER
  delete process.env.MINIO_SECRET_ACCESS_KEY
  for (const name of Object.keys(testCredentialEnv)) delete process.env[name]
  vercelBlobMock.del.mockClear()
  vercelBlobMock.get.mockClear()
  vercelBlobMock.head.mockClear()
  vercelBlobMock.list.mockClear()
  vercelBlobMock.put.mockClear()
  vi.unstubAllGlobals()
})

describe("Blob Nitro runtime module", () => {
  it.each(["lazy", "eager"])("uses native and HTTP R2 per development store when only one is remote (%s)", async (kind) => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-remote-r2-")
    Object.assign(process.env, testCredentialEnv)
    const resolved = resolveBlob({
      stores: {
        default: { binding: "BLOB", bucketName: "local-assets", driver: "cloudflare" },
        remote: {
          accountId: "account",
          accessKeyId: "access-key",
          binding: "REMOTE_BLOB",
          bucketName: "assets",
          driver: "cloudflare",
          publicBaseUrl: "https://assets.example.test",
          remote: true,
          secretAccessKey: "secret-key",
        },
      },
    }, { dev: true })
    const localList = vi.fn(async () => ({ objects: [], truncated: false }))
    const localPut = vi.fn(async () => ({ key: "local.txt", size: 5 }))
    vi.stubGlobal("BLOB", { list: localList, put: localPut })
    const list = vi.fn()
    const put = vi.fn()
    vi.stubGlobal("REMOTE_BLOB", { list, put })
    const send = vi.spyOn(S3Client.prototype, "send").mockImplementation(async () => ({ Contents: [], ETag: '"etag"', IsTruncated: false }))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    onTestFinished(() => {
      send.mockRestore()
      warn.mockRestore()
    })
    const file = await writeRuntimeModule(rootDir, resolved, { extra: "export { createGeneratedBlobStorage }", host: "cloudflare" })
    const runtime = await importRuntimeModule<{ blob: BlobStorage, createGeneratedBlobStorage: () => BlobStorage }>(file)
    const storage = kind === "lazy" ? runtime.blob : runtime.createGeneratedBlobStorage()

    expect(storage.capabilities.signPut).toBe(false)
    expect(await storage.list()).toMatchObject([undefined, { cursor: null, folders: [], items: [] }])
    expect(storage.capabilities.signPut).toBe(false)
    expect(await storage.put("local.txt", "hello")).toMatchObject([undefined, { pathname: "local.txt", size: 5 }])
    expect(localList).toHaveBeenCalledOnce()
    expect(localPut).toHaveBeenCalledWith("local.txt", "hello", expect.any(Object))
    expect(send).not.toHaveBeenCalled()

    const remote = storage.store("remote")
    expect(await remote.list()).toMatchObject([undefined, { cursor: null, folders: [], items: [] }])
    expect((await remote.put("remote.txt", "hello"))[0]).toBeUndefined()
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ input: expect.objectContaining({ Bucket: "assets", Key: "remote.txt" }) }), undefined)
    expect(list).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })

  it("uses the R2 binding in generated output without the HTTP credential env variables that the config names", async () => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-r2-binding-secrets-")
    const resolved = resolveBlob({ accessKeyId: "test-key", binding: "MEDIA", bucketName: "media", driver: "cloudflare", secretAccessKey: "test-secret" }, {
      env: { TEST_MEDIA_KEY: "test-key", TEST_MEDIA_SECRET: "test-secret" },
    })
    const list = vi.fn(async () => ({ objects: [], truncated: false }))
    vi.stubGlobal("MEDIA", { list })
    const file = await writeRuntimeModule(rootDir, resolved, { host: "cloudflare" })
    expect(await readFile(file, "utf8")).not.toMatch(/test-key|test-secret/)
    const runtime = await importRuntimeModule(file)

    expect(await runtime.blob.list()).toMatchObject([undefined, { cursor: null, folders: [], items: [] }])
    expect(list).toHaveBeenCalledOnce()
  })

  it.each(["private", "public"] as const)("writes and reads a Vercel object with the %s access of its store", async (objectAccess) => {
    const pathname = "images/private.txt"
    const canonicalUrl = `https://store.${objectAccess}.blob.vercel-storage.com/${pathname}`
    vercelBlobMock.head.mockResolvedValueOnce({
      pathname,
      size: 5,
      uploadedAt: new Date("2026-01-01T00:00:00.000Z"),
      url: canonicalUrl,
    })
    const anonymousFetch = vi.fn(async () => new Response(null, {
      status: 403,
      statusText: "Forbidden",
    }))
    vi.stubGlobal("fetch", anonymousFetch)
    const driver = createInternalVercelBlobDriver({
      access: objectAccess,
      driver: "vercel",
      token: "vercel_blob_rw_test",
    })

    await driver.put(pathname, "value")
    const value = await driver.getArrayBuffer(pathname)
    expect(new TextDecoder().decode(value || undefined)).toBe("value")
    expect(vercelBlobMock.put).toHaveBeenCalledWith(pathname, "value", expect.objectContaining({ access: objectAccess }))
    expect(vercelBlobMock.get).toHaveBeenCalledWith(canonicalUrl, expect.objectContaining({
      access: objectAccess,
      token: "vercel_blob_rw_test",
    }))
    expect(anonymousFetch).not.toHaveBeenCalled()
  })

  it("maps Vercel missing-object errors to Blob misses", async () => {
    vercelBlobMock.head.mockRejectedValueOnce(new BlobNotFoundError())
    const driver = createBundledVercelBlobDriver({
      access: "private",
      driver: "vercel",
      token: "vercel_blob_rw_test",
    })

    await expect(driver.head("missing.txt")).resolves.toBeNull()

    const missingStore = new BlobStoreNotFoundError()
    vercelBlobMock.head.mockRejectedValueOnce(missingStore)
    await expect(driver.head("missing.txt")).rejects.toBe(missingStore)
  })

  it("rejects custom metadata that Vercel Blob cannot persist", async () => {
    const driver = createBundledVercelBlobDriver({
      access: "private",
      driver: "vercel",
      token: "vercel_blob_rw_test",
    })

    const [error] = await createBlobStorage(driver).put("metadata.txt", "value", {
      metadata: { owner: "vitehub" },
    })
    expect(error).toMatchObject({ code: "BLOB_OPERATION_UNSUPPORTED", data: { driver: "vercel", operation: "metadata" } })
    expect(vercelBlobMock.put).not.toHaveBeenCalled()
  })

  it("loads the fs driver from bundled SSR output", async () => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-vite-bundled-fs-")
    const entryFile = join(rootDir, "entry.ts")
    const bundleFile = join(rootDir, "server.mjs")

    await writeFile(entryFile, [
      `import { blob } from ${JSON.stringify(resolve(import.meta.dirname, "../src/index.ts"))}`,
      "const [putError] = await blob.put('proof.txt', 'ok')",
      "if (putError) throw putError",
      "const [getError, object] = await blob.get('proof.txt')",
      "if (getError) throw getError",
      "console.log(await object?.text())",
      "",
    ].join("\n"), "utf8")

    await bundle({
      bundle: true,
      entryPoints: [entryFile],
      format: "esm",
      logLevel: "silent",
      outfile: bundleFile,
      platform: "node",
      target: "es2022",
    })

    const { stdout } = await execFileAsync(process.execPath, [bundleFile], { cwd: rootDir })
    expect(stdout.trim()).toBe("ok")
  })

  it("statically reaches only the native Cloudflare R2 driver from bundled SSR output", async () => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-vite-bundled-r2-")
    const entryFile = join(rootDir, "entry.ts")
    const bundleFile = join(rootDir, "worker.mjs")

    await writeFile(entryFile, [
      `import { blob } from ${JSON.stringify(resolve(import.meta.dirname, "../src/index.ts"))}`,
      `import { setBlobRuntimeConfig } from ${JSON.stringify(resolve(import.meta.dirname, "../src/runtime/state.ts"))}`,
      "setBlobRuntimeConfig({ store: { binding: 'BLOB', driver: 'cloudflare' } })",
      "const [error] = await blob.put('proof.txt', 'ok')",
      "if (error) throw error",
      "",
    ].join("\n"), "utf8")

    await bundle({
      bundle: true,
      entryPoints: [entryFile],
      external: ["node:async_hooks"],
      format: "esm",
      logLevel: "silent",
      outfile: bundleFile,
      platform: "neutral",
      target: "es2022",
    })

    const bundled = await readFile(bundleFile, "utf8")
    expect(bundled).not.toContain("@vite-hub/blob/drivers/cloudflare")
    expect(bundled).toContain("config.driver === \"cloudflare\"")
    expect(bundled).toContain("R2 binding")
    expect(bundled).not.toContain("files-sdk")
    expect(bundled).not.toContain("@aws-sdk/")
  })

  it("rehydrates masked Vercel tokens from generated runtime output", { timeout: 30_000 }, async () => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-vite-vercel-runtime-")
    const file = await writeRuntimeModule(rootDir, resolveBlob({}, { hosting: "vercel" }), { file: ".vitehub/blob/vercel-runtime.mjs", host: "vercel" })

    process.env.BLOB_READ_WRITE_TOKEN = "secret-token"
    const fetchMock = stubVercelBlobApi()
    const runtimeModule = await importRuntimeModule(file, true)

    const [error] = await runtimeModule.blob.put("notes/generated.txt", "hello")
    expect(error).toBeUndefined()

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("pathname=notes%2Fgenerated.txt"),
      expect.objectContaining({ method: "PUT" }),
    )

    const [, init] = fetchMock.mock.lastCall!
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer secret-token")
  })

  it("selects named stores from generated runtime output", { timeout: 30_000 }, async () => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-vite-named-runtime-")
    Object.assign(process.env, testCredentialEnv)

    const file = await writeRuntimeModule(rootDir, resolveBlob({
      serve: { access: "public", route: "/", store: "assets" },
      stores: {
        assets: { access: "public", driver: "vercel", token: "assets-token" },
        default: { access: "public", driver: "vercel", token: "default-token" },
      },
    }, { hosting: "vercel" }), { file: ".vitehub/blob/vercel-runtime.mjs", host: "vercel" })

    const fetchMock = stubVercelBlobApi()
    const runtimeModule = await importRuntimeModule(file, true)

    const [error, object] = await runtimeModule.blob.store("assets").put("notes/assets.txt", "hello")
    expect(error).toBeUndefined()
    expect(object).toMatchObject({ url: "/notes/assets.txt" })

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("pathname=notes%2Fassets.txt"),
      expect.objectContaining({ method: "PUT" }),
    )

    await expect(runtimeModule.blob.store("missing").put("notes/missing.txt", "hello")).rejects.toMatchObject({
      code: "BLOB_STORE_NOT_FOUND",
      message: "Blob store \"missing\" was not found. Stores: \"default\", \"assets\".",
    })

    fetchMock.mockClear()
    await expect(runtimeModule.blob.store("constructor").put("notes/constructor.txt", "hello")).rejects.toMatchObject({
      code: "BLOB_STORE_NOT_FOUND",
      message: "Blob store \"constructor\" was not found. Stores: \"default\", \"assets\".",
    })
    expect(fetchMock).not.toHaveBeenCalled()

    const runtimeContents = await readFile(file, "utf8")
    expect(runtimeContents).toContain("resolveRuntimeVercelBlobStore(resolveRuntimeBlobSecrets(store, blobRuntimeEnv()), process.env)")
    expect(runtimeContents).not.toMatch(/assets-token|default-token/)
  })

  it.each(["default", "assets"])("enforces bounded reads in the generated %s store", async (name) => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-bounded-runtime-")
    const resolved = resolveBlob({
      stores: {
        default: { base: join(rootDir, "default"), driver: "fs" },
        assets: { base: join(rootDir, "assets"), driver: "fs" },
      },
    })
    const { blob } = await importRuntimeModule(await writeRuntimeModule(rootDir, resolved))
    const storage = name === "default" ? blob : blob.store(name)
    expect(await storage.put("proof.txt", "hello")).toMatchObject([undefined, { size: 5 }])

    expect(await storage.get("proof.txt", { maxBytes: 4 })).toEqual([
      expect.objectContaining({ code: "BLOB_READ_TOO_LARGE" }),
      undefined,
    ])
    const [error, result] = await storage.get("proof.txt", { maxBytes: 5 })
    expect(error).toBeUndefined()
    expect(await result?.text()).toBe("hello")
  })

  it.each(["lazy", "eager"] as const)("applies read mode to %s generated handles", { timeout: 30_000 }, async (kind) => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-read-mode-runtime-")
    Object.assign(process.env, testCredentialEnv)
    const resolved = resolveBlob({
      serve: { access: "public", route: "/reports", store: "reports" },
      stores: {
        default: { base: join(rootDir, "default"), driver: "fs" },
        reports: { base: join(rootDir, "reports"), driver: "fs" },
        signed: {
          accountId: "account",
          accessKeyId: "access-key",
          binding: "BLOB",
          bucketName: "reports",
          driver: "cloudflare",
          secretAccessKey: "secret-key",
        },
      },
    })
    const file = await writeRuntimeModule(rootDir, resolved, { extra: "export { createGeneratedBlobStorage }", host: "cloudflare" })
    const runtimeModule = await importRuntimeModule<{ blob: BlobStorage, createGeneratedBlobStorage: () => BlobStorage }>(file)
    const storage = kind === "lazy" ? runtimeModule.blob : runtimeModule.createGeneratedBlobStorage()

    expect((await storage.store("reports").put("q1.txt", "revenue"))[0]).toBeUndefined()
    expect((await storage.store("default", { mode: "write" }).put("q1.txt", "default"))[0]).toBeUndefined()
    const [copyError, copied] = await storage.store("reports").copy("q1.txt", "archive/q1.txt")
    expect(copyError).toBeUndefined()
    expect(copied).toMatchObject({ pathname: "archive/q1.txt", size: 7, url: "/reports/archive/q1.txt" })
    expect((await storage.store("reports").copy("q1.txt", "archive/q1.txt"))[0]?.code).toBe("BLOB_CONFLICT")
    const reader = storage.store("reports", { mode: "read" })
    expect(storage.capabilities.multipart).toBe(true)
    expect(storage.store("reports").capabilities.multipart).toBe(true)
    expect(reader.capabilities.multipart).toBe(true)
    expect(Object.keys(reader).sort()).toEqual(["capabilities", "get", "head", "list", "media", "serve", "sign", "stream", "url"])
    expect(Object.keys(reader.media).sort()).toEqual(["get", "list", "variants"])
    const [getError, object] = await reader.get("q1.txt")
    expect(getError).toBeUndefined()
    expect(await object?.text()).toBe("revenue")
    const [streamError, stream] = await reader.stream("q1.txt", { range: { offset: 1, length: 3 } })
    expect(streamError).toBeUndefined()
    expect(await new Response(stream?.body).text()).toBe("eve")
    expect(await reader.url("q1.txt")).toEqual([undefined, "/reports/q1.txt"])
    expect(await storage.url("q1.txt")).toEqual([undefined, null])
    expect((await reader.head("q1.txt"))[1]).toMatchObject({ pathname: "q1.txt", size: 7, url: "/reports/q1.txt" })
    expect((await reader.list())[1]?.items.map(item => item.pathname)).toEqual(["archive/q1.txt", "q1.txt"])
    expect((await reader.media.get("q1.txt"))[1]).toMatchObject({ pathname: "q1.txt" })
    const [, defaultObject] = await storage.store("default", { mode: "read" }).get("q1.txt")
    expect(await defaultObject?.text()).toBe("default")

    const signedReader = storage.store("signed", { mode: "read" })
    const [signError, signed] = await signedReader.sign("q1.txt", { expiresIn: 60, method: "GET" })
    expect(signError).toBeUndefined()
    expect(signed).toMatchObject({ method: "GET", url: expect.stringContaining("X-Amz-Signature=") })
    expect((await Reflect.apply(signedReader.sign, signedReader, ["q1.txt", { expiresIn: 60, method: "PUT" }]))[0]).toMatchObject({ code: "BLOB_STORE_READ_ONLY" })
    expect(() => Reflect.apply(storage.store, storage, ["reports", { mode: "readonly" }])).toThrow(expect.objectContaining({ code: "BLOB_STORE_MODE_INVALID" }))
    expect(typeof storage.store("reports").put).toBe("function")
  })

  it("exposes media records on the generated default and named stores", { timeout: 30_000 }, async () => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-vite-media-runtime-")
    const resolved = resolveBlob({
      serve: { access: "public", route: "/media", store: "default" },
      stores: {
        archive: { base: join(rootDir, "archive"), driver: "fs" },
        default: { base: join(rootDir, "default"), driver: "fs" },
      },
    })
    const runtimeModule = await importRuntimeModule(await writeRuntimeModule(rootDir, resolved, { file: ".vitehub/blob/runtime.mjs" }), true)
    const svg = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"40\" height=\"20\"></svg>"

    const [putError, record] = await runtimeModule.blob.media.put("posts/cover.svg", svg, { alt: "Cover" })
    expect(putError).toBeUndefined()
    expect(record).toMatchObject({ alt: "Cover", height: 20, pathname: "posts/cover.svg", url: "/media/posts/cover.svg", width: 40 })
    const [getError, stored] = await runtimeModule.blob.media.get("posts/cover.svg")
    expect(getError).toBeUndefined()
    expect(stored).toMatchObject({ alt: "Cover", pathname: "posts/cover.svg" })

    const [archiveError, archived] = await runtimeModule.blob.store("archive").media.put("cover.svg", svg)
    expect(archiveError).toBeUndefined()
    expect(archived).toMatchObject({ pathname: "cover.svg", width: 40 })
    expect(archived?.url).toBeUndefined()
  })

  it("checks the filesystem roots of generated stores", async () => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-health-")
    const broken = join(rootDir, "archive")
    const resolved = resolveBlob({
      stores: {
        archive: { base: broken, driver: "fs" },
        default: { base: join(rootDir, "default"), driver: "fs" },
      },
    })
    const runtime = await writeRuntimeModule(rootDir, resolved)
    await writeFile(broken, "not a directory")

    const storage = new URL("../dist/runtime/storage.js", import.meta.url).href
    await execFileAsync(process.execPath, ["--input-type=module", "--eval", `
      import ${JSON.stringify(pathToFileURL(runtime).href)}
      import { rejects } from 'node:assert/strict'
      import { checkBlobStoreHealth } from ${JSON.stringify(storage)}
      await checkBlobStoreHealth('default')
      await rejects(() => checkBlobStoreHealth('archive'), { code: 'ENOTDIR' })
    `])
  })

  it("generates Netlify Blobs driver reachability for selected stores", { timeout: 30_000 }, async () => {
    const rootDir = await createWorkspaceTempDir("vitehub-blob-vite-netlify-runtime-")
    const file = await writeRuntimeModule(rootDir, resolveBlob({}, { hosting: "netlify" }), { file: ".vitehub/blob/vercel-runtime.mjs", host: "vercel" })

    const runtimeContents = await readFile(file, "utf8")
    expect(runtimeContents).toContain("drivers/netlify-blobs")
    expect(runtimeContents).toContain("\"driver\": \"netlify-blobs\"")
    expect(runtimeContents).toContain("\"name\": \"vitehub-blob\"")
  })

  it("generates MinIO driver reachability for selected stores", { timeout: 30_000 }, async () => {
    let authorization: string | undefined
    const server = createServer((request, response) => {
      authorization = request.headers.authorization
      response.writeHead(200, { etag: '"etag"' })
      response.end()
    })
    onTestFinished(() => new Promise<void>(resolve => server.close(() => resolve())))
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(0, "127.0.0.1", resolve)
    })
    const address = server.address() as AddressInfo | null
    if (!address) throw new Error("Missing MinIO test server address.")
    const endpoint = `http://127.0.0.1:${address.port}`

    const rootDir = await createWorkspaceTempDir("vitehub-blob-vite-minio-runtime-")
    const blobConfig = resolveBlob({ driver: "minio" }, {
      env: {
        BLOB_BUCKET_NAME: "assets",
        MINIO_ENDPOINT: endpoint,
        MINIO_ROOT_PASSWORD: "build-password",
        MINIO_ROOT_USER: "build-user",
      },
    })
    const file = await writeRuntimeModule(rootDir, blobConfig, { file: ".vitehub/blob/vercel-runtime.mjs", host: "vercel" })

    process.env.MINIO_ROOT_PASSWORD = "runtime-password"
    process.env.MINIO_ROOT_USER = "runtime-user"
    const runtimeModule = await importRuntimeModule(file, true)
    const [error] = await runtimeModule.blob.put("notes/generated.txt", "hello")
    expect(error).toBeUndefined()

    const runtimeContents = await readFile(file, "utf8")

    expect(runtimeContents).toContain("drivers/minio")
    expect(runtimeContents).toContain("\"driver\": \"minio\"")
    expect(runtimeContents).toContain(`"endpoint": "${endpoint}"`)
    expect(runtimeContents).toContain("\"accessKeyId\": \"********\"")
    expect(runtimeContents).toContain("\"secretAccessKey\": \"********\"")
    expect(runtimeContents).not.toContain("build-user")
    expect(runtimeContents).not.toContain("build-password")
    expect(authorization).toContain("Credential=runtime-user/")
    expect(runtimeContents).not.toContain("drivers/s3")
  })
})

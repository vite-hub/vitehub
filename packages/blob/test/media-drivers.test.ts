import { BlobNotFoundError } from "@vercel/blob"
import sharp from "sharp"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createDriver as createR2Driver } from "../src/drivers/cloudflare-native.ts"
import { createBundledVercelBlobDriver } from "../src/drivers/vercel-bundled.ts"
import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "../src/runtime/state.ts"
import { createBlobStorage } from "../src/storage.ts"
import { ok } from "./support/storage.ts"

const vercel = vi.hoisted(() => {
  const objects = new Map<string, { access?: unknown, body: Uint8Array<ArrayBuffer>, contentType?: string, etag: string, uploadedAt: Date }>()
  const staleReads = new Map<string, Uint8Array<ArrayBuffer>>()
  let version = 0
  const toPathname = (value: string) => value.startsWith("https://") ? decodeURIComponent(new URL(value).pathname.slice(1)) : value
  const describe = (pathname: string) => {
    const object = objects.get(pathname)!
    const access = object.access === "private" ? "private" : "public"
    return { contentType: object.contentType, etag: object.etag, pathname, size: object.body.byteLength, uploadedAt: object.uploadedAt, url: `https://store.${access}.blob.vercel-storage.com/${encodeURI(pathname)}` }
  }
  const missing = () => new BlobNotFoundError()
  return {
    calls: [] as Array<Record<string, unknown>>,
    objects,
    staleReads,
    resetVersion() {
      version = 0
    },
    module: {
      async copy(from: string, to: string, options: Record<string, unknown>) {
        const source = objects.get(toPathname(from))
        if (!source) throw missing()
        if (options.allowOverwrite === false && objects.has(to)) throw new Error("Vercel Blob: This blob already exists")
        objects.set(to, { access: options.access, body: source.body, contentType: options.contentType as string | undefined, etag: `"v${++version}"`, uploadedAt: new Date() })
        return describe(to)
      },
      async del(pathnames: string | string[]) {
        for (const pathname of [pathnames].flat()) objects.delete(toPathname(pathname))
      },
      async get(url: string, options: { useCache?: boolean }) {
        const pathname = toPathname(url)
        const object = objects.get(pathname)
        if (!object) throw missing()
        const uncached = object.access === "private" ? options.useCache === false : url.startsWith("https://") && new URL(url).searchParams.has("vitehubCacheBust")
        const bytes = (uncached ? undefined : staleReads.get(pathname)) ?? object.body
        return { blob: describe(pathname), stream: new Blob([bytes]).stream() }
      },
      async head(value: string) {
        const pathname = toPathname(value)
        if (!objects.has(pathname)) throw missing()
        return describe(pathname)
      },
      async list(options: { cursor?: string, limit?: number, mode?: string, prefix?: string }) {
        const prefix = options.prefix ?? ""
        const keys = [...objects.keys()].filter(key => key.startsWith(prefix)).sort()
        if (options.mode !== "folded") return { blobs: keys.map(describe), hasMore: false }
        const folders = new Set<string>()
        const blobs = []
        for (const key of keys) {
          const slash = key.indexOf("/", prefix.length)
          if (slash >= 0) folders.add(key.slice(0, slash + 1))
          else blobs.push(describe(key))
        }
        return { blobs, folders: [...folders], hasMore: false }
      },
      async put(pathname: string, body: unknown, options: Record<string, unknown>) {
        vercel.calls.push({ pathname, ...options })
        if (options.allowOverwrite === false && objects.has(pathname)) throw new Error("Vercel Blob: This blob already exists")
        const bytes = new Uint8Array(await new Response(body as ConstructorParameters<typeof Response>[0]).arrayBuffer())
        objects.set(pathname, { access: options.access, body: bytes, contentType: options.contentType as string | undefined, etag: `"v${++version}"`, uploadedAt: new Date() })
        return describe(pathname)
      },
    },
  }
})

vi.mock("@vercel/blob", async importOriginal => ({ ...await importOriginal<typeof import("@vercel/blob")>(), ...vercel.module }))

function photo(width: number, height: number) {
  return sharp({ create: { background: { alpha: 1, b: 40, g: 120, r: 200 }, channels: 3, height, width } }).jpeg().toBuffer()
}

function request() {
  return new Request("https://example.test/photo")
}

describe("media on Vercel Blob", () => {
  beforeEach(() => {
    vercel.objects.clear()
    vercel.calls.length = 0
    vercel.staleReads.clear()
    vercel.resetVersion()
  })

  it.each(["private", "public"] as const)("updates fresh hash memberships on a %s store", async (access) => {
    const storage = createBlobStorage(createBundledVercelBlobDriver({ access, driver: "vercel", token: "token" }), "default", { images: false })
    ok(await storage.media.put("a.txt", "old"))
    const recordPath = "_vitehub/media/records/a.txt.json"
    const staleRecord = new Uint8Array(vercel.objects.get(recordPath)!.body)
    const first = ok(await storage.media.put("a.txt", "same"))
    vercel.staleReads.set(recordPath, staleRecord)
    const path = `_vitehub/media/hashes/${first.hash}.json`
    vercel.staleReads.set(path, new Uint8Array(vercel.objects.get(path)!.body))
    ok(await storage.media.put("b.txt", "same"))
    ok(await storage.media.put("c.txt", "same"))
    ok(await storage.media.move("c.txt", "d.txt"))
    ok(await storage.media.remove("a.txt"))
    const entry = JSON.parse(new TextDecoder().decode(vercel.objects.get(path)!.body))
    expect(entry.pathnames).toEqual(["b.txt", "d.txt"])
  })

  it.each(["private", "public"] as const)("deduplicates on a %s store even when the cached hash pointer is stale", async (access) => {
    const storage = createBlobStorage(createBundledVercelBlobDriver({ access, driver: "vercel", token: "token" }), "default", { images: false })
    const first = ok(await storage.media.put("first.txt", "same bytes", { dedupe: true }))
    const indexPath = `_vitehub/media/hashes/${first.hash}.json`
    const firstPointer = new Uint8Array(vercel.objects.get(indexPath)!.body)
    ok(await storage.delete("first.txt"))
    expect(ok(await storage.media.put("second.txt", "same bytes", { dedupe: true })).pathname).toBe("second.txt")
    vercel.staleReads.set(indexPath, firstPointer)
    expect(ok(await storage.media.put("third.txt", "same bytes", { dedupe: true })).pathname).toBe("second.txt")
    expect(vercel.objects.has("third.txt")).toBe(false)
  })

  it("keeps records in sidecars, never in custom metadata, even when overwrites are forbidden", async () => {
    const driver = createBundledVercelBlobDriver({ access: "public", allowOverwrite: false, driver: "vercel", token: "token" })
    const storage = createBlobStorage(driver, "default", { images: { transformer: "passthrough" } })
    const record = ok(await storage.media.put("posts/cover.jpg", await photo(320, 200), { alt: "Cover" }))
    expect(record).toMatchObject({ alt: "Cover", etag: "\"v1\"", height: 200, width: 320 })
    expect(vercel.objects.has("_vitehub/media/records/posts/cover.jpg.json")).toBe(true)
    expect(vercel.calls.every(call => !("metadata" in call))).toBe(true)

    expect(ok(await storage.media.update("posts/cover.jpg", { alt: "New" }))).toMatchObject({ alt: "New" })
    expect(ok(await storage.media.get("posts/cover.jpg"))).toMatchObject({ alt: "New" })

    const [rejected] = await storage.put("x.txt", "x", { metadata: { a: "b" } })
    expect(rejected).toMatchObject({ code: "BLOB_OPERATION_UNSUPPORTED", data: { driver: "vercel", operation: "metadata" } })
  })

  it("lists folded folders and moves media with copy and delete", async () => {
    const storage = createBlobStorage(createBundledVercelBlobDriver({ access: "public", driver: "vercel", token: "token" }), "default", { images: { transformer: "passthrough" } })
    ok(await storage.media.put("a/one.jpg", await photo(20, 20)))
    ok(await storage.media.createFolder("a/empty"))
    const listed = ok(await storage.media.list({ prefix: "a/" }))
    expect(listed.folders).toEqual(["a/empty/"])
    expect(listed.items.map(item => item.pathname)).toEqual(["a/one.jpg"])
    const moved = ok(await storage.media.move("a/one.jpg", "b/one.jpg"))
    expect(moved).toMatchObject({ etag: expect.any(String), pathname: "b/one.jpg", width: 20 })
    expect([...vercel.objects.keys()].sort()).toEqual(["_vitehub/media/hashes/" + moved.hash + ".json", "_vitehub/media/hashes/initialized.json", "_vitehub/media/records/b/one.jpg.json", "a/empty/.keep", "b/one.jpg"])
  })
})

function createMemoryBucket() {
  const objects = new Map<string, { body: Uint8Array, contentType?: string, etag: string, uploaded: Date }>()
  let version = 0
  const describe = (key: string) => {
    const object = objects.get(key)!
    return { httpEtag: object.etag, httpMetadata: { contentType: object.contentType }, key, size: object.body.byteLength, uploaded: object.uploaded }
  }
  return {
    objects,
    async delete(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key)
    },
    async get(key: string) {
      const object = objects.get(key)
      return object ? { ...describe(key), arrayBuffer: async () => object.body.slice().buffer, body: new Blob([object.body]).stream() } : null
    },
    async head(key: string) {
      return objects.has(key) ? describe(key) : null
    },
    async list(options: { delimiter?: string, prefix?: string } = {}) {
      const prefix = options.prefix ?? ""
      const keys = [...objects.keys()].filter(key => key.startsWith(prefix)).sort()
      const delimitedPrefixes = new Set<string>()
      const listed = []
      for (const key of keys) {
        const slash = options.delimiter ? key.indexOf("/", prefix.length) : -1
        if (slash >= 0) delimitedPrefixes.add(key.slice(0, slash + 1))
        else listed.push(describe(key))
      }
      return { delimitedPrefixes: [...delimitedPrefixes], objects: listed, truncated: false }
    },
    async put(key: string, value: unknown, options: { httpMetadata?: { contentType?: string } } = {}) {
      objects.set(key, { body: new Uint8Array(await new Response(value as ConstructorParameters<typeof Response>[0]).arrayBuffer()), contentType: options.httpMetadata?.contentType, etag: `"r${++version}"`, uploaded: new Date() })
      return describe(key)
    },
  }
}

function createImagesBinding() {
  const requests: Array<{ output: Record<string, unknown>, transform: Record<string, unknown> }> = []
  return {
    requests,
    input(stream: ReadableStream<Uint8Array>) {
      let transform: Record<string, unknown> = {}
      const chain = {
        transform(options: Record<string, unknown>) {
          transform = options
          return chain
        },
        async output(output: { format: string, quality?: number }) {
          requests.push({ output, transform })
          let pipeline = sharp(new Uint8Array(await new Response(stream).arrayBuffer())).rotate()
          const trim = transform.trim as { left: number, top: number, right: number, bottom: number } | undefined
          if (trim) pipeline = pipeline.extract({ left: trim.left, top: trim.top, width: trim.right - trim.left, height: trim.bottom - trim.top })
          const bytes = await pipeline.resize(transform.width as number, transform.height as number, { fit: "cover" })
            .toFormat(output.format.replace("image/", "") as "webp", { quality: output.quality })
            .toBuffer()
          return { contentType: () => output.format, response: () => new Response(new Uint8Array(bytes)) }
        },
      }
      return chain
    },
  }
}

describe("media on a Cloudflare R2 binding", () => {
  afterEach(() => {
    clearActiveCloudflareEnv()
  })

  it("uses the Images binding for variants and color, with the crop as a trim", async () => {
    const bucket = createMemoryBucket()
    const images = createImagesBinding()
    setActiveCloudflareEnv({ BLOB: bucket, IMAGES: images })
    const storage = createBlobStorage(createR2Driver({ binding: "BLOB", driver: "cloudflare" }), "default")
    const record = ok(await storage.media.put("photos/wide.jpg", await photo(1600, 800), { crops: { mobile: { aspect: "4:5", focal: { x: 0, y: 0.5 } } } }))
    expect(record).toMatchObject({ color: expect.stringMatching(/^#[0-9a-f]{6}$/), height: 800, width: 1600 })
    expect(images.requests[0]).toEqual({ output: { format: "image/png" }, transform: { fit: "cover", height: 1, width: 1 } })

    const response = await storage.serve(request(), "photos/wide.jpg", { variant: { crop: "mobile", format: "avif", quality: 50, width: 384 } })
    expect(images.requests[1]).toEqual({
      output: { format: "image/avif", quality: 50 },
      transform: { fit: "cover", height: 480, trim: { bottom: 800, left: 0, right: 640, top: 0 }, width: 384 },
    })
    expect(response.headers.get("content-type")).toBe("image/avif")
    expect(await sharp(new Uint8Array(await response.arrayBuffer())).metadata()).toMatchObject({ height: 480, width: 384 })
    expect([...bucket.objects.keys()].some(key => key.startsWith("_vitehub/derived/"))).toBe(true)
  })

  it("falls back to sharp or the original when the Worker has no Images binding", async () => {
    setActiveCloudflareEnv({ BLOB: createMemoryBucket() })
    const passthrough = createBlobStorage(createR2Driver({ binding: "BLOB", driver: "cloudflare" }), "default", { images: { transformer: "passthrough" } })
    ok(await passthrough.media.put("a.jpg", await photo(100, 50)))
    const response = await passthrough.serve(request(), "a.jpg", { variant: { width: 64 } })
    expect(response.headers.get("content-type")).toBe("image/jpeg")
    await response.body?.cancel()

    const explicit = createBlobStorage(createR2Driver({ binding: "BLOB", driver: "cloudflare" }), "default", { images: { transformer: "cloudflare-images" } })
    await expect(explicit.serve(request(), "a.jpg", { variant: { width: 64 } })).rejects.toMatchObject({ cause: { code: "BLOB_IMAGE_TRANSFORMER_MISSING" } })
  })
})

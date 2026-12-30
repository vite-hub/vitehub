import { describe, expect, it } from "vitest"

import { parseImageVariant } from "../src/media/variant.ts"
import { createBlobStorage } from "../src/storage.ts"

import type { BlobImageTransformer } from "../src/media/types.ts"
import type { BlobDriverAdapter, BlobObject } from "../src/types.ts"

function memoryStore(images?: BlobImageTransformer | false) {
  const objects = new Map<string, Blob>()
  const reads: string[] = []
  const heads: string[] = []
  const object = (pathname: string, body: Blob): BlobObject => ({ contentType: body.type, metadata: {}, etag: "\"1\"", pathname, size: body.size, uploadedAt: new Date(0) })
  const driver: BlobDriverAdapter<object> = {
    name: "memory",
    options: {},
    async delete(pathnames) { for (const pathname of [pathnames].flat()) objects.delete(pathname) },
    async get(pathname) {
      reads.push(pathname)
      return objects.get(pathname) ?? null
    },
    async getArrayBuffer(pathname) { return await objects.get(pathname)?.arrayBuffer() ?? null },
    async head(pathname) {
      heads.push(pathname)
      const body = objects.get(pathname)
      return body ? object(pathname, body) : null
    },
    async list() { return { cursor: null, folders: [], items: [] } },
    async put(pathname, body) {
      const blob = body instanceof Blob ? body : new Blob([String(body)])
      objects.set(pathname, blob)
      return object(pathname, blob)
    },
  }
  return { heads, reads, storage: createBlobStorage(driver, "memory", images === undefined ? {} : { images }) }
}

function request(path: string, init?: RequestInit) {
  const pending: Promise<unknown>[] = []
  const req = Object.assign(new Request(`https://app.example${path}`, init), { waitUntil: (promise: Promise<unknown>) => void pending.push(promise) })
  return { req, settled: () => Promise.all(pending) }
}

const edgeCache = { maxAge: 3600 }

async function serveOnce(storage: ReturnType<typeof memoryStore>["storage"], pathname: string) {
  const first = request(`/files/${pathname}`)
  const response = await storage.serve(first.req, pathname, { edgeCache })
  const text = await response.text()
  await first.settled()
  return { response, text }
}

describe("blob.serve() with edgeCache in workerd", () => {
  it("answers the next GET from the Cloudflare cache with the headers of its own options", async () => {
    const { reads, storage } = memoryStore()
    await storage.put("assets/app.js", new Blob(["console.log(1)"], { type: "text/javascript" }))
    const first = await serveOnce(storage, "assets/app.js")
    expect(first.response.status).toBe(200)
    expect(reads).toHaveLength(1)

    const next = request("/files/assets/app.js")
    const kept = await storage.serve(next.req, "assets/app.js", { cacheControl: "private, max-age=60", download: true, edgeCache })
    expect(kept.status).toBe(200)
    expect(await kept.text()).toBe("console.log(1)")
    expect(reads).toHaveLength(1)
    expect(Object.fromEntries(kept.headers)).toMatchObject({
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=60",
      "content-disposition": "attachment; filename=\"app.js\"; filename*=UTF-8''app.js",
      "content-length": "14",
      "content-type": "text/javascript",
      "etag": first.response.headers.get("etag"),
      "x-content-type-options": "nosniff",
    })
  })

  it("answers a range and a matching If-None-Match from the cache", async () => {
    const { reads, storage } = memoryStore()
    await storage.put("clip.txt", new Blob(["0123456789"], { type: "text/plain" }))
    const { response } = await serveOnce(storage, "clip.txt")
    const etag = response.headers.get("etag")!

    const ranged = await storage.serve(request("/files/clip.txt", { headers: { range: "bytes=2-5" } }).req, "clip.txt", { edgeCache })
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get("content-range")).toBe("bytes 2-5/10")
    expect(await ranged.text()).toBe("2345")

    const fresh = await storage.serve(request("/files/clip.txt", { headers: { "if-none-match": etag } }).req, "clip.txt", { edgeCache })
    expect(fresh.status).toBe(304)
    expect(fresh.headers.get("etag")).toBe(etag)
    expect(reads).toHaveLength(1)
  })

  it.each([
    "bytes=0-1,4-5", "bytes=5-2", "items=0-1", "bytes=-50", "bytes=-0", "bytes=99-", "bytes=2-5", " BYTES=2-50 ",
  ])("preserves storage semantics for %s, including conditional precedence", async (range) => {
    const { reads, storage } = memoryStore()
    const pathname = `parity-${encodeURIComponent(range)}.txt`
    await storage.put(pathname, new Blob(["0123456789"], { type: "text/plain" }))
    const { response } = await serveOnce(storage, pathname)
    const etag = response.headers.get("etag")!
    for (const condition of [undefined, etag, `W/${etag}`, `"other", ${etag}`, "*", "\"other\""]) {
      const headers: Record<string, string> = { range }
      if (condition) headers["if-none-match"] = condition
      const cold = await storage.serve(request(`/files/${pathname}`, { headers }).req, pathname)
      const count = reads.length
      const warm = await storage.serve(request(`/files/${pathname}`, { headers }).req, pathname, { edgeCache })
      expect(warm.status).toBe(cold.status)
      for (const name of ["content-length", "content-range", "content-type", "etag"]) {
        expect(warm.headers.get(name)).toBe(cold.headers.get(name))
      }
      expect(await warm.text()).toBe(await cold.text())
      expect(reads).toHaveLength(count)
    }
  })

  it("keeps the sandbox of an active content type on a cached answer", async () => {
    const { reads, storage } = memoryStore()
    await storage.put("page.html", new Blob(["<script>1</script>"], { type: "text/html" }))
    await serveOnce(storage, "page.html")
    const kept = await storage.serve(request("/files/page.html").req, "page.html", { edgeCache })
    expect(kept.headers.get("content-security-policy")).toBe("sandbox")
    expect(reads).toHaveLength(1)
    await kept.body?.cancel()
  })

  it("reads storage without edgeCache, and for a transform", async () => {
    const { reads, storage } = memoryStore()
    await storage.put("other.txt", new Blob(["text"], { type: "text/plain" }))
    for (let index = 0; index < 2; index++) {
      const plain = request("/files/other.txt")
      await (await storage.serve(plain.req, "other.txt")).text()
      await plain.settled()
    }
    expect(reads).toHaveLength(2)

    await serveOnce(storage, "other.txt")
    expect(reads).toHaveLength(3)
    const transformed = await storage.serve(request("/files/other.txt").req, "other.txt", { edgeCache, transform: { key: "upper", run: async original => new Blob([(await original.text()).toUpperCase()], { type: "text/plain" }) } })
    expect(await transformed.text()).toBe("TEXT")
    expect(reads.length).toBeGreaterThan(3)
  })

  it("caches image variants in workerd, canonicalizes query order, and answers 304 without storage reads", async () => {
    const png1x1 = new Uint8Array([
      0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x08, 0x02, 0x00, 0x00, 0x00, 0xD3, 0x10, 0x3F,
      0x31, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
    ])
    let transforms = 0
    const transformer: BlobImageTransformer = {
      name: "mock",
      async transform(_input, operation) {
        if (operation.width > 1 || operation.height > 1) transforms++
        return new Blob([`${operation.width}x${operation.height}:${operation.format}:q${operation.quality ?? "none"}`], { type: `image/${operation.format}` })
      },
    }
    const { heads, reads, storage } = memoryStore(transformer)
    await storage.put("photos/variant-test.png", new Blob([png1x1], { type: "image/png" }))

    const first = request("/files/photos/variant-test.png?w=64&fmt=jpeg")
    const firstRes = await storage.serve(first.req, "photos/variant-test.png", {
      edgeCache,
      variant: parseImageVariant(new URL(first.req.url).searchParams),
    })
    expect(firstRes.status).toBe(200)
    expect(firstRes.headers.get("content-type")).toBe("image/jpeg")
    expect(firstRes.headers.has("accept-ranges")).toBe(false)
    expect(await firstRes.text()).toBe("64x64:jpeg:q75")
    await first.settled()
    expect(transforms).toBe(1)

    const readsAfterWarm = reads.length
    const headsAfterWarm = heads.length

    const reordered = request("/files/photos/variant-test.png?fmt=jpeg&w=60&q=75")
    const hit = await storage.serve(reordered.req, "photos/variant-test.png", {
      edgeCache,
      variant: parseImageVariant(new URL(reordered.req.url).searchParams),
    })
    expect(hit.status).toBe(200)
    expect(hit.headers.get("content-type")).toBe("image/jpeg")
    expect(hit.headers.has("accept-ranges")).toBe(false)
    expect(await hit.text()).toBe("64x64:jpeg:q75")
    expect(reads).toHaveLength(readsAfterWarm)
    expect(heads).toHaveLength(headsAfterWarm)

    const etag = firstRes.headers.get("etag")!
    const notMod = await storage.serve(
      request("/files/photos/variant-test.png?w=64&fmt=jpeg", { headers: { "if-none-match": etag } }).req,
      "photos/variant-test.png",
      { edgeCache, variant: { format: "jpeg", width: 64 } },
    )
    expect(notMod.status).toBe(304)
    expect(notMod.headers.get("etag")).toBe(etag)
    expect(reads).toHaveLength(readsAfterWarm)
    expect(heads).toHaveLength(headsAfterWarm)

    const webp = request("/files/photos/variant-test.png?w=64")
    const webpRes = await storage.serve(webp.req, "photos/variant-test.png", { edgeCache, variant: { width: 64 } })
    expect(webpRes.headers.get("content-type")).toBe("image/webp")
    expect(await webpRes.text()).toBe("64x64:webp:q75")
    await webp.settled()
    expect(transforms).toBe(2)

    const original = request("/files/photos/variant-test.png")
    const originalRes = await storage.serve(original.req, "photos/variant-test.png", { edgeCache })
    expect(originalRes.headers.get("content-type")).toBe("image/png")
    expect(originalRes.headers.get("accept-ranges")).toBe("bytes")
    expect(new Uint8Array(await originalRes.arrayBuffer())).toEqual(png1x1)
    await original.settled()
  })
})

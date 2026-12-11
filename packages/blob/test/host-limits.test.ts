import { VITEHUB_DEPLOYMENT_HOST } from "@vite-hub/internal/build/vite"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { H3Event } from "h3"
import { afterEach, describe, expect, it } from "vitest"

import { setBlobRequestBodyLimit } from "../src/internal/host-limits.ts"
import { createBlobStorage } from "../src/storage.ts"
import { hubBlob } from "../src/vite.ts"

import type { BlobDriverAdapter, BlobObject } from "../src/types.ts"

function memoryDriver(name: string) {
  const objects = new Map<string, Blob>()
  const puts: string[] = []
  const object = (pathname: string, body: Blob): BlobObject => ({ contentType: body.type, metadata: {}, etag: "\"1\"", pathname, size: body.size, uploadedAt: new Date(0) })
  const driver: BlobDriverAdapter<object> = {
    name,
    options: {},
    async delete(pathnames) { for (const pathname of [pathnames].flat()) objects.delete(pathname) },
    async get(pathname) { return objects.get(pathname) ?? null },
    async getArrayBuffer(pathname) { return await objects.get(pathname)?.arrayBuffer() ?? null },
    async head(pathname) { const body = objects.get(pathname); return body ? object(pathname, body) : null },
    async list() { return { cursor: null, folders: [], items: [] } },
    async put(pathname, body) {
      puts.push(pathname)
      const blob = body instanceof Blob ? body : new Blob([typeof body === "string" ? body : new Uint8Array(0)])
      objects.set(pathname, blob)
      return object(pathname, blob)
    },
  }
  return { driver, puts }
}

const mb = 1_000_000

function formRequest(bytes: number) {
  const form = new FormData()
  form.append("files", new File([new Uint8Array(bytes)], "file.bin"))
  return new Request("http://localhost/api/files", { body: form, method: "POST" })
}

describe("Cloudflare R2 object keys", () => {
  it("returns BLOB_PATHNAME_TOO_LONG above 1024 UTF-8 bytes, before the driver call", async () => {
    const { driver, puts } = memoryDriver("cloudflare")
    const storage = createBlobStorage(driver, "default")

    const [error] = await storage.put("k".repeat(1025), "x")
    expect(error).toMatchObject({
      code: "BLOB_PATHNAME_TOO_LONG",
      docs: "https://vitehub.dev/docs/blob/diagnostics/blob_pathname_too_long",
      name: "BLOB_PATHNAME_TOO_LONG",
      why: "The pathname is 1025 bytes in UTF-8. Cloudflare R2 accepts object keys of at most 1024 bytes.",
    })
    expect(error?.fix).toContain("shorter pathname")
    expect(puts).toEqual([])
    expect((await storage.put("é".repeat(513), "x"))[0]?.code).toBe("BLOB_PATHNAME_TOO_LONG")
    for (const [readError] of [await storage.get("k".repeat(1025)), await storage.head("k".repeat(1025)), await storage.delete("k".repeat(1025))]) {
      expect(readError?.code).toBe("BLOB_PATHNAME_TOO_LONG")
    }

    expect((await storage.put("k".repeat(1024), "x"))[0]).toBeUndefined()
    expect(puts).toEqual(["k".repeat(1024)])
  })

  it("keeps other drivers unchanged", async () => {
    const { driver } = memoryDriver("s3")
    expect((await createBlobStorage(driver, "default").put("k".repeat(1025), "x"))[0]).toBeUndefined()
  })
})

describe.each(["H3", "Standard Context"] as const)("request body limit of a dev server for Vercel (%s)", (host) => {
  afterEach(() => setBlobRequestBodyLimit(undefined))

  function event(request: Request, params: Record<string, string> = {}) {
    if (host === "H3") {
      const h3 = new H3Event(request)
      h3.context.params = params
      return h3
    }
    return { "~standard": { vendor: "test", req: request, res: {} }, context: { params } }
  }

  it("answers 413 for an upload above 4.5 MB, as Vercel does", async () => {
    const { driver, puts } = memoryDriver("vercel")
    const storage = createBlobStorage(driver, "default")
    setBlobRequestBodyLimit(4_500_000)

    await expect(storage.handleUpload(event(formRequest(5 * mb)))).rejects.toMatchObject({
      message: expect.stringMatching(/^The request body is \d+ bytes\. A Vercel Function accepts at most 4500000 bytes/),
      statusCode: 413,
    })
    const part = event(
      new Request("http://localhost/api/files/multipart/upload/video.mp4?uploadId=1&partNumber=1", { body: new Uint8Array(5 * mb), method: "PUT" }),
      { action: "upload", pathname: "video.mp4" },
    )
    await expect(storage.handleMultipartUpload(part)).rejects.toMatchObject({ statusCode: 413 })
    expect(puts).toEqual([])

    const [error, objects] = await storage.handleUpload(event(formRequest(4 * mb)))
    expect(error).toBeUndefined()
    expect(objects).toHaveLength(1)
  })

  it("reads any body size without a limit", async () => {
    const { driver } = memoryDriver("vercel")
    const [error] = await createBlobStorage(driver, "default").handleUpload(event(formRequest(5 * mb)))
    expect(error).toBeUndefined()
  })

  it("answers 413 while streaming a multipart body before the final chunk arrives", async () => {
    const { driver, puts } = memoryDriver("vercel")
    const storage = createBlobStorage(driver, "default")
    setBlobRequestBodyLimit(64)

    let releaseFinal!: () => void
    const finalChunk = new Promise<void>((resolve) => {
      releaseFinal = resolve
    })
    let finalChunkSent = false
    const encoder = new TextEncoder()
    const boundary = "----vitehub-streaming-limit"
    let step = 0
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (step === 0) {
          step = 1
          controller.enqueue(encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="big.bin"\r\nContent-Type: application/octet-stream\r\n\r\n${"a".repeat(128)}`))
          return
        }
        await finalChunk
        finalChunkSent = true
        controller.enqueue(encoder.encode(`\r\n--${boundary}--\r\n`))
        controller.close()
      },
    })
    const init: RequestInit & { duplex: "half" } = {
      body,
      duplex: "half",
      headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
      method: "POST",
    }
    const request = new Request("http://localhost/api/files", init)

    try {
      const outcome = await Promise.race([
        storage.handleUpload(event(request)).then(() => "resolved", error => error),
        new Promise<"timed-out">(resolve => setTimeout(() => resolve("timed-out"), 250)),
      ])
      expect(outcome).not.toBe("timed-out")
      expect(outcome).toMatchObject({ statusCode: 413, statusMessage: "FUNCTION_PAYLOAD_TOO_LARGE" })
      expect(finalChunkSent).toBe(false)
      expect(puts).toEqual([])
    }
    finally {
      releaseFinal()
    }
  })
})

describe("generated Nitro plugin", () => {
  const roots: string[] = []
  afterEach(async () => {
    await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
  })

  async function nitroPlugin(config: Record<string, unknown>): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "vitehub-blob-host-limits-"))
    roots.push(root)
    const plugin = hubBlob({ driver: "fs" })
    await (plugin.configResolved as (config: unknown) => Promise<void>)({ build: { outDir: "dist" }, plugins: [{ name: "nitro:main" }], root, ...config })
    return readFile(join(root, ".vitehub", "nitro", "blob", "plugin.ts"), "utf8")
  }

  it("sets the Vercel request body limit only in a dev server for Vercel", async () => {
    expect(await nitroPlugin({ command: "serve", [VITEHUB_DEPLOYMENT_HOST]: "vercel" })).toContain("setBlobRequestBodyLimit(4500000)")
    expect(await nitroPlugin({ command: "serve", nitro: { preset: "vercel" } })).toContain("setBlobRequestBodyLimit(4500000)")
    expect(await nitroPlugin({ command: "serve", [VITEHUB_DEPLOYMENT_HOST]: "node" })).not.toContain("setBlobRequestBodyLimit")
    expect(await nitroPlugin({ command: "build", [VITEHUB_DEPLOYMENT_HOST]: "vercel" })).not.toContain("setBlobRequestBodyLimit")
  })
})

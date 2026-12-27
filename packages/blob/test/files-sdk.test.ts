import { memory } from "files-sdk/memory"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createFilesSdkDriver } from "../src/drivers/files-sdk.ts"
import { createBlobStorage } from "../src/storage.ts"

afterEach(() => vi.unstubAllGlobals())

describe("files-sdk driver", () => {
  it("rejects before download when head is large and cancels when a small head is stale", async () => {
    const cancel = vi.fn()
    const download = vi.fn(async (_pathname: string, options: { as?: string }) => {
      expect(options).toEqual({ as: "stream" })
      return {
        size: 0,
        stream: () => new ReadableStream({
          cancel,
          pull: controller => controller.enqueue(new Uint8Array(4)),
        }),
        type: "text/plain",
      }
    })
    const head = vi.fn().mockResolvedValueOnce({ size: 20 }).mockResolvedValue({ size: 1 })
    class FakeFiles {
      download = download
      head = head
    }
    const driver = createFilesSdkDriver({ bucket: "bucket", driver: "s3" }, async () => ({} as never), FakeFiles as never)
    const storage = createBlobStorage(driver, "default", { images: false })

    expect((await storage.get("object.txt", { maxBytes: 2 }))[0]).toMatchObject({ code: "BLOB_READ_TOO_LARGE" })
    expect(download).not.toHaveBeenCalled()
    expect((await storage.get("object.txt", { maxBytes: 2 }))[0]).toMatchObject({ code: "BLOB_READ_TOO_LARGE" })
    expect(download).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("round-trips an opaque provider cursor without Node globals", async () => {
    const cursor = "~vitehub:start~"
    const list = vi.fn().mockResolvedValueOnce({ cursor, items: [] }).mockResolvedValueOnce({ items: [] })
    const driver = createFilesSdkDriver({ bucket: "bucket", driver: "s3" }, () => ({ ...memory(), list }))
    vi.stubGlobal("Buffer", undefined)

    const first = await driver.list({ folded: true, limit: 1 })
    expect(first.cursor).toBeTruthy()
    const last = await driver.list({ folded: true, limit: 1, cursor: first.cursor })
    expect(last.cursor).toBeNull()
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor }))
  })

  it("streams full and ranged downloads with as: stream without buffering via arrayBuffer", async () => {
    const calls: Array<{ opts: Record<string, unknown>, pathname: string }> = []
    const payload = new TextEncoder().encode("0123456789")
    class FakeFiles {
      async head(pathname: string) {
        return { contentType: "text/plain", etag: '"e1"', key: pathname, lastModified: Date.now(), metadata: {}, size: pathname === "unknown.bin" ? payload.byteLength : payload.byteLength + 1 }
      }
      async download(pathname: string, opts: Record<string, unknown> = {}) {
        calls.push({ opts, pathname })
        const range = opts.range as { end: number, start: number } | undefined
        const slice = range ? payload.subarray(range.start, range.end + 1) : payload
        return {
          arrayBuffer: () => { throw new Error("must not buffer via arrayBuffer") },
          blob: () => { throw new Error("must not buffer via blob") },
          size: pathname === "unknown.bin" ? 0 : slice.byteLength,
          stream: () => new Blob([slice]).stream(),
          type: "text/plain",
        }
      }
    }
    const driver = createFilesSdkDriver({ bucket: "bucket", driver: "s3" }, () => ({} as never), FakeFiles as never)

    const full = await driver.getStream!("video.bin")
    expect(full && full.object.size).toBe(payload.byteLength)
    expect(full && await new Response(full.body).text()).toBe("0123456789")

    const partial = await driver.getStream!("video.bin", { range: { length: 4, offset: 2 } })
    expect(partial && partial.object.size).toBe(payload.byteLength + 1)
    expect(partial && await new Response(partial.body).text()).toBe("2345")

    expect(calls).toEqual([
      { opts: { as: "stream" }, pathname: "video.bin" },
      { opts: { as: "stream" }, pathname: "video.bin" },
      { opts: { as: "stream", range: { end: 5, start: 2 } }, pathname: "video.bin" },
    ])

    const storage = createBlobStorage(driver, "default", { images: false })
    const unknown = await storage.serve(new Request("https://example.test/unknown.bin"), "unknown.bin")
    const stale = await storage.serve(new Request("https://example.test/video.bin", {
      headers: { "if-range": '"old"', range: "bytes=0-1" },
    }), "video.bin")
    for (const response of [unknown, stale]) {
      expect(response.status).toBe(200)
      expect.soft(response.headers.get("content-length")).toBe("10")
      expect(await response.text()).toBe("0123456789")
    }
  })

  it("creates the client again on the next call after a failed creation", async () => {
    class FakeFiles {
      async head(pathname: string) {
        return { etag: "a", key: pathname, lastModified: new Date(), metadata: {}, size: 1, type: "text/plain" }
      }
    }
    const createAdapter = vi.fn()
      .mockRejectedValueOnce(new Error("transient adapter failure"))
      .mockResolvedValue({})
    const driver = createFilesSdkDriver({ bucket: "bucket", driver: "s3" }, createAdapter, FakeFiles as never)

    await expect(driver.head("a.txt")).rejects.toThrow("transient adapter failure")
    await expect(driver.head("a.txt")).resolves.toMatchObject({ pathname: "a.txt" })
    expect(createAdapter).toHaveBeenCalledTimes(2)
  })

  it("retries when head returns a newer version than the incomplete download", async () => {
    const cancel = vi.fn()
    const download = vi.fn()
      .mockResolvedValueOnce({ size: 3, stream: () => new ReadableStream({ cancel }) })
      .mockResolvedValueOnce({ etag: "old", size: 3, stream: () => new ReadableStream({ cancel }) })
      .mockResolvedValueOnce({ etag: "new", size: 3, stream: () => new Blob(["new"]).stream() })
    class ChangingFiles {
      download = download
      async head() {
        return { contentType: "text/plain", etag: "new", key: "doc.txt", size: 3 }
      }
    }
    const driver = createFilesSdkDriver({ bucket: "bucket", driver: "s3" }, () => ({} as never), ChangingFiles as never)
    const result = await driver.getStream!("doc.txt", { etag: "new" })
    expect(result && await new Response(result.body).text()).toBe("new")
    expect(cancel).toHaveBeenCalledTimes(2)
  })

  it("skips head() in getStream() for full downloads when download() returns full FileInfo metadata", async () => {
    const head = vi.fn()
    const cancel = vi.fn()
    const payload = new TextEncoder().encode("hello-stream")
    class CompleteFiles {
      head = head
      async download(pathname: string, opts: Record<string, unknown> = {}) {
        expect(opts).toEqual({ as: "stream" })
        return {
          contentType: "text/plain",
          etag: '"e2"',
          key: pathname,
          lastModified: 1000,
          metadata: { tag: "v1" },
          name: pathname,
          size: payload.byteLength,
          stream: () => new ReadableStream({
            cancel,
            start(controller) {
              controller.enqueue(payload)
              controller.close()
            },
          }),
          type: "text/plain",
        }
      }
    }
    const driver = createFilesSdkDriver({ bucket: "bucket", driver: "s3" }, () => ({} as never), CompleteFiles as never)

    const result = await driver.getStream!("doc.txt")
    expect(head).not.toHaveBeenCalled()
    expect(result && result.object).toMatchObject({ contentType: "text/plain", etag: '"e2"', metadata: { tag: "v1" }, pathname: "doc.txt", size: 12 })
    expect(result && await new Response(result.body).text()).toBe("hello-stream")

    await expect(driver.getStream!("doc.txt", { etag: '"other"' })).resolves.toBe(false)
    expect(head).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledOnce()
  })
})

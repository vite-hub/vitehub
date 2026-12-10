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

  it("encodes folded cursors without Node globals", async () => {
    class FakeFiles {
      capabilities = { delimiter: false }

      async list() {
        return {
          cursor: "next",
          items: [
            { etag: "a", key: "a.txt", lastModified: new Date(), metadata: {}, size: 1, type: "text/plain" },
            { etag: "b", key: "folder/b.txt", lastModified: new Date(), metadata: {}, size: 1, type: "text/plain" },
          ],
        }
      }
    }

    const driver = createFilesSdkDriver(
      { bucket: "bucket", driver: "s3" },
      async () => ({} as never),
      FakeFiles as never,
    )
    vi.stubGlobal("Buffer", undefined)

    await expect(driver.list({ folded: true, limit: 1 })).resolves.toMatchObject({
      items: [{ pathname: "a.txt" }],
      })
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
})

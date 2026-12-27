import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock("../src/console/runtime/client/request", async (original) => ({
  ...await original<typeof import("../src/console/runtime/client/request")>(),
  requestConsole: mocks.request,
}))

import { ConsoleRequestError } from "../src/console/runtime/client/request"
import { consoleBlobMediaFile, createConsoleBlobMediaClient, parseConsoleBlobPage } from "../src/console/runtime/client/blob-media"

function object(pathname: string, extra: Record<string, unknown> = {}) {
  return { metadata: {}, pathname, uploadedAt: "2026-10-15T11:00:00.000Z", ...extra }
}

function page(items: unknown[], extra: Record<string, unknown> = {}) {
  return { cursor: null, folders: [], items, limit: 100, prefix: "", store: "default", stores: ["default", "media"], ...extra }
}

describe("Console Blob media client", () => {
  beforeEach(() => {
    mocks.request.mockReset()
  })

  it("lists a folder with a folded listing and keeps the raw metadata", async () => {
    mocks.request.mockResolvedValueOnce(page([object("covers/a.png", { contentType: "image/png", etag: "\"1\"", size: 2048 }), object("covers/")], { folders: ["covers/large"], cursor: "next" }))
    const onPage = vi.fn()
    const client = createConsoleBlobMediaClient("/_vitehub/api/blob", { onPage, store: "media" })
    const listing = await client.list({ folder: "covers" })

    expect(mocks.request).toHaveBeenCalledWith("/_vitehub/api/blob", { query: { cursor: undefined, folded: true, limit: undefined, prefix: "covers/", showVitehub: undefined, store: "media" } })
    expect(listing).toMatchObject({ access: { manage: true, read: true, write: true }, cursor: "next", folder: "covers", folders: ["covers/large"], hasMore: true, served: null })
    expect(listing.items.map(item => item.pathname)).toEqual(["covers/a.png"])
    expect(client.object("covers/a.png")).toMatchObject({ etag: "\"1\"", size: 2048 })
    expect(onPage).toHaveBeenCalledWith(expect.objectContaining({ stores: ["default", "media"] }))
  })

  it("searches by prefix without folding and asks for ViteHub files only when shown", async () => {
    mocks.request.mockResolvedValueOnce(page([object("_vitehub/a.json")]))
    const client = createConsoleBlobMediaClient("/blob", { showVitehub: true, store: "default" })
    await client.list({ search: "_vi" })
    expect(mocks.request.mock.calls[0]![1].query).toMatchObject({ folded: undefined, prefix: "_vi", showVitehub: true })
  })

  it("filters a page by media type", async () => {
    mocks.request.mockResolvedValueOnce(page([object("a.png"), object("b.pdf"), object("c.bin")]))
    const listing = await createConsoleBlobMediaClient("/blob", { store: "default" }).list({ type: "image" })
    expect(listing.items.map(item => item.name)).toEqual(["a.png"])
  })

  it("opens an object that the browser has not listed yet", async () => {
    mocks.request.mockResolvedValueOnce(page([object("docs/a.md"), object("docs/a.md.bak")]))
    const client = createConsoleBlobMediaClient("/blob", { store: "default" })
    await expect(client.get("docs/a.md")).resolves.toMatchObject({ name: "a.md", pathname: "docs/a.md" })
    mocks.request.mockResolvedValueOnce(page([]))
    await expect(client.get("missing.txt")).rejects.toThrow("No object missing.txt in store default.")
  })

  it("deletes a single object through blob.delete and batches multiple objects up to 100 per request", async () => {
    mocks.request.mockResolvedValueOnce({ deleted: true })
    const client = createConsoleBlobMediaClient("/blob", { store: "media" })
    await expect(client.remove(["solo.png"])).resolves.toEqual({ failed: [], removed: ["solo.png"] })
    expect(mocks.request).toHaveBeenNthCalledWith(1, "/blob", { body: { action: "delete", pathname: "solo.png", store: "media" }, method: "POST" })

    mocks.request.mockReset()
    mocks.request.mockResolvedValue({ deleted: 100 })
    const paths = Array.from({ length: 150 }, (_, index) => `img-${index}.png`)
    const result = await client.remove(["_vitehub/keep.json", ...paths])
    expect(result.removed).toEqual(paths)
    expect(result.failed).toEqual([{ message: "ViteHub keeps this file for itself, so it cannot be deleted here.", pathname: "_vitehub/keep.json" }])
    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(mocks.request).toHaveBeenNthCalledWith(1, "/blob", { body: { action: "delete", pathnames: paths.slice(0, 100), store: "media" }, method: "POST" })
    expect(mocks.request).toHaveBeenNthCalledWith(2, "/blob", { body: { action: "delete", pathnames: paths.slice(100), store: "media" }, method: "POST" })
  })

  it("falls back to per-object deletes after path validation fails and reports only the failed objects", async () => {
    mocks.request
      .mockRejectedValueOnce(new ConsoleRequestError(403, "Reserved path", { code: "BLOB_RESERVED_PATH" }))
      .mockResolvedValueOnce({ deleted: true })
      .mockRejectedValueOnce(new Error("Object is locked."))
    const client = createConsoleBlobMediaClient("/blob", { store: "media" })
    await expect(client.remove(["a.png", "b.png"])).resolves.toEqual({ failed: [{ message: "Object is locked.", pathname: "b.png" }], removed: ["a.png"] })
    expect(mocks.request).toHaveBeenNthCalledWith(1, "/blob", { body: { action: "delete", pathnames: ["a.png", "b.png"], store: "media" }, method: "POST" })
    expect(mocks.request).toHaveBeenNthCalledWith(2, "/blob", { body: { action: "delete", pathname: "a.png", store: "media" }, method: "POST" })
    expect(mocks.request).toHaveBeenNthCalledWith(3, "/blob", { body: { action: "delete", pathname: "b.png", store: "media" }, method: "POST" })
  })

  it("falls back to bounded concurrency of 8 on older servers and stops probing batch delete", async () => {
    let inFlight = 0
    let maxInFlight = 0
    mocks.request.mockImplementation(async (_url, options) => {
      const body = options?.body as { pathname?: string, pathnames?: string[] }
      if (body.pathnames) {
        throw new ConsoleRequestError(400, "Invalid input", { code: "WHOCALLS_INVALID_INPUT" })
      }
      inFlight++
      if (inFlight > maxInFlight) maxInFlight = inFlight
      await new Promise(resolve => setTimeout(resolve, 10))
      inFlight--
      return { deleted: true }
    })
    const client = createConsoleBlobMediaClient("/blob", { store: "media" })
    const first = Array.from({ length: 20 }, (_, index) => `old-${index}.png`)
    await expect(client.remove(first)).resolves.toEqual({ failed: [], removed: first })
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    expect(mocks.request).toHaveBeenCalledTimes(21)

    mocks.request.mockClear()
    await expect(client.remove(["next-1.png", "next-2.png"])).resolves.toEqual({ failed: [], removed: ["next-1.png", "next-2.png"] })
    expect(mocks.request).toHaveBeenCalledTimes(2)
    expect(mocks.request.mock.calls.every(([, options]) => !("pathnames" in (options?.body ?? {})))).toBe(true)
  })

  it.each([
    new ConsoleRequestError(401, "Sign in required."),
    new ConsoleRequestError(403, "Origin rejected.", { code: "CONSOLE_ORIGIN_REJECTED" }),
  ])("stops scheduling deletes after a fallback worker loses access with $status", async (error) => {
    mocks.request
      .mockRejectedValueOnce(new ConsoleRequestError(400, "Invalid input", { code: "WHOCALLS_INVALID_INPUT" }))
      .mockRejectedValue(error)
    const client = createConsoleBlobMediaClient("/blob", { store: "media" })
    const paths = Array.from({ length: 102 }, (_, index) => `${index}.png`)
    await expect(client.remove(paths)).resolves.toEqual({
      failed: paths.map(pathname => ({ message: error.message, pathname })),
      removed: [],
    })
    expect(mocks.request).toHaveBeenCalledTimes(9)
  })

  it("deletes valid objects when storage rejects a dot segment before deletion", async () => {
    const invalid = new ConsoleRequestError(400, "Invalid path", { code: "BLOB_PATHNAME_INVALID" })
    mocks.request.mockRejectedValueOnce(invalid).mockRejectedValueOnce(invalid).mockResolvedValueOnce({ deleted: true })
    const client = createConsoleBlobMediaClient("/blob", { store: "media" })
    await expect(client.remove(["a/../b.png", "ok.png"])).resolves.toEqual({
      failed: [{ message: invalid.message, pathname: "a/../b.png" }],
      removed: ["ok.png"],
    })
  })

  it("keeps batching after a Blob input error", async () => {
    const invalid = new ConsoleRequestError(400, "Invalid pathname", { code: "BLOB_INVALID_INPUT" })
    mocks.request.mockRejectedValueOnce(invalid).mockRejectedValueOnce(invalid).mockResolvedValue({ deleted: true })
    const client = createConsoleBlobMediaClient("/blob", { store: "media" })
    await client.remove(["x".repeat(1025), "a.png"])
    await client.remove(["b.png", "c.png"])
    expect(mocks.request).toHaveBeenLastCalledWith("/blob", { body: { action: "delete", pathnames: ["b.png", "c.png"], store: "media" }, method: "POST" })
  })

  it.each([
    new Error("Response lost."),
    new ConsoleRequestError(502, "Partial delete.", { code: "BLOB_OPERATION_FAILED" }),
    new ConsoleRequestError(401, "Sign in required."),
    new ConsoleRequestError(403, "Local only.", { code: "CONSOLE_LOOPBACK_ONLY" }),
  ])("does not repeat a delete after $message", async (error) => {
    mocks.request.mockRejectedValueOnce(error)
    const client = createConsoleBlobMediaClient("/blob", { store: "media" })
    const paths = Array.from({ length: 101 }, (_, index) => `${index}.png`)
    await expect(client.remove(paths)).resolves.toEqual({
      failed: paths.map(pathname => ({ message: error.message, pathname })),
      removed: [],
    })
    expect(mocks.request).toHaveBeenCalledTimes(1)
  })

  it("uploads a file as base64 through blob.put", async () => {
    mocks.request.mockResolvedValueOnce({ object: object("docs/hi.txt", { contentType: "text/plain", size: 2 }) })
    const client = createConsoleBlobMediaClient("/blob", { store: "default" })
    const uploaded = await client.upload(new File(["hi"], "hi.txt", { type: "text/plain" }), { folder: "docs" })
    expect(mocks.request).toHaveBeenCalledWith("/blob", { body: { action: "put", contentType: "text/plain", data: "aGk=", overwrite: false, pathname: "docs/hi.txt", store: "default" }, method: "POST" })
    expect(uploaded.file).toMatchObject({ name: "hi.txt", pathname: "docs/hi.txt" })
    expect(client.object("docs/hi.txt")).toBeDefined()
  })

  it("asks before it replaces a blob that exists", async () => {
    const exists = new ConsoleRequestError(409, "exists", { code: "BLOB_EXISTS" })
    const client = createConsoleBlobMediaClient("/blob", { store: "default" })
    mocks.request.mockRejectedValueOnce(exists)
    await expect(client.upload(new File(["hi"], "hi.txt"))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("not replaced") })
    expect(mocks.request).toHaveBeenCalledTimes(1)

    mocks.request.mockReset()
    mocks.request.mockRejectedValueOnce(exists).mockResolvedValueOnce({ object: object("hi.txt", { size: 2 }) })
    const confirmReplace = vi.fn(() => true)
    await expect(client.upload(new File(["hi"], "hi.txt"), { confirmReplace })).resolves.toMatchObject({ file: { pathname: "hi.txt" } })
    expect(confirmReplace).toHaveBeenCalledWith("hi.txt")
    expect(mocks.request.mock.calls.map(call => call[1].body.overwrite)).toEqual([false, true])
  })

  it("refuses a file above 8 MiB before it sends it", async () => {
    const client = createConsoleBlobMediaClient("/blob", { store: "default" })
    await expect(client.upload(new File([new Uint8Array(8 * 1024 * 1024 + 1)], "big.bin"))).rejects.toMatchObject({ status: 413 })
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it("offers no upload or delete to a read-only grant", async () => {
    mocks.request.mockResolvedValueOnce(page([object("a.png")]))
    const client = createConsoleBlobMediaClient("/blob", { readOnly: true, store: "default" })
    expect((await client.info()).access).toEqual({ manage: false, read: true, write: false })
    expect((await client.list()).access).toEqual({ manage: false, read: true, write: false })
    expect(client.isProtected?.("_vitehub/a.json")).toBe(true)
    expect(client.isProtected?.("docs/a.json")).toBe(false)
  })

  it("has no folders to create or move", async () => {
    const client = createConsoleBlobMediaClient("/blob", { store: "default" })
    await expect(client.createFolder("", "new")).rejects.toMatchObject({ status: 405 })
    await expect(client.usage(["a.png"])).resolves.toEqual({})
    expect(mocks.request).not.toHaveBeenCalled()
  })

  it("maps objects without a recorded type or size", () => {
    expect(consoleBlobMediaFile(object("logo.svg"))).toMatchObject({ contentType: "image/svg+xml", name: "logo.svg", size: Number.NaN })
    expect(consoleBlobMediaFile(object("data.bin", { contentType: "application/x-thing", size: 3 }))).toMatchObject({ contentType: "application/x-thing", size: 3 })
  })

  it("rejects invalid pages and metadata", () => {
    expect(() => parseConsoleBlobPage({ items: "nope", stores: [] })).toThrow("invalid Blob page")
    expect(() => parseConsoleBlobPage(page([{ pathname: "a" }]))).toThrow("invalid Blob object")
    expect(() => parseConsoleBlobPage(page([object("a", { metadata: { a: 1 } })]))).toThrow("invalid Blob metadata")
  })
})

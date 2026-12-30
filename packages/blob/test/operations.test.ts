import { join } from "node:path"

import sharp from "sharp"
import { createOperationRegistry } from "@vite-hub/internal/operations"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { operationRpcStatus } from "../../internal/test-utils/operation-rpc.ts"
import { blob } from "../src/index.ts"
import { blobOperations, createStandaloneOperationHandler } from "../src/operations.ts"
import { blobDevMaximumUploadBytes } from "../src/results.ts"
import { listBlobDevStores } from "../src/runtime/operations.ts"
import { setBlobRuntimeConfig, setBlobRuntimeStorage } from "../src/runtime/state.ts"
import { tempRoot } from "./support/temp-root.ts"

vi.mock("@vite-hub/blob", async () => await import("../src/index.ts"))
vi.mock("@vite-hub/blob/runtime/state", async () => await import("../src/runtime/state.ts"))

beforeEach(async () => {
  const base = await tempRoot("vitehub-blob-ops-")
  setBlobRuntimeConfig({
    store: { base: join(base, "default"), driver: "fs" },
    stores: {
      archive: { base: join(base, "archive"), driver: "fs" },
      default: { base: join(base, "default"), driver: "fs" },
      media: { base: join(base, "media"), driver: "fs" },
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  setBlobRuntimeConfig(undefined)
  setBlobRuntimeStorage(undefined)
})

const registry = createOperationRegistry([{ operations: blobOperations }])
const access = { mode: "local", sections: "all" } as const
const b64 = (value: string | Uint8Array) => Buffer.from(value).toString("base64")

async function run(body: Record<string, unknown>): Promise<{ body: Record<string, unknown>, status: number }> {
  const { operation, ...input } = body
  const result = await registry.call(`blob.${String(operation)}`, input, { app: { access, user: null }, caller: "cli" })
  return result.ok
    ? { body: result.output as Record<string, unknown>, status: 200 }
    : { body: { error: { code: result.failure.code, fix: result.failure.fix, message: result.failure.why } }, status: operationRpcStatus(result) }
}

const binary = Uint8Array.from([0, 255, 1, 128, 10, 13, 0xef, 0xbb, 0xbf, 0xc3, 0x28])

describe("blob operations", () => {
  it("runs a store grant on its store only, and keeps the other stores private", async () => {
    await run({ operation: "put", pathname: "private.json", data: Buffer.from("internal").toString("base64") })
    const editor = { access: { mode: "auth", sections: ["content", "blob:media"] }, user: null } as const
    const call = async (name: string, input: Record<string, unknown>) => await registry.call(`blob.${name}`, input, { app: editor, caller: "mcp" })

    expect(await call("put", { store: "media", pathname: "guides/hero.txt", data: Buffer.from("hero").toString("base64") })).toMatchObject({ ok: true, output: { created: true, store: "media" } })
    expect(await call("list", { store: "media" })).toMatchObject({ ok: true, output: { items: [{ pathname: "guides/hero.txt" }], stores: ["media"] } })
    expect(await call("get", { store: "media", pathname: "guides/hero.txt" })).toMatchObject({ ok: true, output: { data: Buffer.from("hero").toString("base64") } })

    for (const [name, input] of [
      ["list", {}],
      ["get", { pathname: "private.json" }],
      ["put", { pathname: "private.json", data: Buffer.from("changed").toString("base64") }],
      ["delete", { pathname: "private.json", store: "default" }],
      ["head", { pathname: "a.txt", store: "archive" }],
    ] as const) {
      const refused = await call(name, input)
      expect(refused, name).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    }
    expect(await call("delete", { store: "media", pathname: "guides/hero.txt" })).toMatchObject({ ok: true, output: { deleted: true } })
    expect(await run({ operation: "get", pathname: "private.json" })).toMatchObject({ body: { data: Buffer.from("internal").toString("base64") }, status: 200 })
  })

  it("reports the pre-write metadata result even when it is stale", async () => {
    await run({ operation: "put", pathname: "recent.txt", data: b64("original") })
    const missing = await blob.head("absent.txt")
    const head = vi.spyOn(blob, "head").mockResolvedValue(missing)
    expect(await run({ operation: "put", pathname: "recent.txt", data: b64("replacement") })).toMatchObject({ status: 200, body: { created: true } })
    head.mockRestore()
    const [error, file] = await blob.get("recent.txt")
    expect(error).toBeUndefined()
    expect(await file?.text()).toBe("replacement")
  })

  it("keeps a concurrent upload when overwrite is false and the metadata is stale", async () => {
    const pathname = "recent.txt"
    const data = b64("original")
    await run({ operation: "put", pathname, data })
    vi.spyOn(blob, "head").mockResolvedValueOnce(await blob.head("absent.txt"))
    expect(await run({ operation: "put", pathname, data: "bmV3", overwrite: false })).toMatchObject({ status: 409 })
    expect(await run({ operation: "get", pathname })).toMatchObject({ body: { data } })
  })

  it("deletes even when metadata temporarily reports a missing blob", async () => {
    await run({ operation: "put", pathname: "recent.txt", data: b64("recent") })
    const missing = await blob.head("absent.txt")
    const head = vi.spyOn(blob, "head").mockResolvedValue(missing)
    const del = vi.spyOn(blob, "delete")
    expect(await run({ operation: "delete", pathname: "recent.txt" })).toMatchObject({ status: 200, body: { deleted: false } })
    expect(del).toHaveBeenCalledWith("recent.txt")
    head.mockRestore()
    expect(await blob.head("recent.txt")).toEqual([undefined, null])
  })

  it.each(["", "   "])("rejects store %j without changing the default store", async (store) => {
    await run({ data: Buffer.from("original").toString("base64"), operation: "put", pathname: "original.txt" })
    expect((await run({ operation: "delete", pathname: "original.txt", store })).status).toBe(400)
    expect((await run({ data: "", operation: "put", pathname: "unexpected.txt", store })).status).toBe(400)
    expect((await run({ operation: "list" })).body).toMatchObject({ items: [{ pathname: "original.txt" }] })
  })

  it("lists stores in the Console order", async () => {
    await expect(listBlobDevStores()).resolves.toEqual([
      { driver: "fs", name: "default" },
      { driver: "fs", name: "archive" },
      { driver: "fs", name: "media" },
    ])
  })

  it("keeps binary data unchanged through put and get", async () => {
    const created = await run({ contentType: "application/x-test", data: Buffer.from(binary).toString("base64"), operation: "put", pathname: "files/raw.bin" })
    expect(created).toMatchObject({
      body: { created: true, object: { contentType: "application/x-test", pathname: "files/raw.bin", size: binary.byteLength }, store: "default" },
      status: 200,
    })

    const downloaded = await run({ operation: "get", pathname: "files/raw.bin" })
    expect(downloaded).toMatchObject({ body: { contentType: "application/x-test", pathname: "files/raw.bin", size: binary.byteLength, store: "default" }, status: 200 })
    expect(new Uint8Array(Buffer.from(String(downloaded.body.data), "base64"))).toEqual(binary)

    const replaced = await run({ data: "", operation: "put", pathname: "files/raw.bin" })
    expect(replaced.body).toMatchObject({ created: false, object: { pathname: "files/raw.bin", size: 0 } })
  })

  it("round-trips every byte value across multiple base64 chunks with padding", async () => {
    const data = b64(Uint8Array.from({ length: 65_537 }, (_, index) => index % 256))
    const pathname = "files/large.bin"
    expect((await run({ data, operation: "put", pathname })).status).toBe(200)
    expect((await run({ operation: "get", pathname })).body.data).toBe(data)
  })

  it("shows media records and cached variants", async () => {
    const png = await sharp({ create: { background: "#336699", channels: 3, height: 300, width: 600 } }).png().toBuffer()
    expect(await blob.media.put("images/hero.png", png, { alt: "Hero" })).toMatchObject([undefined, { width: 600 }])
    const media = await run({ operation: "media", pathname: "images/hero.png" })
    expect(media).toMatchObject({ body: { record: { alt: "Hero", contentType: "image/png", height: 300, pathname: "images/hero.png", width: 600 }, store: "default" }, status: 200 })
    expect(await run({ operation: "variants", pathname: "images/hero.png" })).toEqual({ body: { pathname: "images/hero.png", store: "default", variants: [] }, status: 200 })
    await (await blob.serve(new Request("https://example.test/"), "images/hero.png", { variant: { width: 128 } })).body?.cancel()
    const variants = await run({ operation: "variants", pathname: "images/hero.png" })
    expect(variants.body.variants).toEqual([expect.objectContaining({ contentType: "image/webp", key: "image:v1;src=original;out=128x64;fmt=webp;q=75;engine=sharp", source: "images/hero.png" })])
    expect(await run({ operation: "media", pathname: "images/missing.png" })).toMatchObject({ body: { error: { code: "BLOB_NOT_FOUND" } }, status: 404 })
    expect(await run({ operation: "variants", pathname: "images/missing.png" })).toMatchObject({ status: 404 })
  })

  it("lists, reads metadata, and deletes blobs of a named store", async () => {
    await run({ data: Buffer.from("a").toString("base64"), operation: "put", pathname: "docs/a.txt", store: "media" })
    await run({ data: Buffer.from("bb").toString("base64"), operation: "put", pathname: "docs/b.txt", store: "media" })
    await run({ data: Buffer.from("c").toString("base64"), operation: "put", pathname: "other.txt", store: "media" })

    const page = await run({ limit: 1, operation: "list", prefix: "docs/", store: "media" })
    expect(page.body).toMatchObject({ items: [{ pathname: "docs/a.txt", size: 1 }], limit: 1, prefix: "docs/", store: "media", stores: ["default", "archive", "media"] })
    expect(page.body.items).toEqual([expect.not.objectContaining({ url: expect.anything() })])
    const next = await run({ cursor: page.body.cursor, limit: 1, operation: "list", prefix: "docs/", store: "media" })
    expect(next.body).toMatchObject({ items: [{ pathname: "docs/b.txt", size: 2 }] })

    const head = await run({ operation: "head", pathname: "docs/b.txt", store: "media" })
    expect(head.body).toMatchObject({ object: { contentType: "text/plain; charset=utf-8", pathname: "docs/b.txt", size: 2 }, store: "media" })

    await expect(run({ operation: "delete", pathname: "docs/b.txt", store: "media" })).resolves.toEqual({
      body: { deleted: true, pathname: "docs/b.txt", store: "media" },
      status: 200,
    })
    await expect(run({ operation: "delete", pathname: "docs/b.txt", store: "media" })).resolves.toEqual({
      body: { deleted: false, pathname: "docs/b.txt", store: "media" },
      status: 200,
    })
    await expect(run({ operation: "list", store: "default" })).resolves.toMatchObject({ body: { items: [], store: "default" } })
  })

  it("reports missing blobs and unknown stores", async () => {
    await expect(run({ operation: "head", pathname: "missing.txt" })).resolves.toEqual({
      body: { error: { code: "BLOB_NOT_FOUND", fix: expect.stringContaining("Check the pathname"), message: "Blob missing.txt was not found in store default." } },
      status: 404,
    })
    await expect(run({ operation: "get", pathname: "missing.txt" })).resolves.toMatchObject({ body: { error: { code: "BLOB_NOT_FOUND" } }, status: 404 })
    await expect(run({ operation: "list", store: "nope" })).resolves.toEqual({
      body: { error: { code: "BLOB_STORE_NOT_FOUND", fix: expect.stringContaining("`blob.stores`"), message: "Blob store \"nope\" was not found. Stores: default, archive, media." } },
      status: 404,
    })
  })

  it("rejects invalid input, invalid base64, and oversized uploads", async () => {
    await expect(run({ operation: "sign", pathname: "a.txt" })).resolves.toMatchObject({ body: { error: { code: "WHOCALLS_UNKNOWN_OPERATION" } } })
    await expect(run({ operation: "head" })).resolves.toMatchObject({ body: { error: { code: "WHOCALLS_INVALID_INPUT" } }, status: 400 })
    await expect(run({ limit: 251, operation: "list" })).resolves.toMatchObject({ status: 400 })
    await expect(run({ operation: "put", pathname: "a.txt" })).resolves.toMatchObject({ status: 400 })
    await expect(run({ data: "not base64!", operation: "put", pathname: "a.txt" })).resolves.toMatchObject({
      body: { error: { code: "BLOB_INVALID_INPUT", message: "The file data is not valid base64." } },
      status: 400,
    })
    const oversized = "A".repeat(Math.ceil(blobDevMaximumUploadBytes / 3 + 1) * 4)
    await expect(run({ data: oversized, operation: "put", pathname: "a.txt" })).resolves.toMatchObject({
      body: { error: { code: "BLOB_UPLOAD_TOO_LARGE" } },
      status: 413,
    })
  })

  it("uses bounded get without a separate head round-trip and refuses blobs over the limit", async () => {
    await blob.put("small.bin", new Uint8Array([1, 2, 3]))
    await blob.put("big.bin", new Uint8Array(blobDevMaximumUploadBytes + 1))
    const head = vi.spyOn(blob, "head")
    const get = vi.spyOn(blob, "get")
    await expect(run({ operation: "get", pathname: "small.bin" })).resolves.toMatchObject({
      body: { data: b64(new Uint8Array([1, 2, 3])), size: 3 },
      status: 200,
    })
    expect(head).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledWith("small.bin", { maxBytes: blobDevMaximumUploadBytes })
    await expect(run({ operation: "get", pathname: "big.bin" })).resolves.toMatchObject({ body: { error: { code: "BLOB_DOWNLOAD_TOO_LARGE" } }, status: 413 })
    expect(head).not.toHaveBeenCalled()
  })

  it("replaces a blob by default and refuses to when overwrite is false", async () => {
    const data = b64("one")
    await expect(run({ data, operation: "put", pathname: "twice.txt" })).resolves.toMatchObject({ body: { created: true } })
    await expect(run({ data, operation: "put", overwrite: false, pathname: "twice.txt" })).resolves.toMatchObject({ body: { error: { code: "BLOB_EXISTS" } }, status: 409 })
    await expect(run({ data, operation: "put", pathname: "twice.txt" })).resolves.toMatchObject({ body: { created: false } })
    await expect(run({ data, operation: "put", overwrite: false, pathname: "fresh.txt" })).resolves.toMatchObject({ body: { created: true } })
  })

  it("rejects an oversized Blob before buffering when storage returns one past maxBytes", async () => {
    await run({ data: b64("x"), operation: "put", pathname: "grown.bin" })
    const file = new File([new Uint8Array(blobDevMaximumUploadBytes + 1)], "grown.bin")
    const arrayBuffer = vi.spyOn(file, "arrayBuffer")
    const head = vi.spyOn(blob, "head")
    const get = vi.spyOn(blob, "get").mockResolvedValue([undefined, file])
    await expect(run({ operation: "get", pathname: "grown.bin" })).resolves.toMatchObject({ body: { error: { code: "BLOB_DOWNLOAD_TOO_LARGE" } }, status: 413 })
    expect(head).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledWith("grown.bin", { maxBytes: blobDevMaximumUploadBytes })
    expect(arrayBuffer).not.toHaveBeenCalled()
  })

  it("refuses to write or delete the paths that ViteHub owns, and still reads them", async () => {
    const [putError] = await blob.put("_vitehub/internal.json", "{}")
    expect(putError).toBeUndefined()
    for (const pathname of ["_vitehub/internal.json", "./_vitehub/x.json", "docs/../_vitehub/x.json", "_VITEHUB/x.json", "%5Fvitehub/internal.json", "%2F_vitehub%2Finternal.json", "docs%2F..%2F_vitehub/internal.json"]) {
      await expect(run({ data: Buffer.from("x").toString("base64"), operation: "put", pathname })).resolves.toMatchObject({ body: { error: { code: "BLOB_RESERVED_PATH" } }, status: 403 })
      await expect(run({ operation: "delete", pathname })).resolves.toMatchObject({ body: { error: { code: "BLOB_RESERVED_PATH" } }, status: 403 })
    }
    await expect(run({ operation: "head", pathname: "_vitehub/internal.json" })).resolves.toMatchObject({ status: 200 })
    await expect(run({ operation: "get", pathname: "_vitehub/internal.json" })).resolves.toMatchObject({ status: 200 })
    expect((await blob.head("_vitehub/internal.json"))[0]).toBeUndefined()
  })

  it("hides the objects of ViteHub unless asked, and folds a listing into folders", async () => {
    await run({ data: Buffer.from("a").toString("base64"), operation: "put", pathname: "docs/a.txt" })
    await blob.put("_vitehub/internal.json", "b")
    expect((await run({ operation: "list" })).body.items).toEqual([expect.objectContaining({ pathname: "docs/a.txt" })])
    expect((await run({ operation: "list", showVitehub: true })).body.items).toHaveLength(2)
    const folded = await run({ folded: true, operation: "list" })
    expect(folded.body).toMatchObject({ items: [], folders: ["docs"] })
  })

  it("orders the folders of a folded listing by code unit", async () => {
    for (const folder of ["a", "B", "_", "\u00E4", "Z"]) await blob.put(`${folder}/file.txt`, "x")
    expect((await run({ folded: true, operation: "list" })).body).toMatchObject({ folders: ["B", "Z", "_", "a", "\u00E4"] })
  })

  it.each([false, true])("counts folders toward a full provider page (with file: %s)", async withFile => {
    const [error, object] = await blob.put("a.txt", "a")
    expect(error).toBeUndefined()
    const folders = withFile ? ["docs/"] : ["docs/", "images/"]
    const list = vi.spyOn(blob, "list").mockResolvedValue([undefined, {
      items: withFile ? [object!] : [], cursor: "next-page", folders, }])
    const result = await run({ folded: true, limit: 2, operation: "list" })
    expect(result).toMatchObject({ status: 200, body: { cursor: "next-page", folders: folders.map(folder => folder.slice(0, -1)), limit: 2 } })
    expect(result.body.items).toHaveLength(withFile ? 1 : 0)
    expect(list).toHaveBeenCalledExactlyOnceWith({ folded: true, limit: 2, prefix: "" })
  })

  it("refills only the remaining entries after hiding a provider folder", async () => {
    const list = vi.spyOn(blob, "list")
      .mockResolvedValueOnce([undefined, { items: [], cursor: "page-2", folders: ["_vitehub/", "docs/"] }])
      .mockResolvedValue([undefined, { items: [], cursor: "page-3", folders: ["images/"] }])
    await expect(run({ folded: true, limit: 2, operation: "list" })).resolves.toMatchObject({
      status: 200, body: { items: [], cursor: "page-3", folders: ["docs", "images"], limit: 2 },
    })
    expect(list).toHaveBeenCalledTimes(2)
    expect(list).toHaveBeenNthCalledWith(2, { cursor: "page-2", folded: true, limit: 1, prefix: "" })
  })

  it("answers only to a call whose access includes the blob section", async () => {
    const call = (sections: "all" | readonly string[]) => registry.call("blob.put", { data: Buffer.from("x").toString("base64"), pathname: "guarded.txt" }, { app: { access: { mode: "app", sections }, user: null }, caller: "http" })
    expect(await call(["kv"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(await blob.head("guarded.txt")).toEqual([undefined, null])
    expect(await call(["blob"])).toMatchObject({ ok: true, output: { created: true } })
  })

  it("marks the upload as a write and the delete as destructive", () => {
    expect(blobOperations.map(operation => [operation.name, operation.kind])).toEqual([
      ["blob.list", "read"], ["blob.head", "read"], ["blob.get", "read"], ["blob.put", "write"], ["blob.delete", "destructive"], ["blob.media", "read"], ["blob.variants", "read"],
    ])
  })

  it("reports a disabled Blob runtime", async () => {
    setBlobRuntimeConfig(false)
    await expect(run({ operation: "list" })).resolves.toMatchObject({ body: { error: { code: "BLOB_DISABLED", fix: expect.stringContaining("`vitehub()`") } }, status: 409 })
    await expect(run({ operation: "delete", pathnames: ["a.txt"] })).resolves.toMatchObject({ body: { error: { code: "BLOB_DISABLED" } }, status: 409 })
  })

  it("accepts 100 long pathnames over HTTP beyond the default 64 KiB limit", async () => {
    const handler = createStandaloneOperationHandler([{ operations: blobOperations, plugin: "blob" }], "/project")
    const pathnames = Array.from({ length: 100 }, (_, index) => `${"directory/".repeat(70)}${index}.txt`)
    const request = Object.assign(new Request("http://localhost/_vitehub/rpc/blob.delete", {
      body: JSON.stringify({ pathnames }),
      headers: { "content-type": "application/json", "x-vitehub-console": "1" },
      method: "POST",
    }), { ip: "127.0.0.1" })
    const response = await handler.fetch(request)
    expect(await response.json()).toMatchObject({ ok: true, output: { processed: 100, pathnames } })
  })

  it("deletes multiple blobs in one batch and validates input, reserved paths, and store scope", async () => {
    await run({ data: b64("a"), operation: "put", pathname: "batch/a.txt", store: "media" })
    await run({ data: b64("b"), operation: "put", pathname: "batch/b.txt", store: "media" })
    await run({ data: b64("c"), operation: "put", pathname: "batch/c.txt", store: "default" })
    await blob.put("_vitehub/internal.json", "{}")

    await expect(run({ operation: "delete" })).resolves.toMatchObject({ body: { error: { code: "WHOCALLS_INVALID_INPUT" } }, status: 400 })
    await expect(run({ operation: "delete", pathname: "batch/a.txt", pathnames: ["batch/b.txt"] })).resolves.toMatchObject({ body: { error: { code: "WHOCALLS_INVALID_INPUT" } }, status: 400 })
    await expect(run({ operation: "delete", pathnames: [] })).resolves.toMatchObject({ body: { error: { code: "WHOCALLS_INVALID_INPUT" } }, status: 400 })
    await expect(run({ operation: "delete", pathnames: Array.from({ length: 101 }, (_, index) => `f-${index}.txt`) })).resolves.toMatchObject({ body: { error: { code: "WHOCALLS_INVALID_INPUT" } }, status: 400 })
    await expect(run({ operation: "delete", pathnames: ["batch/a.txt", "_vitehub/internal.json"], store: "media" })).resolves.toMatchObject({ body: { error: { code: "BLOB_RESERVED_PATH" } }, status: 403 })
    await expect(run({ operation: "delete", pathnames: ["batch/a.txt"], store: "nope" })).resolves.toMatchObject({ body: { error: { code: "BLOB_STORE_NOT_FOUND" } }, status: 404 })

    const mediaEditor = { access: { mode: "auth", sections: ["blob:media"] }, user: null } as const
    expect(await registry.call("blob.delete", { pathnames: ["batch/c.txt"], store: "default" }, { app: mediaEditor, caller: "ui" })).toMatchObject({
      failure: { code: "WHOCALLS_NOT_ALLOWED" },
      ok: false,
    })

    const del = vi.spyOn(blob, "store")
    const batch = await run({ operation: "delete", pathnames: ["batch/a.txt", "batch/b.txt"], store: "media" })
    expect(batch).toEqual({
      body: { processed: 2, pathnames: ["batch/a.txt", "batch/b.txt"], store: "media" },
      status: 200,
    })
    expect(del).toHaveBeenCalledWith("media")
    const missing = ["batch/a.txt", "batch/a.txt"]
    await expect(run({ operation: "delete", pathnames: missing, store: "media" })).resolves.toEqual({
      body: { processed: 2, pathnames: missing, store: "media" },
      status: 200,
    })
    expect((await run({ operation: "list", store: "media" })).body.items).toEqual([])
    expect((await run({ operation: "get", pathname: "batch/c.txt", store: "default" })).status).toBe(200)
    expect((await blob.head("_vitehub/internal.json"))[1]).not.toBeNull()
  })
})

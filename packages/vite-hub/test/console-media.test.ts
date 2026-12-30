import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"

import { setBlobRuntimeConfig } from "@vite-hub/blob/runtime/state"
import { build } from "esbuild"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createDriver } from "../../blob/src/drivers/fs.ts"
import { createBlobStorage } from "../../blob/src/storage.ts"
import { consoleState, consoleStateKey } from "../src/console/internal.ts"
import { consoleRpcHeader } from "../src/console/runtime/rpc.ts"
import { consoleOperationAccess, installConsoleAccess, withConsoleAccess } from "../src/console/runtime/server/access.ts"
import { installConsoleBlob } from "../src/console/runtime/server/blob.ts"
import { installConsoleDocuments } from "../src/console/runtime/server/documents.ts"
import { mediaConsoleOperations } from "../src/blob/console/operations.ts"
import { consoleMediaName, maximumConsoleMediaUploadBytes, uploadConsoleMedia } from "../src/blob/console/media.ts"
import { handleConsoleRpcRequest } from "../src/console/runtime/server/rpc.ts"
import { installConsoleSections } from "../src/console/runtime/server/sections.ts"

import type { BlobStorage } from "@vite-hub/blob"
import type { ConsoleDocumentActions, ConsoleMediaAccess } from "../src/console/runtime/server/documents.ts"
import { installViteHubConsoleOperations } from "./support/console-operations.ts"
import { requestEvent } from "./console-event.ts"
import { operationRpcResponseResult } from "./support/operation-rpc.ts"

const policyKey = Symbol.for("vitehub.console.access")
const keys = [consoleStateKey, policyKey]

const roles: Record<string, ConsoleMediaAccess> = {
  editor: { manage: true, read: true, write: true },
  reader: { manage: false, read: true, write: false },
  stranger: { manage: false, read: false, write: false },
  writer: { manage: false, read: true, write: true },
}

let directory: string
let storage: BlobStorage
let role = "editor"
const references = vi.fn((input: unknown) => ({ input, references: {} }))

function actions(): ConsoleDocumentActions {
  const unused = () => {
    throw new Error("unused")
  }
  return {
    collections: () => [],
    get: unused,
    list: unused,
    mediaAccess: () => roles[role]!,
    overview: unused,
    preview: unused,
    publish: unused,
    raw: unused,
    references,
    remove: unused,
    rename: unused,
    resolve: unused,
    restore: unused,
    revisions: unused,
    save: unused,
    schedule: unused,
    search: unused,
    session: unused,
    sessions: unused,
    purge: unused,
    trash: unused,
    unschedule: unused,
  }
}

function install(sections: readonly string[] = ["content", "blob"]): void {
  installConsoleSections("/app", sections)
  installConsoleDocuments("/app", { content: { actions: () => actions(), load: async () => ({}) } })
  installConsoleBlob("/app", storage)
}

async function respond(request: Request): Promise<{ body: Record<string, unknown>, status: number }> {
  const response = await withConsoleAccess((_event, access) => handleConsoleRpcRequest(request, { access }), { anySection: true })(requestEvent(request))
  return { body: Object(await operationRpcResponseResult(response)), status: response.status }
}

function media(action: string, body: Record<string, unknown> = {}, section = "content") {
  return respond(new Request("http://localhost/_vitehub/rpc/media.action", {
    body: JSON.stringify({ action, body, section }),
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
    method: "POST",
  }))
}

async function call(operation: string, input: Record<string, unknown>, headers: Record<string, string> = {}) {
  return respond(new Request(`http://localhost/_vitehub/rpc/${operation}`, {
    body: JSON.stringify(input),
    headers: { "content-type": "application/json", [consoleRpcHeader]: "1", ...headers },
    method: "POST",
  }))
}

async function entry(file: File, alt?: string) {
  return { data: Buffer.from(await file.arrayBuffer()).toString("base64"), filename: file.name, ...(alt ? { alt } : {}), ...(file.type ? { contentType: file.type } : {}) }
}

async function uploadMany(files: { alt?: string, file: File }[], folder?: string, headers: Record<string, string> = {}, section = "content") {
  const entries = await Promise.all(files.map(({ alt, file }) => entry(file, alt)))
  return call("media.upload", { files: entries, section, ...(folder ? { folder } : {}) }, headers)
}

async function upload(fields: { file: File, folder?: string }, headers: Record<string, string> = {}, section = "content") {
  const response = await uploadMany([{ file: fields.file }], fields.folder, headers, section)
  const uploads: unknown = Object(response.body.value).uploads
  const first = Array.isArray(uploads) ? uploads[0] : undefined
  return first ? { ...response, body: { ...response.body, value: first } } : response
}

function file(name: string, text: string, type = "text/plain"): File {
  return new File([text], name, { type })
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "vitehub-console-media-"))
  storage = createBlobStorage(createDriver({ base: directory, driver: "fs" }), "default", { images: false, url: pathname => `/_vitehub/blob/${pathname}` })
  setBlobRuntimeConfig({ images: false, serve: { route: "/_vitehub/blob", store: "default" }, store: { base: directory, driver: "fs" } })
  role = "editor"
  references.mockClear()
  installConsoleAccess({ mode: "open" })
  install()
})

afterEach(async () => {
  for (const key of keys) Reflect.deleteProperty(globalThis, key)
  setBlobRuntimeConfig(undefined)
  await rm(directory, { force: true, recursive: true })
})

beforeEach(async () => {
  await installViteHubConsoleOperations()
})

describe("Console media library", () => {
  it("serves Content media operations while navigation shows only Setup", async () => {
    installConsoleSections("/app", ["setup", "content", "blob"], ["setup"])
    const navigation = await respond(new Request("http://localhost/_vitehub/rpc/sections.list", {
      body: JSON.stringify({}),
      headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
      method: "POST",
    }))
    expect(navigation).toMatchObject({ status: 200, body: { ok: true, value: { sections: ["setup"] } } })
    await expect(media("info")).resolves.toMatchObject({ status: 200, body: { ok: true, value: { store: "default", access: roles.editor } } })
  })

  it("keeps manual screens editable without granting optimization or bypassing read-only access", async () => {
    await upload({ file: file("cover.jpg", "photo", "image/jpeg") })
    const screens = { mobile: 480, desktop: 1440 }
    const pathname = "cover.jpg"
    await expect(media("update", { pathname, screens })).resolves.toMatchObject({ status: 200, body: { value: { screens } } })
    await expect(media("update", { pathname, quality: 90 })).resolves.toMatchObject({ status: 400 })
    await expect(media("update", { pathname, screens: { mobile: -1 } })).resolves.toMatchObject({ status: 400 })
    role = "reader"
    await expect(media("update", { pathname, screens: null })).resolves.toMatchObject({ status: 403 })
    await expect(media("get", { pathname })).resolves.toMatchObject({ status: 200, body: { value: { screens } } })
  })

  it("names uploads for URLs and Markdown", () => {
    expect(consoleMediaName("Launch Day (final).PNG")).toBe("launch-day-final.png")
    expect(consoleMediaName("Café crème.jpg")).toBe("cafe-creme.jpg")
    expect(consoleMediaName("  ..hidden  ")).toBe("hidden")
  })

  it("uploads into a folder without overwriting, and reuses stored bytes", async () => {
    const first = await upload({ file: file("Cover Photo.txt", "one"), folder: "posts" })
    expect(first).toMatchObject({ status: 200, body: { ok: true, value: { duplicate: false, file: { name: "cover-photo.txt", pathname: "posts/cover-photo.txt", url: "/_vitehub/blob/posts/cover-photo.txt" } } } })
    await expect(upload({ file: file("cover photo.txt", "two"), folder: "posts" })).resolves.toMatchObject({ body: { value: { duplicate: false, file: { pathname: "posts/cover-photo-2.txt" } } } })
    await expect(upload({ file: file("again.txt", "one") })).resolves.toMatchObject({ body: { value: { duplicate: true, file: { pathname: "posts/cover-photo.txt" } } } })
  })

  it("uploads several files in one call, with alt text, and returns each record", async () => {
    const response = await uploadMany([{ alt: "A cat", file: file("cat.txt", "cat") }, { file: file("dog.txt", "dog") }, { alt: "Ignored", file: file("cat-again.txt", "cat") }], "pets")
    expect(response).toMatchObject({ status: 200, body: { ok: true, value: { uploads: [
      { duplicate: false, file: { alt: "A cat", pathname: "pets/cat.txt", url: "/_vitehub/blob/pets/cat.txt" } },
      { duplicate: false, file: { pathname: "pets/dog.txt", size: 3 } },
      { duplicate: true, file: { alt: "A cat", pathname: "pets/cat.txt" } },
    ] } } })
  })

  it("refuses a call with too many files, or too many bytes in total, before it stores any", async () => {
    const small = await entry(file("a.txt", "a"))
    await expect(call("media.upload", { files: Array.from({ length: 21 }, () => small), section: "content" })).resolves.toMatchObject({ status: 400 })
    await expect(call("media.upload", { files: [], section: "content" })).resolves.toMatchObject({ status: 400 })
    const half = Buffer.alloc(20 * 1024 * 1024, 1).toString("base64")
    const other = Buffer.alloc(20 * 1024 * 1024, 2).toString("base64")
    await expect(call("media.upload", { files: [{ data: half, filename: "one.bin" }, { data: other, filename: "two.bin" }], section: "content" })).resolves.toMatchObject({ status: 413 })
    await expect(media("list")).resolves.toMatchObject({ body: { value: { items: [] } } })
  })

  it.each(["📷", "_vitehub"])("refuses filename %j before storing any file in the batch", async (filename) => {
    await expect(uploadMany([{ file: file("cover.jpg", "cover") }, { file: file(filename, "invalid") }])).resolves.toMatchObject({ body: { code: "MEDIA_INPUT" }, status: 400 })
    await expect(media("list")).resolves.toMatchObject({ body: { value: { items: [] } } })
  })

  it.each([undefined, ""])("keeps existing alt text %j unchanged on duplicate uploads", async (alt) => {
    await upload({ file: file("original.txt", "original") })
    if (alt !== undefined) await expect(storage.media.update("original.txt", { alt })).resolves.toMatchObject([undefined, { alt }])
    await expect(uploadMany([{ alt: "New description", file: file("duplicate.txt", "original") }])).resolves.toMatchObject({ status: 200, body: { value: { uploads: [{ duplicate: true, file: { pathname: "original.txt" } }] } } })
    const [error, record] = await storage.media.get("original.txt")
    expect(error).toBeFalsy()
    expect(record?.alt).toBe(alt)
  })

  it("runs media.crop for a crop image, and refuses a file that is not an image", async () => {
    await upload({ file: file("a.txt", "a") })
    await media("update", { crops: { phone: { aspect: "9:16" } }, pathname: "a.txt" })
    await expect(call("media.crop", { ...await entry(file("a-phone.txt", "phone")), crop: "phone", pathname: "a.txt", section: "content" })).resolves.toMatchObject({ body: { code: "BLOB_MEDIA_ARGUMENT_INVALID" }, status: 400 })
  })

  it("keeps media.upload open to MCP, and media.crop and media.action closed", () => {
    const byName = new Map(mediaConsoleOperations.map(operation => [operation.name, operation]))
    expect(byName.get("media.upload")?.exclude?.mcp).toBeUndefined()
    expect(byName.get("media.upload")?.kind).toBe("write")
    expect(byName.get("media.crop")?.exclude?.mcp).toEqual(expect.any(String))
    expect(byName.get("media.action")?.exclude?.mcp).toEqual(expect.any(String))
  })

  it("stores a 32 MiB upload with a 256 MiB heap", async () => {
    const root = resolve(import.meta.dirname, "..")
    const result = await build({
      bundle: true,
      format: "esm",
      packages: "external",
      platform: "node",
      write: false,
      stdin: { resolveDir: root, contents: `
      import assert from "node:assert/strict"
      import { setBlobRuntimeConfig } from "@vite-hub/blob/runtime/state"
      import { createDriver } from "../blob/src/drivers/fs.ts"
      import { createBlobStorage } from "../blob/src/storage.ts"
      import { consoleOperationAccess, installConsoleAccess } from "./src/console/runtime/server/access.ts"
      import { installConsoleBlob } from "./src/console/runtime/server/blob.ts"
      import { installConsoleDocuments } from "./src/console/runtime/server/documents.ts"
      import { maximumConsoleMediaUploadBytes, uploadConsoleMedia } from "./src/blob/console/media.ts"
      import { installConsoleSections } from "./src/console/runtime/server/sections.ts"

      const base = process.argv.at(-1)
      const storage = createBlobStorage(createDriver({ base, driver: "fs" }), "default", { images: false })
      setBlobRuntimeConfig({ images: false, store: { base, driver: "fs" } })
      installConsoleSections(base, ["content", "blob"])
      installConsoleBlob(base, storage)
      installConsoleDocuments(base, { content: { load: async () => ({}), actions: () => ({ mediaAccess: () => ({ manage: true, read: true, write: true }) }) } })
      installConsoleAccess({ mode: "open" })
      const access = await consoleOperationAccess({ app: { access: { mode: "agent", sections: "all" }, user: null }, caller: "agent" })
      const data = Buffer.alloc(maximumConsoleMediaUploadBytes, 120).toString("base64")
      const { uploads: [result] } = await uploadConsoleMedia({ files: [{ data, filename: "valid.bin", contentType: "application/octet-stream" }], section: "content" }, access)
      assert.equal(result.duplicate, false)
      assert.equal(result.file.size, maximumConsoleMediaUploadBytes)
      const [error, stored] = await storage.get(result.file.pathname)
      assert.equal(error, undefined)
      assert(stored)
      const bytes = new Uint8Array(await stored.arrayBuffer())
      assert.equal(bytes.length, maximumConsoleMediaUploadBytes)
      assert(bytes.every(byte => byte === 120))
      console.log("stored 32 MiB")
      ` },
    })
    const execution = promisify(execFile)(process.execPath, ["--max-old-space-size=256", "--input-type=module", "-", directory], { cwd: root, timeout: 30_000 })
    execution.child.stdin?.end(result.outputFiles[0]!.text)
    const { stdout } = await execution
    expect(stdout.trim()).toBe("stored 32 MiB")
  }, 40_000)

  it("lists one folder level and hides folder markers and ViteHub folders", async () => {
    await storage.put("vitehub/workspace-history/abc", "history")
    await media("createFolder", { name: "Blog Heroes" })
    await upload({ file: file("a.txt", "a") })
    await upload({ file: file("b.txt", "b"), folder: "blog-heroes" })
    const root = await media("list")
    expect(root.body.value).toMatchObject({
      access: roles.editor,
      folder: "",
      folders: ["blog-heroes"],
      items: [{ pathname: "a.txt" }],
      served: "/_vitehub/blob/",
      store: "default",
    })
    await expect(media("list", { folder: "blog-heroes" })).resolves.toMatchObject({ body: { value: { folder: "blog-heroes", folders: [], items: [{ pathname: "blog-heroes/b.txt" }] } } })
    await expect(media("list", { search: "B." })).resolves.toMatchObject({ body: { value: { folders: [], items: [{ pathname: "blog-heroes/b.txt" }] } } })
    await expect(media("list", { search: "history" })).resolves.toMatchObject({ body: { value: { items: [] } } })
    await expect(media("info")).resolves.toMatchObject({ body: { value: { access: roles.editor, served: "/_vitehub/blob/", store: "default" } } })
  })

  it("preserves updated details when moving and renaming a file", async () => {
    await upload({ file: file("a.txt", "a") })
    await expect(media("update", { alt: "  ", caption: "A note", pathname: "a.txt" })).resolves.toMatchObject({ body: { value: { caption: "A note", pathname: "a.txt" } } })
    const moved = await media("move", { moves: [{ from: "a.txt", to: "notes/Renamed File.txt" }, { from: "missing.txt", to: "notes/missing.txt" }] })
    expect(moved.body.value).toMatchObject({ failed: [{ pathname: "missing.txt" }], moved: [{ caption: "A note", pathname: "notes/renamed-file.txt" }] })
  })

  it("moves a folder and requires force to delete it while nonempty", async () => {
    await upload({ file: file("a.txt", "a"), folder: "notes" })
    await expect(media("moveFolder", { from: "notes", to: "Archive" })).resolves.toMatchObject({ body: { value: { moved: 1, path: "archive" } } })
    await expect(media("removeFolder", { path: "archive" })).resolves.toMatchObject({ body: { code: "BLOB_CONFLICT" }, status: 409 })
    await expect(media("removeFolder", { force: true, path: "archive" })).resolves.toMatchObject({ body: { value: { removed: 1 } } })
  })

  it("returns 404 after deleting a file", async () => {
    await upload({ file: file("b.txt", "b") })
    await expect(media("remove", { pathnames: ["b.txt"] })).resolves.toMatchObject({ body: { value: { failed: [], removed: ["b.txt"] } } })
    await expect(media("get", { pathname: "b.txt" })).resolves.toMatchObject({ status: 404 })
  })

  it("asks the section owner which documents use files", async () => {
    await expect(media("usage", { pathnames: ["a.txt", "b.txt"] })).resolves.toMatchObject({ body: { value: { input: { pathnames: ["a.txt", "b.txt"] } } } })
    expect(references).toHaveBeenCalledOnce()
  })

  it("lets writers upload and describe files, and leaves moves and deletes to publishers", async () => {
    await upload({ file: file("a.txt", "a") })
    role = "writer"
    await expect(upload({ file: file("b.txt", "b") })).resolves.toMatchObject({ status: 200 })
    await expect(media("update", { alt: "Alt", pathname: "a.txt" })).resolves.toMatchObject({ status: 200 })
    await expect(media("createFolder", { name: "drafts" })).resolves.toMatchObject({ status: 200 })
    for (const [action, body] of [["move", { moves: [{ from: "a.txt", to: "b/a.txt" }] }], ["remove", { pathnames: ["a.txt"] }], ["moveFolder", { from: "drafts", to: "x" }], ["removeFolder", { path: "drafts" }]] as const) {
      await expect(media(action, body), action).resolves.toMatchObject({ body: { code: "MEDIA_FORBIDDEN" }, status: 403 })
    }
    role = "reader"
    await expect(media("list")).resolves.toMatchObject({ status: 200 })
    await expect(upload({ file: file("c.txt", "c") })).resolves.toMatchObject({ body: { code: "MEDIA_FORBIDDEN" }, status: 403 })
    await expect(media("update", { alt: "Alt", pathname: "a.txt" })).resolves.toMatchObject({ status: 403 })
    role = "stranger"
    await expect(media("list")).resolves.toMatchObject({ body: { code: "MEDIA_FORBIDDEN" }, status: 403 })
  })

  it("needs the section in the Console access and Blob in the project", async () => {
    installConsoleAccess({ authorize: () => ({ sections: ["kv"] }), mode: "open" })
    await expect(media("list")).resolves.toMatchObject({ status: 403 })
    await expect(upload({ file: file("a.txt", "a") })).resolves.toMatchObject({ status: 403 })
    installConsoleAccess({ authorize: () => ({ sections: ["content"] }), mode: "open" })
    await expect(media("list")).resolves.toMatchObject({ status: 200 })
    install(["content"])
    await expect(media("list")).resolves.toMatchObject({ status: 404 })
  })

  it("rejects media actions and uploads when Blob was not installed", async () => {
    delete consoleState().blob
    const failure = {
      body: { message: "The media library needs Blob. Enable Blob in the ViteHub config." },
      status: 404,
    }
    await expect(media("list")).resolves.toMatchObject(failure)
    await expect(upload({ file: file("a.txt", "a") })).resolves.toMatchObject(failure)
  })

  it("keeps the picker on the served store for an editor with a store grant", async () => {
    const siteDirectory = await mkdtemp(join(tmpdir(), "vitehub-console-media-site-"))
    try {
      const site = createBlobStorage(createDriver({ base: siteDirectory, driver: "fs" }), "media", { images: false, url: pathname => `/media/${pathname}` })
      installConsoleBlob("/app", { ...storage, store: (name: string) => name === "media" ? site : storage }, ["default", "media"])
      setBlobRuntimeConfig({ images: false, serve: { route: "/media", store: "media" }, store: { base: directory, driver: "fs" }, stores: { default: { base: directory, driver: "fs" }, media: { base: siteDirectory, driver: "fs" } } })
      installConsoleAccess({ authorize: () => ({ sections: ["content", "comments", "blob:media"] }), mode: "open" })
      await expect(media("info")).resolves.toMatchObject({ body: { value: { served: "/media/", store: "media" } }, status: 200 })
      await expect(upload({ file: file("Hero.txt", "hero"), folder: "guides" })).resolves.toMatchObject({ body: { value: { file: { pathname: "guides/hero.txt", url: "/media/guides/hero.txt" } } }, status: 200 })
      await expect(media("list", { folder: "guides" })).resolves.toMatchObject({ body: { value: { items: [{ pathname: "guides/hero.txt" }], store: "media" } }, status: 200 })
      expect(await storage.head("guides/hero.txt")).toEqual([undefined, null])
    }
    finally {
      await rm(siteDirectory, { force: true, recursive: true })
    }
  })

  it("rejects cross-site and oversized uploads, and unknown actions", async () => {
    await expect(upload({ file: file("a.txt", "a") }, { origin: "https://evil.example" })).resolves.toMatchObject({ status: 403 })
    const huge = new Request("http://localhost/_vitehub/rpc/media.upload", { body: JSON.stringify({ files: [{ data: "A".repeat(45 * 1024 * 1024) }] }), headers: { "content-type": "application/json", [consoleRpcHeader]: "1" }, method: "POST" })
    await expect(respond(huge)).resolves.toMatchObject({ body: { code: "WHOCALLS_BODY_TOO_LARGE" }, status: 413 })
    const malformed = new Request("http://localhost/_vitehub/rpc/media.upload", {
      body: JSON.stringify({ files: [{ data: "not base64", filename: "a.txt" }], section: "content" }),
      headers: { "content-type": "application/json", [consoleRpcHeader]: "1" },
      method: "POST",
    })
    await expect(respond(malformed)).resolves.toMatchObject({ body: { code: "MEDIA_INPUT" }, status: 400 })
    await expect(media("collections")).resolves.toMatchObject({ status: 400 })
    await expect(media("list", { folder: "_vitehub/media" })).resolves.toMatchObject({ body: { value: { items: [] } } })
    await expect(upload({ file: file("a.txt", "a"), folder: "vitehub" })).resolves.toMatchObject({ status: 400 })
  })

  it("rejects paths that traverse above the media store", async () => {
    await expect(media("createFolder", { name: "../outside" })).resolves.toMatchObject({ status: 400 })
    await expect(media("remove", { pathnames: ["../a.txt"] })).resolves.toMatchObject({ status: 400 })
    await expect(upload({ file: file("a.txt", "a"), folder: "posts/../../outside" })).resolves.toMatchObject({ status: 400 })
  })

  it("keeps overlapping move chains sequential while preserving order for bulk moves and deletes", async () => {
    await uploadMany([
      { file: file("a.txt", "alpha") },
      { file: file("b.txt", "beta") },
      { file: file("x.txt", "ex") },
      { file: file("y.txt", "why") },
    ])
    const chained = await media("move", {
      moves: [
        { from: "b.txt", to: "c.txt" },
        { from: "a.txt", to: "b.txt" },
      ],
    })
    expect(chained.body.value).toMatchObject({
      failed: [],
      moved: [{ pathname: "c.txt" }, { pathname: "b.txt" }],
    })
    const [, movedB] = await storage.get("b.txt")
    const [, movedC] = await storage.get("c.txt")
    expect(await movedB?.text()).toBe("alpha")
    expect(await movedC?.text()).toBe("beta")

    const parallelMove = await media("move", {
      moves: [
        { from: "x.txt", to: "moved/x.txt" },
        { from: "missing.txt", to: "moved/missing.txt" },
        { from: "y.txt", to: "moved/y.txt" },
      ],
    })
    expect(parallelMove.body.value).toMatchObject({
      failed: [{ pathname: "missing.txt" }],
      moved: [{ pathname: "moved/x.txt" }, { pathname: "moved/y.txt" }],
    })

    const removed = await media("remove", { pathnames: ["moved/y.txt", "moved/x.txt", "b.txt", "c.txt"] })
    expect(removed.body.value).toEqual({
      failed: [],
      removed: ["moved/y.txt", "moved/x.txt", "b.txt", "c.txt"],
    })
  })

  it("preserves sequential suffixes across same-name batches and deduped uploads", async () => {
    await upload({ file: file("photo.txt", "existing"), folder: "album" })
    const batch = await uploadMany([
      { file: file("photo.txt", "one") },
      { file: file("photo.txt", "one") },
      { file: file("photo.txt", "two") },
      { file: file("photo.txt", "three") },
    ], "album")
    expect(batch.body.value).toMatchObject({
      uploads: [
        { duplicate: false, file: { pathname: "album/photo-2.txt" } },
        { duplicate: true, file: { pathname: "album/photo-2.txt" } },
        { duplicate: false, file: { pathname: "album/photo-3.txt" } },
        { duplicate: false, file: { pathname: "album/photo-4.txt" } },
      ],
    })
  })

  it("resolves upload collisions with one prefix list reused across the batch and skips list on no collision", async () => {
    const headSpy = vi.spyOn(storage, "head")
    const listSpy = vi.spyOn(storage, "list")

    await expect(upload({ file: file("fresh.txt", "fresh"), folder: "gallery" })).resolves.toMatchObject({
      body: { value: { duplicate: false, file: { pathname: "gallery/fresh.txt" } } },
      status: 200,
    })
    expect(headSpy.mock.calls.filter(([pathname]) => pathname.startsWith("gallery/"))).toEqual([["gallery/fresh.txt"]])
    expect(listSpy.mock.calls.filter(([options]) => options?.prefix?.startsWith("gallery/"))).toEqual([])

    await storage.put("gallery/photo.txt", "existing-1")
    for (let index = 2; index <= 12; index++) {
      await storage.put(`gallery/photo-${index}.txt`, `existing-${index}`)
    }
    headSpy.mockClear()
    listSpy.mockClear()

    const response = await uploadMany(
      Array.from({ length: 5 }, (_, index) => ({ file: file("photo.txt", `batch-payload-${index}`) })),
      "gallery",
    )
    expect(response).toMatchObject({
      body: {
        value: {
          uploads: [
            { duplicate: false, file: { pathname: "gallery/photo-13.txt" } },
            { duplicate: false, file: { pathname: "gallery/photo-14.txt" } },
            { duplicate: false, file: { pathname: "gallery/photo-15.txt" } },
            { duplicate: false, file: { pathname: "gallery/photo-16.txt" } },
            { duplicate: false, file: { pathname: "gallery/photo-17.txt" } },
          ],
        },
      },
      status: 200,
    })
    expect(headSpy.mock.calls.filter(([pathname]) => pathname.startsWith("gallery/"))).toEqual([
      ["gallery/photo.txt"],
      ...[13, 14, 15, 16, 17].map(index => [`gallery/photo-${index}.txt`]),
    ])
    expect(listSpy.mock.calls.filter(([options]) => options?.prefix?.startsWith("gallery/"))).toEqual([
      [{ folded: true, limit: 1_000, prefix: "gallery/photo-" }],
    ])
  })

  it("preserves a file moved into a free suffix after the batch listed the folder", async () => {
    await storage.put("gallery/photo.txt", "original")
    await storage.put("other.txt", "moved")
    const put = storage.media.put.bind(storage.media)
    vi.spyOn(storage.media, "put").mockImplementationOnce(async (...args) => {
      const result = await put(...args)
      const [error] = await storage.media.move("other.txt", "gallery/photo-3.txt")
      expect(error).toBeUndefined()
      return result
    })

    const response = await uploadMany([
      { file: file("photo.txt", "first") },
      { file: file("photo.txt", "second") },
    ], "gallery")
    const [, moved] = await storage.get("gallery/photo-3.txt")
    expect(await moved?.text()).toBe("moved")
    expect(response).toMatchObject({
      body: { value: { uploads: [
        { file: { pathname: "gallery/photo-2.txt" } },
        { file: { pathname: "gallery/photo-4.txt" } },
      ] } },
      status: 200,
    })
  })

  it("does not mark a deduplicated target pathname as occupied for later files in the same batch", async () => {
    await upload({ file: file("original.txt", "shared-bytes"), folder: "other" })
    const response = await uploadMany([
      { file: file("dup.txt", "shared-bytes") },
      { file: file("dup.txt", "unique-bytes") },
    ], "gallery")
    expect(response).toMatchObject({
      body: {
        value: {
          uploads: [
            { duplicate: true, file: { pathname: "other/original.txt" } },
            { duplicate: false, file: { pathname: "gallery/dup.txt" } },
          ],
        },
      },
      status: 200,
    })
  })

  it("falls back to head() when the collision prefix list is truncated and throws 409 when all 999 slots are full", async () => {
    await storage.put("big/photo.txt", "seed-1")
    await storage.put("big/photo-2.txt", "seed-2")
    await storage.put("big/photo-3.txt", "seed-3")
    await storage.put("big/photo-4.txt", "seed-4")

    const realHead = storage.head.bind(storage)
    const realList = storage.list.bind(storage)
    const headCalls: string[] = []
    vi.spyOn(storage, "head").mockImplementation((pathname) => {
      headCalls.push(pathname)
      return realHead(pathname)
    })
    vi.spyOn(storage, "list").mockImplementation(async (options) => {
      if (options?.prefix === "big/photo-") {
        const [error, page] = await realList(options)
        if (error) return [error, undefined]
        return [undefined, {
          ...page,
          cursor: "page-2",
          items: page.items.filter(item => item.pathname === "big/photo-2.txt" || item.pathname === "big/photo-3.txt"),
        }]
      }
      if (options?.prefix === "full/photo-") {
        return [undefined, {
          cursor: null,
          folders: [],
          items: Array.from({ length: 998 }, (_, index) => ({
            contentType: "text/plain",
            etag: `"${index}"`,
            metadata: {},
            pathname: `full/photo-${index + 2}.txt`,
            size: 1,
            uploadedAt: new Date("2026-01-01T00:00:00Z"),
          })),
        }]
      }
      return realList(options)
    })

    const response = await uploadMany([
      { file: file("photo.txt", "new-five") },
      { file: file("photo.txt", "new-six") },
    ], "big")
    expect(response).toMatchObject({
      body: {
        value: {
          uploads: [
            { duplicate: false, file: { pathname: "big/photo-5.txt" } },
            { duplicate: false, file: { pathname: "big/photo-6.txt" } },
          ],
        },
      },
      status: 200,
    })
    expect(headCalls).not.toContain("big/photo-2.txt")
    expect(headCalls).not.toContain("big/photo-3.txt")
    expect(headCalls.filter(pathname => pathname === "big/photo-4.txt")).toHaveLength(1)

    await storage.put("full/photo.txt", "seed-full")
    await expect(upload({ file: file("photo.txt", "overflow"), folder: "full" })).resolves.toMatchObject({
      body: { code: "BLOB_CONFLICT" },
      status: 409,
    })
  })

  it("removes bulk pathnames in bounded parallel while preserving removed and failed ordering", async () => {
    const existing = Array.from({ length: 16 }, (_, index) => `rm-${index}.txt`)
    for (const pathname of existing) await storage.put(pathname, pathname)
    const failing = new Set(["locked-a.txt", "locked-b.txt", "locked-c.txt"])
    const pathnames = [
      ...existing.slice(0, 5),
      "locked-a.txt",
      ...existing.slice(5, 11),
      "locked-b.txt",
      ...existing.slice(11),
      "locked-c.txt",
    ]
    const delayByPath = new Map(pathnames.map((pathname, index) => [pathname, (pathnames.length - index) * 2]))
    const realRemove = storage.media.remove.bind(storage.media)
    let inFlight = 0
    let maxInFlight = 0
    vi.spyOn(storage.media, "remove").mockImplementation(async (pathname) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        await new Promise(resolve => setTimeout(resolve, delayByPath.get(pathname) ?? 0))
        if (failing.has(pathname)) throw new Error(`Locked ${pathname}`)
        return await realRemove(pathname)
      }
      finally {
        inFlight--
      }
    })

    const response = await media("remove", { pathnames })
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    expect(response).toMatchObject({
      body: {
        value: {
          failed: [
            { message: "Locked locked-a.txt", pathname: "locked-a.txt" },
            { message: "Locked locked-b.txt", pathname: "locked-b.txt" },
            { message: "Locked locked-c.txt", pathname: "locked-c.txt" },
          ],
          removed: existing,
        },
      },
      status: 200,
    })

    maxInFlight = 0
    await media("remove", { pathnames: ["Gallery/file.txt", "gallery/file.txt"] })
    expect(maxInFlight).toBe(1)
  })

  it("runs disjoint moves in bounded parallel and falls back to sequential for chained or overlapping moves", async () => {
    const disjointMoves = Array.from({ length: 14 }, (_, index) => ({
      from: `src/item-${index}.txt`,
      to: `dst/item-${index}.txt`,
    }))
    for (const entry of disjointMoves) await storage.put(entry.from, entry.from)
    const requestMoves = [
      ...disjointMoves.slice(0, 7),
      { from: "src/missing-mid.txt", to: "dst/missing-mid.txt" },
      ...disjointMoves.slice(7),
    ]

    const realMove = storage.media.move.bind(storage.media)
    let inFlight = 0
    let maxInFlight = 0
    const delayByFrom = new Map(requestMoves.map((entry, index) => [entry.from, (requestMoves.length - index) * 2]))
    vi.spyOn(storage.media, "move").mockImplementation(async (from, to, options) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        await new Promise(resolve => setTimeout(resolve, delayByFrom.get(from) ?? 5))
        return await realMove(from, to, options)
      }
      finally {
        inFlight--
      }
    })

    const disjointResponse = await media("move", { moves: requestMoves })
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    const disjointValue = disjointResponse.body.value as { failed: { pathname: string }[], moved: { pathname: string }[] }
    expect(disjointValue.moved.map(item => item.pathname)).toEqual(disjointMoves.map(entry => entry.to))
    expect(disjointValue.failed).toMatchObject([{ pathname: "src/missing-mid.txt" }])

    maxInFlight = 0
    await media("move", {
      moves: [
        { from: "dst/item-0.txt", to: "Gallery/shared.txt" },
        { from: "dst/item-1.txt", to: "gallery/shared.txt" },
      ],
    })
    expect(maxInFlight).toBe(1)

    await storage.put("chain/a.txt", "payload-a")
    await storage.put("chain/b.txt", "payload-b")
    maxInFlight = 0
    const chainResponse = await media("move", {
      moves: [
        { from: "chain/b.txt", to: "chain/c.txt" },
        { from: "chain/a.txt", to: "chain/b.txt" },
      ],
    })
    expect(maxInFlight).toBe(1)
    expect(chainResponse).toMatchObject({
      body: {
        value: {
          failed: [],
          moved: [{ pathname: "chain/c.txt" }, { pathname: "chain/b.txt" }],
        },
      },
      status: 200,
    })
    const [, movedB] = await storage.get("chain/b.txt")
    const [, movedC] = await storage.get("chain/c.txt")
    expect(await movedB?.text()).toBe("payload-a")
    expect(await movedC?.text()).toBe("payload-b")

    await storage.put("conflict/x.txt", "payload-x")
    await storage.put("conflict/y.txt", "payload-y")
    maxInFlight = 0
    const conflictResponse = await media("move", {
      moves: [
        { from: "conflict/x.txt", to: "conflict/shared.txt" },
        { from: "conflict/y.txt", to: "%63onflict/shared.txt" },
      ],
    })
    expect(maxInFlight).toBe(1)
    expect(conflictResponse).toMatchObject({
      body: {
        value: {
          failed: [{ pathname: "conflict/y.txt" }],
          moved: [{ pathname: "conflict/shared.txt" }],
        },
      },
      status: 200,
    })
    const [, shared] = await storage.get("conflict/shared.txt")
    expect(await shared?.text()).toBe("payload-x")

    await storage.put("dup/z.txt", "payload-z")
    maxInFlight = 0
    const dupSourceResponse = await media("move", {
      moves: [
        { from: "dup/z.txt", to: "dup/z1.txt" },
        { from: "dup/z.txt", to: "dup/z2.txt" },
      ],
    })
    expect(maxInFlight).toBe(1)
    expect(dupSourceResponse).toMatchObject({
      body: {
        value: {
          failed: [{ pathname: "dup/z.txt" }],
          moved: [{ pathname: "dup/z1.txt" }],
        },
      },
      status: 200,
    })
  })

  it("decodes all byte values accurately and strictly rejects invalid base64 padding, chars, and non-ASCII", async () => {
    const allBytes = Uint8Array.from({ length: 256 }, (_, index) => index)
    const validCases = [
      { bytes: new Uint8Array(0), data: "", filename: "empty.bin" },
      { bytes: new Uint8Array([0]), data: "AA==", filename: "one.bin" },
      { bytes: new Uint8Array([0, 255]), data: "AP8=", filename: "two.bin" },
      { bytes: new Uint8Array([1, 2, 3]), data: "AQID", filename: "three.bin" },
      { bytes: allBytes, data: Buffer.from(allBytes).toString("base64"), filename: "all-bytes.bin" },
    ]
    for (const testCase of validCases) {
      const response = await call("media.upload", {
        files: [{ contentType: "application/octet-stream", data: testCase.data, filename: testCase.filename }],
        folder: "b64",
        section: "content",
      })
      expect(response.status, testCase.filename).toBe(200)
      const [error, stored] = await storage.get(`b64/${testCase.filename}`)
      expect(error).toBeUndefined()
      expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(testCase.bytes)
    }

    const invalidCases = [
      "A",
      "AA",
      "AAA",
      "=",
      "==",
      "A=",
      "A==",
      "====",
      "A===",
      "AA=A",
      "AAA=AAAA",
      "AAAA====",
      "AA A",
      "AA\nA",
      "AA!A",
      "AA-A",
      "AA_A",
      "īAAA",
      "AĭAA",
      "café",
    ]
    for (const invalid of invalidCases) {
      await expect(call("media.upload", {
        files: [{ data: invalid, filename: "bad.bin" }],
        folder: "invalid",
        section: "content",
      }), JSON.stringify(invalid)).resolves.toMatchObject({ body: { code: "MEDIA_INPUT" }, status: 400 })
    }

    await expect(call("media.upload", {
      files: [
        { data: "AQID", filename: "first.bin" },
        { data: "AA-A", filename: "second.bin" },
      ],
      folder: "atomic",
      section: "content",
    })).resolves.toMatchObject({ body: { code: "MEDIA_INPUT" }, status: 400 })
    expect(await storage.head("atomic/first.bin")).toEqual([undefined, null])

    const access = await consoleOperationAccess({ app: { access: { mode: "agent", sections: "all" }, user: null }, caller: "agent" })
    const oversizedInvalid = "!".repeat(Math.ceil((maximumConsoleMediaUploadBytes + 3) / 3) * 4)
    await expect(uploadConsoleMedia({
      files: [{ data: oversizedInvalid, filename: "huge-invalid.bin" }],
      section: "content",
    }, access)).rejects.toMatchObject({ code: "MEDIA_INPUT", status: 400 })
  })
})

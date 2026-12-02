import { afterEach, describe, expect, it, vi } from "vitest"
import { BlobNotFoundError, BlobServiceNotAvailable } from "@vercel/blob"
import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { useWorkspace } from "../src/core/use-tools.ts"
import { createWorkspaceSourceResolutionFacade } from "../src/sources/resolution.ts"
import type { WritableWorkspaceFacade } from "../src/core/use.ts"
import { checkGlobCwd, seedGlobCwdStore } from "./glob-cwd-checks.ts"

declare global {
  var __vitehubWorkspaceImportVercelBlobPeer: (() => Promise<unknown>) | undefined
}

const blobMock = vi.hoisted(() => {
  const store = new Map<string, { body: Uint8Array, uploadedAt: Date }>()
  const cache = new Map<string, { body: Uint8Array, uploadedAt: Date }>()
  const pathnameFromUrl = (input: string) => (input.startsWith("https://blob.example/")
    ? input.slice("https://blob.example/".length)
    : input).split("?")[0]

  return {
    clear() {
      store.clear()
      cache.clear()
    },
    del: vi.fn(async (input: string | string[]) => {
      for (const item of Array.isArray(input) ? input : [input]) store.delete(pathnameFromUrl(item))
    }),
    get: vi.fn(async (input: string, options: { access?: "private" | "public", useCache?: boolean } = {}) => {
      const pathname = pathnameFromUrl(input)
      const hasPublicCacheBust = input.includes("?vitehubCacheBust=")
      const bypassCache = options.useCache === false && (options.access !== "public" || hasPublicCacheBust)
      const current = bypassCache ? store.get(pathname) : cache.get(pathname) || store.get(pathname)
      if (current && !bypassCache) cache.set(pathname, current)
      return current
        ? { blob: { contentType: "application/octet-stream", size: current.body.byteLength }, statusCode: 200, stream: new Response(current.body).body }
        : null
    }),
    head: vi.fn(async (pathname: string) => {
      const current = store.get(pathname)
      if (!current) throw new BlobNotFoundError()
      return { pathname, size: current.body.byteLength, uploadedAt: current.uploadedAt, url: `https://blob.example/${pathname}` }
    }),
    list: vi.fn(async ({ prefix = "" }: { prefix?: string }) => ({
      blobs: [...store.entries()]
        .filter(([pathname]) => pathname.startsWith(prefix))
        .map(([pathname, value]) => ({
          pathname,
          size: value.body.byteLength,
          uploadedAt: value.uploadedAt,
          url: `https://blob.example/${pathname}`,
        })),
      cursor: undefined as string | undefined,
      hasMore: false,
    })),
    put: vi.fn(async (pathname: string, body: Blob | Uint8Array | string) => {
      const bytes = typeof body === "string"
        ? new TextEncoder().encode(body)
        : body instanceof Blob
          ? new Uint8Array(await body.arrayBuffer())
          : body
      store.set(pathname, { body: bytes, uploadedAt: new Date("2026-01-01T00:00:00.000Z") })
      return { pathname, size: bytes.byteLength, url: `https://blob.example/${pathname}` }
    }),
  }
})

const vercelBlobModule = {
  BlobNotFoundError,
  del: blobMock.del,
  get: blobMock.get,
  head: blobMock.head,
  list: blobMock.list,
  put: blobMock.put,
}

globalThis.__vitehubWorkspaceImportVercelBlobPeer = async () => vercelBlobModule

afterEach(() => {
  resetWorkspaceRegistry()
  blobMock.clear()
  blobMock.del.mockClear()
  blobMock.get.mockClear()
  blobMock.head.mockClear()
  blobMock.list.mockClear()
  blobMock.put.mockClear()
  delete process.env.BLOB_READ_WRITE_TOKEN
  delete process.env.BLOB_STORE_ID
})

describe("Vercel Blob workspace store", () => {
  it("serializes append calls with equivalent paths through a Source resolution facade", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "append-alias")
    const definition = registerWorkspace("append-alias", { store })
    const base = useWorkspace("append-alias", { mode: "write" })
    const invocation = { context: { entries: () => new Map<string, unknown>().entries(), get: () => undefined, has: () => false, toJSON: () => ({}) } }
    const resolved = (await createWorkspaceSourceResolutionFacade(base, definition, { invocation, overlay: true })).workspace as WritableWorkspaceFacade

    await Promise.all([
      resolved.fs.appendFile("logs/current.txt", "first\n"),
      resolved.fs.appendFile("logs\\current.txt", "second\n"),
    ])

    await expect(resolved.fs.readFile("logs/current.txt")).resolves.toBe("first\nsecond\n")
  })

  it("keeps the file and its descendants on a refused write, then clears stale descendants on success", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const { createWorkspace } = await import("../src/core/workspace.ts")
    const { copyWorkspacePath } = await import("../src/fs-ops.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    const workspace = createWorkspace({ name: "docs", store })
    await workspace.writeFile("docs", "old root", { metadata: { tag: "keep" } })
    await workspace.writeFile("docs/old.md", "old child")
    await workspace.writeFile("draft", "new root")

    blobMock.put.mockRejectedValueOnce(new BlobServiceNotAvailable())
    await expect(copyWorkspacePath(workspace, "draft", "docs", true)).rejects.toThrow()
    await expect(workspace.readFile("docs")).resolves.toBe("old root")
    await expect(workspace.readFile("docs/old.md")).resolves.toBe("old child")
    await expect(workspace.stat("docs")).resolves.toMatchObject({ metadata: { tag: "keep" } })

    await copyWorkspacePath(workspace, "draft", "docs", true)
    await expect(workspace.readFile("docs")).resolves.toBe("new root")
    await expect(workspace.exists("docs/old.md")).resolves.toBe(false)
  })

  it("calls the Vercel SDK without a token when the project has BLOB_STORE_ID", async () => {
    process.env.BLOB_STORE_ID = "store_1"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "********" }, "docs")
    await store.writeFile("notes.md", { path: "notes.md", content: "hello" })
    await expect(store.readFile("notes.md")).resolves.toBeDefined()
    for (const call of [...blobMock.put.mock.calls, ...blobMock.get.mock.calls]) {
      expect(call[call.length - 1]).not.toHaveProperty("token")
    }
    expect(blobMock.put).toHaveBeenCalled()
  })
  it("rejects repeated pagination cursors before looping", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    blobMock.list
      .mockImplementationOnce(async () => ({ blobs: [], cursor: "same", hasMore: true }))
      .mockImplementationOnce(async () => ({ blobs: [], cursor: "same", hasMore: true }))
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    await expect(store.list()).rejects.toThrow("pagination returned a repeated cursor")
    expect(blobMock.list).toHaveBeenCalledTimes(2)
  })
  it.each([
    { label: "missing items", response: { blobs: null } },
    { label: "missing cursor", response: { blobs: [], hasMore: true } },
    { label: "malformed item", response: { blobs: [{ pathname: 42 }] } },
  ])("rejects Vercel Blob list responses with $label", async ({ response }) => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    blobMock.list.mockResolvedValueOnce(response as never)
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")

    await expect(store.list()).rejects.toMatchObject({
      code: "WORKSPACE_R0033",
      message: "Unexpected Vercel Blob list response.",
    })
  })
  it("stops when the provider marks a cursor as terminal", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    blobMock.list.mockResolvedValueOnce({ blobs: [], cursor: "terminal", hasMore: false })
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    await expect(store.list()).resolves.toEqual([])
    expect(blobMock.list).toHaveBeenCalledTimes(2)
  })
  it("loads @vercel/blob again on the next call after a failed load", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const importPeer = globalThis.__vitehubWorkspaceImportVercelBlobPeer
    globalThis.__vitehubWorkspaceImportVercelBlobPeer = async () => {
      globalThis.__vitehubWorkspaceImportVercelBlobPeer = importPeer
      throw new Error("transient @vercel/blob import failure")
    }
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")

    await expect(store.readFile("notes.md")).rejects.toThrow("transient @vercel/blob import failure")
    await expect(store.readFile("notes.md")).resolves.toBeUndefined()
  })

  it("prefers current-root entries over legacy entries", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")

    await blobMock.put(".vitehub/workspaces/docs/files/readme.md", "legacy")
    await blobMock.put("_vitehub/workspaces/docs/files/readme.md", "current")

    await expect(store.list()).resolves.toEqual([
      expect.objectContaining({ path: "readme.md", type: "file", size: 7 }),
    ])
    await expect(store.readFile("readme.md")).resolves.toMatchObject({ content: new TextEncoder().encode("current") })
  })
  it("slices current entries correctly when a custom prefix overlaps the legacy root", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({
      prefix: "_vitehub/workspaces",
      driver: "vercel",
      token: "token",
    }, "docs")

    await blobMock.put("_vitehub/workspaces/_vitehub/workspaces/docs/files/readme.md", "current")

    await expect(store.list()).resolves.toEqual([
      expect.objectContaining({ path: "readme.md", type: "file", size: 7 }),
    ])
  })
  it("detects equal-size content changes in snapshot diffs", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    await store.writeFile("readme.md", { path: "readme.md", content: "before" })
    const snapshot = await store.snapshot()

    await expect(store.diff({ from: snapshot })).resolves.toMatchObject({ entries: [] })
    await store.writeFile("readme.md", { path: "readme.md", content: "after!" })

    await expect(store.diff({ from: snapshot })).resolves.toMatchObject({
      entries: [{ path: "readme.md", type: "modified" }],
    })
  })

  it("round trips file attributes through reads, listings, and stats", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    const file = { content: "before", mediaType: "text/markdown", metadata: { source: "docs", order: 2 }, path: "readme.md" }

    await store.writeFile(file.path, file)

    await expect(store.readFile(file.path)).resolves.toEqual({ ...file, content: new TextEncoder().encode(file.content) })
    await expect(store.list()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ mediaType: file.mediaType, metadata: file.metadata, path: file.path, type: "file" }),
    ]))
    await expect(store.stat(file.path)).resolves.toMatchObject({ mediaType: file.mediaType, metadata: file.metadata, path: file.path, type: "file" })
  })

  it.each([false, true])("serializes writes across Store instances including failed recovery (failure: %s)", async (fail) => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const options = { driver: "vercel" as const, token: "token" }
    const first = createVercelBlobWorkspaceStore(options, "docs")
    const second = createVercelBlobWorkspaceStore(options, "docs")
    const path = "readme.md"
    await first.writeFile(path, { path, content: "original", metadata: { owner: "original" } })
    const put = blobMock.put.getMockImplementation()!
    let enter!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => { enter = resolve })
    const released = new Promise<void>((resolve) => { release = resolve })
    let paused = false
    blobMock.put.mockImplementation(async (...args) => {
      if (args[0].includes("file-attributes") && !paused) {
        paused = true
        enter()
        await released
        if (fail) throw new Error("sidecar unavailable")
      }
      return put(...args)
    })
    try {
      const a = first.writeFile(path, { path, content: "A", metadata: { owner: "A" } })
      const resultA = a.catch(error => error)
      await entered
      let completed = false
      const b = second.writeFile(path, { path, content: "B", metadata: { owner: "B" } }).then(() => { completed = true })
      // Give the second writer a full event-loop turn while A is paused.
      await new Promise(resolve => setTimeout(resolve, 0))
      const completedWhilePaused = completed
      release()
      const result = await resultA
      await b
      await expect(second.readFile(path)).resolves.toEqual({ path, content: new TextEncoder().encode("B"), metadata: { owner: "B" } })
      expect(completedWhilePaused).toBe(false)
      if (fail) expect(result).toBeInstanceOf(Error)
      else expect(result).toBeUndefined()
    }
    finally {
      release()
      blobMock.put.mockImplementation(put)
    }
  })

  it.each([false, true])("retries orphaned sidecar removal (recursive: %s)", async (recursive) => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    const path = "dir/readme.md"
    await store.writeFile(path, { path, content: "bytes", metadata: { owner: "docs" } })
    const del = blobMock.del.getMockImplementation()!
    blobMock.del.mockImplementationOnce(del).mockRejectedValueOnce(new Error("sidecar unavailable"))
    await expect(store.rm(recursive ? "dir" : path, { recursive })).rejects.toThrow("sidecar unavailable")
    await expect(store.readFile(path)).resolves.toBeUndefined()
    await store.rm(recursive ? "dir" : path, { recursive, force: true })
    expect((await blobMock.list({ prefix: "_vitehub/workspaces/docs/" })).blobs).toEqual([])
  })

  it.each(["current", "legacy", "missing", "clear"])("restores %s state when updating attributes fails", async (state) => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    const original = { path: "readme.md", content: "original", mediaType: "text/markdown", metadata: { owner: "original" } }
    if (state === "legacy") {
      await blobMock.put(".vitehub/workspaces/docs/files/readme.md", original.content)
      await blobMock.put(".vitehub/workspaces/docs/.vitehub/file-attributes/readme.md.json", JSON.stringify(original))
    }
    else if (state !== "missing") await store.writeFile(original.path, original)
    const before = await store.readFile(original.path)
    const failure = new Error("sidecar unavailable")
    if (state === "clear") blobMock.del.mockRejectedValueOnce(failure)
    else {
      const put = blobMock.put.getMockImplementation()!
      blobMock.put.mockImplementationOnce(put).mockRejectedValueOnce(failure)
    }

    await expect(store.writeFile(original.path, {
      path: original.path,
      content: "replacement",
      ...(state === "clear" ? {} : { metadata: { owner: "replacement" } }),
    })).rejects.toThrow("sidecar unavailable")
    await expect(store.readFile(original.path)).resolves.toEqual(before)
  })

  it.each([false, true])("retains attributes when byte deletion fails (recursive: %s)", async (recursive) => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    const file = { path: "dir/readme.md", content: "original", mediaType: "text/markdown", metadata: { owner: "original" } }
    await store.writeFile(file.path, file)
    blobMock.del.mockRejectedValueOnce(new Error("byte deletion failed"))

    await expect(store.rm(recursive ? "dir" : file.path, { recursive })).rejects.toThrow("byte deletion failed")
    await expect(store.readFile(file.path)).resolves.toMatchObject({ mediaType: file.mediaType, metadata: file.metadata })
    await store.rm(recursive ? "dir" : file.path, { recursive })
    await expect(store.readFile(file.path)).resolves.toBeUndefined()
  })

  it("scopes current and legacy attribute listings to the requested subtree", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    await store.writeFile("dir/current.md", { path: "dir/current.md", content: "current", metadata: { root: "current" } })
    await blobMock.put(".vitehub/workspaces/docs/files/dir/legacy.md", "legacy")
    await blobMock.put(".vitehub/workspaces/docs/.vitehub/file-attributes/dir/legacy.md.json", JSON.stringify({ metadata: { root: "legacy" } }))

    expect(await store.list("dir")).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "dir/current.md", metadata: { root: "current" } }),
      expect.objectContaining({ path: "dir/legacy.md", metadata: { root: "legacy" } }),
    ]))
    const attributePrefixes = blobMock.list.mock.calls.map(([options]) => options.prefix).filter(prefix => prefix?.includes("file-attributes"))
    expect(attributePrefixes.toSorted()).toEqual([
      ".vitehub/workspaces/docs/.vitehub/file-attributes/dir/",
      "_vitehub/workspaces/docs/.vitehub/file-attributes/dir/",
    ])
  })

  it.each(["current", "legacy"])("keeps %s bytes paired with attributes from the same root", async (root) => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    const selectedRoot = root === "current" ? "_vitehub/workspaces/docs" : ".vitehub/workspaces/docs"
    const otherRoot = root === "current" ? ".vitehub/workspaces/docs" : "_vitehub/workspaces/docs"
    await blobMock.put(`${selectedRoot}/files/readme.md`, root)
    await blobMock.put(`${otherRoot}/.vitehub/file-attributes/readme.md.json`, JSON.stringify({ mediaType: "text/stale", metadata: { stale: true } }))

    await expect(store.readFile("readme.md")).resolves.toEqual({ path: "readme.md", content: new TextEncoder().encode(root) })
    expect(await store.stat("readme.md")).not.toHaveProperty("metadata")
    expect(await store.stat("readme.md")).not.toHaveProperty("mediaType")
    expect((await store.list())[0]).not.toHaveProperty("metadata")

    const attributes = { mediaType: "text/markdown", metadata: { root } }
    await blobMock.put(`${selectedRoot}/.vitehub/file-attributes/readme.md.json`, JSON.stringify(attributes))
    await expect(store.readFile("readme.md")).resolves.toMatchObject(attributes)
    await expect(store.stat("readme.md")).resolves.toMatchObject(attributes)
    await expect(store.list()).resolves.toEqual([expect.objectContaining(attributes)])
  })

  it("downloads listing attributes concurrently with a bounded limit and current-root precedence", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    for (let index = 0; index < 20; index++) {
      await blobMock.put(`.vitehub/workspaces/docs/files/${index}.md`, "legacy")
      await blobMock.put(`.vitehub/workspaces/docs/.vitehub/file-attributes/${index}.md.json`, JSON.stringify({ metadata: { root: "legacy" } }))
      await store.writeFile(`${index}.md`, { path: `${index}.md`, content: "current", metadata: { index } })
    }
    const get = blobMock.get.getMockImplementation()!
    let active = 0
    let maximum = 0
    blobMock.get.mockImplementation(async (...args) => {
      active++
      maximum = Math.max(maximum, active)
      try {
        await new Promise(resolve => setTimeout(resolve, 0))
        return await get(...args)
      }
      finally {
        active--
      }
    })
    try {
      const entries = await store.list()
      expect(entries).toHaveLength(20)
      for (let index = 0; index < 20; index++) {
        expect(entries).toContainEqual(expect.objectContaining({ path: `${index}.md`, size: 7, metadata: { index } }))
      }
      expect(maximum).toBeGreaterThan(1)
      expect(maximum).toBeLessThanOrEqual(8)
    }
    finally {
      blobMock.get.mockImplementation(get)
    }
  })

  it("requests uncached reads for public blobs", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ access: "public", driver: "vercel", token: "token" }, "docs")

    await store.writeFile("readme.md", { path: "readme.md", content: "before" })
    await store.readFile("readme.md")

    expect(blobMock.get).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      access: "public",
      headers: { "cache-control": "no-cache, no-store" },
      useCache: false,
    }))
    expect(blobMock.get.mock.calls[0]?.[0]).toMatch(/\?vitehubCacheBust=/)
  })

  it("detects equal-size rewrites for public blobs despite CDN caching", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ access: "public", driver: "vercel", token: "token" }, "docs")

    await store.writeFile("readme.md", { path: "readme.md", content: "before" })
    const snapshot = await store.snapshot()
    await store.writeFile("readme.md", { path: "readme.md", content: "after!" })

    await expect(store.diff({ from: snapshot })).resolves.toMatchObject({
      entries: [{ path: "readme.md", type: "modified" }],
    })
  })

  it("preserves unchanged legacy snapshots without file digests", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    await store.writeFile("readme.md", { path: "readme.md", content: "before" })
    const current = await store.snapshot()
    const legacy = {
      ...current,
      entries: Object.fromEntries(Object.entries(current.entries).map(([path, entry]) => [path, { ...entry, digest: undefined }])),
    }

    await expect(store.diff({ from: legacy })).resolves.toMatchObject({ entries: [] })
  })

  it("does not persist a partial snapshot when digest hydration fails", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")
    await store.writeFile("readme.md", { path: "readme.md", content: "before" })
    blobMock.get.mockRejectedValueOnce(new Error("temporary failure"))

    await expect(store.snapshot()).rejects.toThrow("temporary failure")
    await expect(store.snapshot()).resolves.toMatchObject({
      entries: { "readme.md": { digest: expect.any(String) } },
    })
  })
  it("preserves provider failures while reading files and metadata", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "********" }, "docs")
    const failure = new BlobServiceNotAvailable()
    for (const read of [() => store.readFile("readme.md"), () => store.stat("readme.md"), () => store.getMeta!("loader")]) {
      blobMock.get.mockRejectedValueOnce(failure)
      await expect(read()).rejects.toBe(failure)
    }
    expect(blobMock.list).not.toHaveBeenCalled()
  })

  it("does not treat failed removal probes as missing paths", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "********" }, "docs")
    const failure = new BlobServiceNotAvailable()
    blobMock.head.mockRejectedValueOnce(failure)
    await expect(store.rm("docs", { recursive: true, force: true })).rejects.toBe(failure)
    expect(blobMock.list).not.toHaveBeenCalled()
    expect(blobMock.del).not.toHaveBeenCalled()
  })

  it("returns missing results only for absent blobs", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "********" }, "docs")
    await expect(store.readFile("missing.md")).resolves.toBeUndefined()
    await expect(store.getMeta!("missing")).resolves.toBeUndefined()
    await expect(store.stat("missing.md")).resolves.toBeUndefined()
    await expect(store.rm("missing.md", { force: true })).resolves.toBeUndefined()
    await store.writeFile("docs/readme.md", { path: "docs/readme.md", content: "hello" })
    await store.rm("docs", { recursive: true })
    await expect(store.readFile("docs/readme.md")).resolves.toBeUndefined()
  })

  it("rejects conditional removal with recovery advice that preserves the precondition", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")

    await store.writeFile("draft.md", { path: "draft.md", content: "new draft" })
    await expect(store.rm("draft.md", { ifDigest: "reviewed-digest" })).rejects.toMatchObject({
      code: "WORKSPACE_CONFLICT",
      fix: expect.stringContaining("Use a Store that supports conditional removal"),
    })
    await expect(store.readFile("draft.md")).resolves.toMatchObject({ content: expect.any(Uint8Array) })
  })

  it("removes a file and its descendants when recursive removal targets both", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")

    await store.writeFile("docs", { path: "docs", content: "file" })
    await store.writeFile("docs/readme.md", { path: "docs/readme.md", content: "child" })
    await store.rm("docs", { recursive: true })

    await expect(store.readFile("docs")).resolves.toBeUndefined()
    await expect(store.readFile("docs/readme.md")).resolves.toBeUndefined()
  })

  it("removes files from the legacy root during migration", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "docs")

    await blobMock.put(".vitehub/workspaces/docs/files/legacy.md", "legacy")
    await blobMock.put(".vitehub/workspaces/docs/files/archive/old.md", "old")
    await store.rm("legacy.md")
    await store.rm("archive", { recursive: true })

    expect(blobMock.del).toHaveBeenCalledWith(".vitehub/workspaces/docs/files/legacy.md", { token: "token" })
    expect(blobMock.del).toHaveBeenCalledWith(".vitehub/workspaces/docs/files/archive/old.md", { token: "token" })
    await expect(store.readFile("legacy.md")).resolves.toBeUndefined()
    await expect(store.readFile("archive/old.md")).resolves.toBeUndefined()
  })

  it("recognizes the not-found class of the loaded Blob SDK", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "********" }, "docs")
    // The SDK keeps the name "Error", so only the class says that the blob is missing.
    expect(new BlobNotFoundError().name).toBe("Error")
    blobMock.head.mockRejectedValueOnce(new BlobNotFoundError())
    await expect(store.rm("missing.md", { force: true })).resolves.toBeUndefined()
  })

  it("does not treat a plain Error with the SDK message as a missing blob", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "********" }, "docs")
    const failure = new Error("Vercel Blob: The requested blob does not exist")
    blobMock.head.mockRejectedValueOnce(failure)
    await expect(store.rm("missing.md", { force: true })).rejects.toBe(failure)
  })

  it("matches glob patterns relative to cwd", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "********" }, "docs")
    await seedGlobCwdStore(store)
    await checkGlobCwd(store)
  })

  it("stores files, metadata, snapshots, and diffs in Blob", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({
      prefix: "workspace/e2e",
      driver: "vercel",
      token: "********",
    }, "docs")

    await store.writeFile("docs/readme.md", { path: "docs/readme.md", content: "hello" })
    expect(blobMock.put).toHaveBeenCalledWith("_vitehub/workspaces/workspace/e2e/docs/files/docs/readme.md", expect.any(Blob), expect.objectContaining({
      access: "private",
      allowOverwrite: true,
      token: "token",
    }))
    expect(await store.readFile("docs/readme.md")).toMatchObject({ path: "docs/readme.md" })
    expect(blobMock.get).toHaveBeenCalledWith("_vitehub/workspaces/workspace/e2e/docs/files/docs/readme.md", expect.objectContaining({
      access: "private",
      token: "token",
      useCache: false,
    }))
    blobMock.get.mockClear()
    expect(await store.glob("**/*.{md,mdx}")).toEqual([
      expect.objectContaining({ path: "docs/readme.md", type: "file" }),
    ])
    expect(blobMock.get).not.toHaveBeenCalled()

    const snapshot = await store.snapshot({ name: "baseline" })
    await store.writeFile("docs/readme.md", { path: "docs/readme.md", content: "changed" })
    await store.setMeta!("loader", { digest: "abc" })

    const diff = await store.diff({ from: snapshot })
    expect(diff.entries).toEqual([
      expect.objectContaining({ path: "docs/readme.md", type: "modified" }),
    ])
    expect(await store.getMeta!("loader")).toEqual({ digest: "abc" })
    // `undefined` removes the key. Uploading it failed, as `JSON.stringify(undefined)` is no body.
    await store.setMeta!("loader", undefined)
    expect(await store.getMeta!("loader")).toBeUndefined()

    await store.rm("docs/readme.md")
    expect(await store.stat("docs/readme.md")).toBeUndefined()
  })

  it("rejects traversal and reserved public paths", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({
      prefix: "workspace/e2e",
      driver: "vercel",
      token: "********",
    }, "docs")

    await expect(store.writeFile("../x", { path: "../x", content: "x" })).rejects.toThrow("[vitehub] The Workspace path ")
    await expect(store.readFile(".vitehub/snapshots/x.json")).rejects.toThrow("[vitehub] The Workspace path ")
    await expect(store.stat(".git/config")).rejects.toThrow("[vitehub] The Workspace path ")
  })

  it("synthesizes immediate directories below a listing prefix", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({
      prefix: "workspace/e2e",
      driver: "vercel",
      token: "********",
    }, "docs")

    await store.writeFile("docs/guides/a.md", { path: "docs/guides/a.md", content: "guide" })

    await expect(store.list("docs")).resolves.toEqual([
      expect.objectContaining({ path: "docs/guides", type: "directory" }),
    ])
    await expect(store.list("docs/guides")).resolves.toEqual([
      expect.objectContaining({ path: "docs/guides/a.md", type: "file" }),
    ])
    await expect(store.list("docs", { exclude: ["docs/guides"] })).resolves.toEqual([])
  })

  it("keeps every object under the ViteHub-owned Workspace root", async () => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { isVitehubOwnedPath } = await import("@vite-hub/internal/owned-paths")
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "********" }, "docs")

    await store.writeFile("readme.md", { path: "readme.md", content: "hello" })
    await store.setMeta!("loader", { digest: "abc" })
    await store.snapshot({ name: "baseline" })

    const keys = blobMock.put.mock.calls.map(([key]) => key)
    expect(keys).toContain("_vitehub/workspaces/docs/files/readme.md")
    expect(keys.length).toBeGreaterThan(2)
    expect(keys.every(key => key.startsWith("_vitehub/workspaces/docs/") && isVitehubOwnedPath(key))).toBe(true)
  })

  it.each(["", "/handbook", "handbook/", "../handbook", "hand//book", "hand.book", ".vitehub/workspaces"])("rejects prefix %j", async (prefix) => {
    process.env.BLOB_READ_WRITE_TOKEN = "token"
    const { createVercelBlobWorkspaceStore } = await import("../src/providers/vercel/blob-store.ts")
    expect(() => createVercelBlobWorkspaceStore({ prefix, driver: "vercel", token: "********" }, "docs")).toThrow("Workspace Blob prefix")
  })
})

import { createHash } from "node:crypto"
import { createRequire } from "node:module"
import { posix } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { getTableConfig } from "drizzle-orm/pg-core"
import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { unknownExecutionAuthority } from "@vite-hub/runtime"

import { registerWorkspace, resetWorkspaceRegistry } from "../src/core/registry.ts"
import { createWorkspace } from "../src/core/workspace.ts"
import { copyWorkspacePath } from "../src/fs-ops.ts"
import { syncWorkspaceDefinition } from "../src/lifecycle.ts"
import { lineageDigest } from "../src/lineage.ts"
import { createCloudflareArtifactsWorkspaceStore } from "../src/providers/cloudflare/artifacts-store.ts"
import { createGitHubWorkspaceStore } from "../src/providers/github/store.ts"
import { createVercelBlobWorkspaceStore } from "../src/providers/vercel/blob-store.ts"
import { runWorkspaceChanges, runWorkspaceCommit, runWorkspaceStale } from "../src/runtime/operations.ts"
import { custom } from "../src/sources/custom.ts"
import { searchMaterializedStore } from "../src/sources/materialization.ts"
import { postgresHistoryIndex } from "../src/storage/history-index-postgres.ts"
import { workspaceHistorySchema } from "../src/storage/history-schema-postgres.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"
import { replaceStorePath } from "../src/storage/replacement.ts"
import { createFakeGitHub } from "./fake-github.ts"

import type {
  WorkspaceEntry,
  WorkspaceRevision,
  WorkspaceRevisionView,
  WorkspaceSessionHost,
  WorkspaceStoreHistory,
} from "../src/core/types.ts"

declare global {
  var __vitehubWorkspaceImportVercelBlobPeer: (() => Promise<unknown>) | undefined
}

const pause = (ms = 5) => new Promise<void>(resolve => setTimeout(resolve, ms))

afterEach(() => {
  resetWorkspaceRegistry()
  clearActiveCloudflareEnv()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete process.env.BLOB_READ_WRITE_TOKEN
})

describe("workspace history preload and bounded concurrency", () => {
  it("preloads and reads with bounded concurrency in listChanges, commitChanges, and listStale", async () => {
    const rev1Files = new Map<string, Uint8Array>()
    const rev2Files = new Map<string, Uint8Array>()
    const sourceBytes = new TextEncoder().encode("source v2\n")
    const oldSourceDigest = lineageDigest(new TextEncoder().encode("source v1\n"))
    rev1Files.set("docs/source.txt", new TextEncoder().encode("source v1\n"))
    rev2Files.set("docs/source.txt", sourceBytes)
    for (let i = 0; i < 24; i++) {
      const path = `docs/file-${String(i).padStart(2, "0")}.md`
      const unchanged = i < 4
      const v1 = new TextEncoder().encode(`---\nderivedFrom:\n  path: docs/source.txt\n  digest: ${oldSourceDigest}\n---\nv1 ${i}\n`)
      const v2 = unchanged ? v1 : new TextEncoder().encode(`---\nderivedFrom:\n  path: docs/source.txt\n  digest: ${oldSourceDigest}\n---\nv2 ${i}\n`)
      rev1Files.set(path, v1)
      rev2Files.set(path, v2)
    }

    const rev1: WorkspaceRevision = { id: "rev-1", ref: "main", parentId: null, createdAt: new Date("2026-01-01T00:00:00Z"), files: rev1Files.size, bytes: 100 }
    const rev2: WorkspaceRevision = { id: "rev-2", ref: "main", parentId: "rev-1", createdAt: new Date("2026-01-02T00:00:00Z"), files: rev2Files.size, bytes: 100 }
    const preloadedBatches: string[][] = []
    let maxConcurrentReadsPerView = 0

    const makeView = (rev: WorkspaceRevision, map: Map<string, Uint8Array>): WorkspaceRevisionView => {
      let activeReads = 0
      return {
        revision: rev,
        async list() {
          return [...map.entries()].map(([path, bytes]): WorkspaceEntry => ({
            path,
            type: "file",
            size: bytes.byteLength,
            digest: lineageDigest(bytes),
          }))
        },
        async stat(path) {
          const bytes = map.get(path)
          if (!bytes) throw new Error(`missing ${path}`)
          return { path, type: "file", size: bytes.byteLength, digest: lineageDigest(bytes) }
        },
        async preload(paths) {
          preloadedBatches.push([...paths])
        },
        async readFile(path) {
          activeReads++
          maxConcurrentReadsPerView = Math.max(maxConcurrentReadsPerView, activeReads)
          await pause(2)
          activeReads--
          return map.get(path)! as never
        },
      }
    }

    let latestRev = rev2
    let latestMap = rev2Files
    const history: WorkspaceStoreHistory = {
      async refs() { return [{ name: "main", head: latestRev }] },
      async head() { return latestRev },
      async list() { return { revisions: [latestRev, rev1] } },
      async open(id) { return id === "rev-1" ? makeView(rev1, rev1Files) : makeView(latestRev, latestMap) },
      async commit(options) {
        latestMap = new Map(rev2Files)
        for (const [path, file] of Object.entries(options.changes?.put ?? {})) {
          const content = typeof file === "string" || file instanceof Uint8Array ? file : file.content
          const text = typeof content === "string" ? content : new TextDecoder().decode(content)
          latestMap.set(path, new TextEncoder().encode(path.endsWith("00.md") ? `${text.trimEnd()}\n` : text))
        }
        latestRev = { ...rev2, id: "rev-3", parentId: "rev-2" }
        return latestRev
      },
      async usage() { return { bytes: 0, objects: 0 } },
    }
    registerWorkspace("ops-perf", { store: Object.assign(createMemoryWorkspaceStore(), { history }) })

    const changes = await runWorkspaceChanges({ workspace: "ops-perf", ref: "main", since: "rev-1" })
    expect(changes.files).toHaveLength(21)
    expect(changes.files.map(file => file.path)).toEqual(changes.files.map(file => file.path).sort())
    expect(preloadedBatches).toHaveLength(2)
    expect(preloadedBatches[0]).toHaveLength(21)
    expect(maxConcurrentReadsPerView).toBeGreaterThan(1)
    expect(maxConcurrentReadsPerView).toBeLessThanOrEqual(16)

    preloadedBatches.length = 0
    const put: Record<string, { content: string, encoding: "utf8" }> = {}
    for (let i = 0; i < 20; i++) put[`docs/file-${String(i).padStart(2, "0")}.md`] = { content: `updated ${i}`, encoding: "utf8" }
    const committed = await runWorkspaceCommit(
      { workspace: "ops-perf", ref: "main", ifHead: "rev-2", put },
      { app: { access: { mode: "local", sections: "all" }, user: null }, caller: "http", signal: new AbortController().signal, call: vi.fn() as never },
    )
    expect(preloadedBatches).toEqual([Object.keys(put)])
    expect(committed.normalized).toEqual({ "docs/file-00.md": { content: "updated 0\n", encoding: "utf8" } })

    preloadedBatches.length = 0
    latestMap = rev2Files
    const stale = await runWorkspaceStale({ workspace: "ops-perf", ref: "main" })
    expect(stale.stale).toHaveLength(24)
    expect(preloadedBatches).toHaveLength(2)
    expect(preloadedBatches[0]).toHaveLength(24)
    expect(preloadedBatches[1]).toEqual(["docs/source.txt"])
  })

  it("preloads GitHub files via one tarball in checkedMerge and GitHubWorkspaceStore #load and #rebase", async () => {
    const mergeFake = createFakeGitHub({ repo: "merge-preload" })
    const baseFiles: Record<string, string> = {}
    const draftFiles: Record<string, string> = {}
    for (let i = 0; i < 12; i++) {
      baseFiles[`docs/base-${i}.md`] = `# Base ${i}\n`
      draftFiles[`docs/draft-${i}.md`] = `# Draft ${i}\n`
    }
    mergeFake.commit("main", baseFiles)
    mergeFake.commit("draft", draftFiles)
    vi.stubGlobal("fetch", vi.fn(mergeFake.fetch))

    const mergeStore = createGitHubWorkspaceStore({
      driver: "github",
      repo: "onmax/merge-preload",
      token: "token",
      root: "",
      refs: { published: "main", draft: "draft" },
    }, "merge-preload")
    mergeFake.requests.length = 0
    let checkedFileCount = 0
    await mergeStore.history!.merge!({ from: "draft", into: "published" }, async (commit, accept) => {
      checkedFileCount = Object.keys(commit.files ?? {}).length
      return await accept(commit)
    })
    expect(checkedFileCount).toBe(24)
    expect(mergeFake.requests.filter(request => request.path.includes("/git/blobs/"))).toHaveLength(0)
    expect(mergeFake.requests.filter(request => request.path.includes("/tarball/"))).toHaveLength(1)

    const metaFake = createFakeGitHub({ repo: "meta-preload" })
    const initialFiles: Record<string, string> = {}
    for (let i = 0; i < 12; i++) {
      const path = `docs/item-${i}.md`
      initialFiles[path] = `# Item ${i}\n`
      initialFiles[`.vitehub/file-metadata/${encodeURIComponent(path)}.json`] = JSON.stringify({
        mediaType: "text/markdown",
        metadata: { tag: `v1-${i}` },
      })
    }
    metaFake.commit("main", initialFiles)
    vi.stubGlobal("fetch", vi.fn(metaFake.fetch))

    const store = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/meta-preload", token: "token", root: "" }, "meta-preload")
    metaFake.requests.length = 0
    const loaded = await store.list("", { recursive: true })
    expect(loaded.filter(entry => entry.type === "file")).toHaveLength(12)
    expect(loaded.find(entry => entry.path === "docs/item-0.md")?.metadata).toMatchObject({ tag: "v1-0" })
    expect(metaFake.requests.filter(request => request.path.includes("/git/blobs/"))).toHaveLength(0)
    expect(metaFake.requests.filter(request => request.path.includes("/tarball/"))).toHaveLength(1)

    const updatedMeta: Record<string, string> = {}
    for (let i = 0; i < 12; i++) {
      const path = `docs/item-${i}.md`
      updatedMeta[`.vitehub/file-metadata/${encodeURIComponent(path)}.json`] = JSON.stringify({
        mediaType: "text/markdown",
        metadata: { tag: `v2-${i}` },
      })
    }
    metaFake.commit("main", updatedMeta)
    metaFake.requests.length = 0
    await store.rebase!()
    const rebased = await store.list("", { recursive: true })
    expect(rebased.find(entry => entry.path === "docs/item-0.md")?.metadata).toMatchObject({ tag: "v2-0" })
    expect(metaFake.requests.filter(request => request.path.includes("/git/blobs/"))).toHaveLength(0)
    expect(metaFake.requests.filter(request => request.path.includes("/tarball/"))).toHaveLength(1)
  })
})

describe("postgres workspace_history_objects partial expression index", () => {
  it("declares the partial expression index and uses it on objectKey, objectKeys, and register", async () => {
    const config = getTableConfig(workspaceHistorySchema.workspaceHistoryObjects)
    const index = config.indexes.find(entry => entry.config.name === "workspace_history_objects_live_digest")
    expect(index).toBeDefined()
    expect(index?.config.where).toBeDefined()

    const req = createRequire(new URL("../../database/package.json", import.meta.url))
    const { PGlite } = req("@electric-sql/pglite") as {
      PGlite: new () => {
        exec(statement: string): Promise<unknown>
        query<T = Record<string, unknown>>(statement: string, params?: unknown[]): Promise<{ rows: T[] }>
        close(): Promise<void>
      }
    }
    const { drizzle } = await import("drizzle-orm/pglite")
    const pg = new PGlite()
    try {
      const db = drizzle({ client: pg as never })
      await pg.exec(`
        CREATE TABLE workspace_history_workspaces (workspace text PRIMARY KEY, deleted boolean NOT NULL DEFAULT false);
        CREATE TABLE workspace_history_refs (workspace text NOT NULL, ref text NOT NULL, head text, sequence integer NOT NULL DEFAULT 0, PRIMARY KEY (workspace, ref));
        CREATE TABLE workspace_history_revisions (workspace text NOT NULL, id text NOT NULL, ref text NOT NULL, parent_id text, sequence integer NOT NULL, created_at text NOT NULL, message text, metadata json, files integer NOT NULL, bytes bigint NOT NULL, entries json NOT NULL, file_index jsonb NOT NULL, committed boolean NOT NULL DEFAULT false, PRIMARY KEY (workspace, id));
        CREATE INDEX workspace_history_timeline ON workspace_history_revisions (workspace, ref, committed, sequence);
        CREATE TABLE workspace_history_objects (workspace text NOT NULL, digest text NOT NULL, size bigint NOT NULL, PRIMARY KEY (workspace, digest));
        CREATE INDEX workspace_history_objects_live_digest ON workspace_history_objects (workspace, left(digest, 64)) WHERE size >= 0;
        CREATE TABLE workspace_history_metadata (workspace text NOT NULL, key text NOT NULL, value json NOT NULL, PRIMARY KEY (workspace, key));
        CREATE TABLE workspace_history_partitions (parent text NOT NULL, partition text NOT NULL, workspace text NOT NULL UNIQUE, PRIMARY KEY (parent, partition));
        INSERT INTO workspace_history_workspaces (workspace, deleted) VALUES ('ws', false);
      `)
      const values: string[] = []
      const sampleDigests: string[] = []
      for (let i = 0; i < 5000; i++) {
        const hex = createHash("sha256").update(`pg-obj-${i}`).digest("hex")
        if (i >= 4000 && i < 4010) sampleDigests.push(hex)
        values.push(`('ws', '${hex}/v1', ${i === 4009 ? -1 : 100 + i})`)
      }
      await pg.exec(`INSERT INTO workspace_history_objects (workspace, digest, size) VALUES ${values.join(",")};`)
      await pg.exec("ANALYZE workspace_history_objects;")

      const explain = async (query: string, params: unknown[]) =>
        (await pg.query<{ "QUERY PLAN": string }>(`EXPLAIN ${query}`, params)).rows.map(row => row["QUERY PLAN"]).join("\n")

      const keyPlan = await explain(
        "SELECT digest FROM workspace_history_objects WHERE workspace = $1 AND size >= 0 AND left(digest, 64) = $2 LIMIT 1",
        ["ws", sampleDigests[0]],
      )
      expect(keyPlan).toContain("workspace_history_objects_live_digest")

      const placeholders = sampleDigests.map((_, i) => `$${i + 2}`).join(", ")
      const keysPlan = await explain(
        `SELECT digest FROM workspace_history_objects WHERE workspace = $1 AND size >= 0 AND left(digest, 64) IN (${placeholders})`,
        ["ws", ...sampleDigests],
      )
      expect(keysPlan).toContain("workspace_history_objects_live_digest")

      const registerPlan = await explain(
        "SELECT 'ws', entry.key, entry.size FROM jsonb_to_recordset($2::text::jsonb) AS entry(digest text, key text, size bigint) WHERE NOT EXISTS (SELECT 1 FROM workspace_history_objects WHERE workspace = $1 AND size >= 0 AND left(digest, 64) = entry.digest)",
        ["ws", JSON.stringify(sampleDigests.map(digest => ({ digest, key: `${digest}/v2`, size: 5 })))],
      )
      expect(registerPlan).toContain("workspace_history_objects_live_digest")

      const historyIndex = postgresHistoryIndex(db as never)
      expect(await historyIndex.objectKey("ws", sampleDigests[0]!)).toBe(`${sampleDigests[0]}/v1`)
      expect(await historyIndex.objectKey("ws", sampleDigests[9]!)).toBeUndefined()
      expect(await historyIndex.objectKeys("ws", sampleDigests)).toHaveLength(9)
    }
    finally {
      await pg.close()
    }
  })
})

describe("deferred metadata flushes and partial failure recovery", () => {
  it("flushes Cloudflare Artifacts file metadata once per replaceStorePath and rolls back on failure", async () => {
    const binding = {
      create: vi.fn(),
      get: vi.fn(async () => ({
        info: async () => ({ defaultBranch: "main", remote: "https://example.invalid/repo.git" }),
        createToken: async () => ({ expiresAt: new Date(Date.now() + 3_600_000).toISOString(), plaintext: "tok" }),
      })),
    }
    setActiveCloudflareEnv({ WORKSPACE_ARTIFACTS: binding })
    const git = await import("isomorphic-git")
    vi.spyOn(git, "listServerRefs").mockResolvedValue([])
    vi.spyOn(git, "init").mockResolvedValue(undefined)

    const store = createCloudflareArtifactsWorkspaceStore(
      { driver: "cloudflare", binding: "WORKSPACE_ARTIFACTS", namespace: "ns" },
      "art-flush",
    )
    await store.writeFile("docs/original.md", {
      path: "docs/original.md",
      content: "original",
      mediaType: "text/markdown",
      metadata: { keep: true },
    })

    const origStringify = JSON.stringify
    let metadataFlushCount = 0
    vi.spyOn(JSON, "stringify").mockImplementation(((value: unknown, ...rest: unknown[]) => {
      if (value && typeof value === "object" && "docs/f-00.md" in value) metadataFlushCount++
      return (origStringify as (...args: unknown[]) => string)(value, ...rest)
    }) as typeof JSON.stringify)

    const files = Array.from({ length: 40 }, (_, i) => ({
      path: `docs/f-${String(i).padStart(2, "0")}.md`,
      content: `content ${i}`,
      mediaType: "text/markdown",
      metadata: { index: i },
    }))
    await (store as unknown as Record<symbol, (replacement: unknown) => Promise<void>>)[replaceStorePath]!({
      path: "docs",
      directories: ["docs"],
      files,
      removeTree: true,
    })
    expect(metadataFlushCount).toBe(1)
    expect(await store.readFile("docs/f-39.md")).toMatchObject({ metadata: { index: 39 } })

    const invalidFiles = [
      { path: "docs/ok.md", content: "ok", metadata: { ok: true } },
      { path: "docs/bad.md", content: "bad", metadata: { fn: () => {} } },
    ]
    await expect(
      (store as unknown as Record<symbol, (replacement: unknown) => Promise<void>>)[replaceStorePath]!({
        path: "docs",
        directories: ["docs"],
        files: invalidFiles,
        removeTree: true,
      }),
    ).rejects.toThrow()
    expect(await store.readFile("docs/ok.md")).toBeUndefined()
    expect(await store.readFile("docs/f-39.md")).toMatchObject({ metadata: { index: 39 } })
  })

  it("writes build-files metadata once in removeBuildSourceFiles and persists partial progress on failure", async () => {
    const store = createMemoryWorkspaceStore()
    let buildFileWrites = 0
    const origSetMeta = store.setMeta!.bind(store)
    store.setMeta = async (key, value) => {
      if (key.endsWith(":build-files")) buildFileWrites++
      await origSetMeta(key, value)
    }

    const files = Array.from({ length: 25 }, (_, i) => ({
      path: `item-${String(i).padStart(2, "0")}.md`,
      content: `body ${i}`,
    }))
    await syncWorkspaceDefinition({
      name: "life-batch",
      sources: { build: custom({ materialize: "build", mount: "docs", files }) },
    }, store)

    buildFileWrites = 0
    await syncWorkspaceDefinition({ name: "life-batch", sources: {} }, store)
    expect(buildFileWrites).toBe(2)

    const partialStore = createMemoryWorkspaceStore()
    await syncWorkspaceDefinition({
      name: "life-partial",
      sources: {
        build: custom({
          materialize: "build",
          mount: "docs",
          files: [
            { path: "a.md", content: "a" },
            { path: "b.md", content: "b" },
            { path: "c.md", content: "c" },
          ],
        }),
      },
    }, partialStore)

    const origRm = partialStore.rm.bind(partialStore)
    let failedOnce = false
    partialStore.rm = async (path, options) => {
      if (path === "docs/b.md" && !failedOnce) {
        failedOnce = true
        throw new Error("injected removal error")
      }
      await origRm(path, options)
    }
    await expect(syncWorkspaceDefinition({ name: "life-partial", sources: {} }, partialStore)).rejects.toThrow("injected removal error")
    const remaining = await partialStore.getMeta!("workspace:life-partial:build-files") as Record<string, unknown>
    expect(Object.keys(remaining).sort()).toEqual(["docs/b.md", "docs/c.md"])
  })
})

describe("bounded concurrency across search, Vercel Blob replace, session materialization, and fs-ops", () => {
  it("preserves entries order, exact limit, seenHits, and refresh abort in searchMaterializedStore", async () => {
    const store = createMemoryWorkspaceStore()
    for (let i = 0; i < 30; i++) {
      await store.writeFile(`docs/f-${String(i).padStart(2, "0")}.md`, {
        path: `docs/f-${String(i).padStart(2, "0")}.md`,
        content: `needle in ${i}`,
      })
    }
    let active = 0
    let maxActive = 0
    const origRead = store.readFile.bind(store)
    store.readFile = async (path) => {
      active++
      maxActive = Math.max(maxActive, active)
      await pause(3)
      active--
      return await origRead(path)
    }

    expect(await searchMaterializedStore(store, { pattern: "needle", limit: 0 }, new Set())).toEqual([])
    expect(maxActive).toBe(0)

    const hits = await searchMaterializedStore(store, { pattern: "needle", limit: 5 }, new Set())
    expect(hits?.map(hit => hit.path)).toEqual([
      "docs/f-00.md",
      "docs/f-01.md",
      "docs/f-02.md",
      "docs/f-03.md",
      "docs/f-04.md",
    ])
    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(16)

    const refreshed = await searchMaterializedStore(store, { pattern: "needle", limit: 5 }, new Set(), async file => file.path === "docs/f-01.md")
    expect(refreshed).toBeUndefined()
  })

  it("skips downloading brand-new files and rolls back cleanly in VercelBlobWorkspaceStore[replaceStorePath]", async () => {
    const blobs = new Map<string, Uint8Array>()
    const downloadedKeys: string[] = []
    let activeUploads = 0
    let maxUploads = 0
    let failOnUploadKey: string | undefined
    class BlobNotFoundError extends Error {}
    const peer = {
      BlobNotFoundError,
      del: vi.fn(async (input: string | string[]) => {
        for (const item of Array.isArray(input) ? input : [input]) blobs.delete(item)
      }),
      get: vi.fn(async (input: string) => {
        downloadedKeys.push(input)
        const body = blobs.get(input)
        return body ? { blob: { contentType: "application/octet-stream", size: body.byteLength }, statusCode: 200, stream: new Response(body).body } : null
      }),
      head: vi.fn(async (path: string) => {
        const body = blobs.get(path)
        if (!body) throw new BlobNotFoundError()
        return { pathname: path, size: body.byteLength, uploadedAt: new Date(), url: path }
      }),
      list: vi.fn(async ({ prefix = "" }: { prefix?: string }) => ({
        blobs: [...blobs.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => ({ pathname: key, size: value.byteLength, uploadedAt: new Date(), url: key })),
        cursor: undefined as string | undefined,
        hasMore: false,
      })),
      put: vi.fn(async (path: string, body: Blob | Uint8Array | string) => {
        if (failOnUploadKey && path.endsWith(failOnUploadKey)) throw new Error("injected upload failure")
        activeUploads++
        maxUploads = Math.max(maxUploads, activeUploads)
        await pause(3)
        activeUploads--
        const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body
        blobs.set(path, bytes)
        return { pathname: path, size: bytes.byteLength, url: path }
      }),
    }
    globalThis.__vitehubWorkspaceImportVercelBlobPeer = async () => peer
    process.env.BLOB_READ_WRITE_TOKEN = "token"

    const store = createVercelBlobWorkspaceStore({ driver: "vercel", token: "token" }, "vercel-replace")
    await store.writeFile("dest/existing.md", { path: "dest/existing.md", content: "old", metadata: { v: 1 } })
    downloadedKeys.length = 0

    const incomingFiles = [
      { path: "dest/existing.md", content: "updated" },
      ...Array.from({ length: 20 }, (_, i) => ({ path: `dest/new-${i}.md`, content: `new ${i}` })),
    ]
    await (store as unknown as Record<symbol, (replacement: unknown) => Promise<void>>)[replaceStorePath]!({
      path: "dest",
      directories: ["dest"],
      files: incomingFiles,
      removeTree: true,
    })

    expect(downloadedKeys.every(key => key.includes("existing.md"))).toBe(true)
    expect(maxUploads).toBeGreaterThan(1)
    expect(maxUploads).toBeLessThanOrEqual(16)
    expect(await store.readFile("dest/new-19.md")).toMatchObject({ content: new TextEncoder().encode("new 19") })

    failOnUploadKey = "rollback-fail.md"
    await expect(
      (store as unknown as Record<symbol, (replacement: unknown) => Promise<void>>)[replaceStorePath]!({
        path: "dest",
        directories: ["dest"],
        files: [
          { path: "dest/existing.md", content: "broken" },
          { path: "dest/rollback-fail.md", content: "boom" },
        ],
        removeTree: true,
      }),
    ).rejects.toThrow("injected upload failure")
    failOnUploadKey = undefined
    expect(await store.readFile("dest/existing.md")).toMatchObject({ content: new TextEncoder().encode("updated") })
    expect(await store.readFile("dest/rollback-fail.md")).toBeUndefined()
  })

  it("materializes sessions concurrently and falls back cleanly when tryArchive exceeds archiveMaxBytes", async () => {
    const store = createMemoryWorkspaceStore()
    for (let i = 0; i < 36; i++) {
      const dir = `d-${String(i % 12).padStart(2, "0")}`
      await store.writeFile(`${dir}/f-${String(i).padStart(2, "0")}.md`, {
        path: `${dir}/f-${String(i).padStart(2, "0")}.md`,
        content: "x".repeat(200),
      })
    }
    const workspace = createWorkspace({ name: "session-fallback", store })
    let activeList = 0
    let maxList = 0
    const origList = workspace.list.bind(workspace)
    vi.spyOn(workspace, "list").mockImplementation(async (path, options) => {
      activeList++
      maxList = Math.max(maxList, activeList)
      await pause(3)
      activeList--
      const listed = await origList(path, options)
      return listed.map(entry => ({ ...entry, size: 10 }))
    })
    let readCalls = 0
    const origRead = workspace.readFile.bind(workspace)
    vi.spyOn(workspace, "readFile").mockImplementation(async (path, options) => {
      readCalls++
      await pause(2)
      return await origRead(path, options as never) as never
    })

    const hostFiles = new Map<string, Uint8Array>()
    const hostDirs = new Set<string>(["/", "/workspace"])
    const host: WorkspaceSessionHost = {
      executionAuthority: unknownExecutionAuthority,
      archiveMaxBytes: 1_000,
      fs: {
        exists: async path => hostFiles.has(path) || hostDirs.has(path),
        list: async () => [],
        mkdir: async path => { hostDirs.add(posix.resolve("/", path)) },
        readFile: async path => hostFiles.get(posix.resolve("/", path)) ?? null,
        rm: async path => { hostFiles.delete(posix.resolve("/", path)) },
        writeFile: async (path, content) => { hostFiles.set(posix.resolve("/", path), content) },
      },
      exec: async (cmd, args = []) => {
        if (cmd === "test") return { code: args[0] === "-d" && hostDirs.has(args[1] || "") ? 0 : 1, stderr: "", stdout: "" }
        return { code: 0, stderr: "", stdout: "" }
      },
    }

    const session = await workspace.startSession({ disposableTarget: true, host, writeBack: false })
    await session.close()
    expect(maxList).toBeGreaterThan(1)
    expect(maxList).toBeLessThanOrEqual(16)
    expect(readCalls).toBeGreaterThan(36)
    expect(readCalls).toBeLessThan(72)
    expect(hostFiles.size).toBe(36)
  })

  it("copies directory trees in fs-ops with bounded concurrency", async () => {
    const store = createMemoryWorkspaceStore()
    for (let i = 0; i < 24; i++) {
      await store.writeFile(`src/sub-${i % 4}/f-${i}.md`, { path: `src/sub-${i % 4}/f-${i}.md`, content: `file ${i}` })
    }
    const workspace = createWorkspace({ name: "fsops-copy", store })
    let activeWrites = 0
    let maxWrites = 0
    const origWrite = workspace.writeFile.bind(workspace)
    vi.spyOn(workspace, "writeFile").mockImplementation(async (path, content, options) => {
      activeWrites++
      maxWrites = Math.max(maxWrites, activeWrites)
      await pause(3)
      activeWrites--
      return await origWrite(path, content, options)
    })

    await copyWorkspacePath(workspace, "src", "dst", false)
    expect(maxWrites).toBeGreaterThan(1)
    expect(maxWrites).toBeLessThanOrEqual(16)
    expect(await workspace.readFile("dst/sub-3/f-23.md")).toBe("file 23")
  })
})

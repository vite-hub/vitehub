import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql"
import { getTableConfig as getPgTableConfig } from "drizzle-orm/pg-core"
import { getTableConfig as getSqliteTableConfig } from "drizzle-orm/sqlite-core"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { createBlobDatabaseWorkspaceStore } from "../src/blob-database.ts"
import { createGitHubWorkspaceStore } from "../src/providers/github/store.ts"
import { custom } from "../src/sources/custom.ts"
import { syncWorkspaceSources } from "../src/sources/sync.ts"
import { workspaceStoreDiscard } from "../src/storage/discard.ts"
import { postgresHistoryIndex } from "../src/storage/history-index-postgres.ts"
import { workspaceHistorySchema as sqliteHistorySchema } from "../src/storage/history-schema.ts"
import { workspaceHistorySchema as pgHistorySchema } from "../src/storage/history-schema-postgres.ts"
import { createMemoryWorkspaceStore } from "../src/storage/memory.ts"
import { createFakeGitHub } from "./fake-github.ts"
import { tempDir } from "./support/temp.ts"

import type { BlobStorage } from "@vite-hub/blob"
import type { WorkspaceStore } from "../src/core/types.ts"

const sqliteFixtureSql = readFileSync(join(import.meta.dirname, "fixtures/history.sql"), "utf8")

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function createSqliteHistoryEnv(workspace: string) {
  const dir = await tempDir("vitehub-10wh-r7-")
  const client = createClient({ url: `file:${join(dir, "history.sqlite")}` })
  for (const statement of sqliteFixtureSql.split(";").map(s => s.trim()).filter(Boolean)) {
    await client.execute(statement)
  }
  const queries: string[] = []
  const db = drizzleLibsql({
    client,
    logger: {
      logQuery(query) {
        queries.push(query)
      },
    },
  })
  const rawBlob = createBlobStorage(createDriver({ driver: "fs", base: join(dir, "blobs") }))
  let headCalls = 0
  let getCalls = 0
  let onBlobGet: (() => Promise<void>) | undefined
  const blob: BlobStorage = new Proxy(rawBlob, {
    get(target, prop) {
      if (prop === "head") {
        return async (...args: Parameters<BlobStorage["head"]>) => {
          headCalls++
          return await target.head(...args)
        }
      }
      if (prop === "get") {
        return async (...args: Parameters<BlobStorage["get"]>) => {
          getCalls++
          await onBlobGet?.()
          return await target.get(...args)
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const openStore = () => createBlobDatabaseWorkspaceStore({ blob, database: db as never, workspace })
  return {
    client,
    getCounts: () => ({
      deletedQueries: queries.filter(q => q.includes("workspace_history_workspaces") && q.includes("deleted")).length,
      getCalls,
      headCalls,
      totalQueries: queries.length,
    }),
    openStore,
    resetCounts: () => {
      queries.length = 0
      headCalls = 0
      getCalls = 0
    },
    setOnBlobGet: (hook: (() => Promise<void>) | undefined) => {
      onBlobGet = hook
    },
  }
}

describe("10WH r7 blob-database draft loading and delta snapshot", { timeout: 30_000 }, () => {
  it("loads 150 files with batched active checks and commits a 1-file edit with 0 blob.head calls", async () => {
    const env = await createSqliteHistoryEnv("ws-delta")
    try {
      const seed = env.openStore()
      const files: Record<string, { path: string, content: string, metadata?: Record<string, unknown> }> = {}
      for (let i = 0; i < 150; i++) {
        const path = `docs/doc-${String(i).padStart(3, "0")}.md`
        files[path] = { path, content: `# Doc ${i}\n`, metadata: { idx: i } }
      }
      await seed.history.commit({ ifHead: null, files })

      const reader = env.openStore()
      env.resetCounts()
      const content = await reader.readFile("docs/doc-000.md")
      expect(new TextDecoder().decode(content!.content as Uint8Array)).toBe("# Doc 0\n")
      const loadCounts = env.getCounts()
      expect(loadCounts.deletedQueries).toBeLessThan(15)

      await reader.writeFile("docs/doc-000.md", {
        path: "docs/doc-000.md",
        content: "# Doc 0 updated\n",
        metadata: { idx: 0 },
      })
      await reader.rm("docs/doc-002.md")

      env.resetCounts()
      const snap = await reader.snapshot({ name: "delta-edit" })
      expect(env.getCounts().headCalls).toBe(0)
      expect(snap.entries["docs/doc-002.md"]).toBeUndefined()

      await reader.writeFile("docs/doc-001.md", {
        path: "docs/doc-001.md",
        content: "# Doc 1\n",
        metadata: { idx: 1, tag: "meta-only" },
      })
      const metaSnap = await reader.snapshot({ name: "meta-only-edit" })
      expect(metaSnap.entries["docs/doc-001.md"]?.metadata).toEqual({ idx: 1, tag: "meta-only" })

      const verify = env.openStore()
      expect(new TextDecoder().decode((await verify.readFile("docs/doc-000.md"))!.content as Uint8Array)).toBe("# Doc 0 updated\n")
      expect((await verify.stat("docs/doc-001.md"))?.metadata).toEqual({ idx: 1, tag: "meta-only" })
      expect(await verify.readFile("docs/doc-002.md")).toBeUndefined()
      expect(new TextDecoder().decode((await verify.readFile("docs/doc-149.md"))!.content as Uint8Array)).toBe("# Doc 149\n")
    }
    finally {
      env.client.close()
    }
  })

  it("rejects #loadDraft when the workspace is deleted mid-load", async () => {
    const env = await createSqliteHistoryEnv("ws-deleted-mid-load")
    try {
      const writer = env.openStore()
      const files: Record<string, { path: string, content: string }> = {}
      for (let i = 0; i < 80; i++) {
        const path = `docs/f-${String(i).padStart(3, "0")}.md`
        files[path] = { path, content: `content-${i}` }
      }
      await writer.history.commit({ ifHead: null, files })

      const reader = env.openStore()
      let deleted = false
      env.setOnBlobGet(async () => {
        if (deleted) return
        deleted = true
        env.setOnBlobGet(undefined)
        await writer.delete()
      })
      await expect(reader.readFile("docs/f-000.md")).rejects.toMatchObject({ code: "WORKSPACE_NOT_FOUND" })
    }
    finally {
      env.client.close()
    }
  })

  it("rejects snapshot() with WORKSPACE_CONFLICT on concurrent head update", async () => {
    const env = await createSqliteHistoryEnv("ws-concurrent-head")
    try {
      const storeA = env.openStore()
      const storeB = env.openStore()
      await storeA.writeFile("docs/a.md", { path: "docs/a.md", content: "v1" })
      await storeA.snapshot({ name: "v1" })

      await storeA.writeFile("docs/a.md", { path: "docs/a.md", content: "v2-from-A" })
      await storeB.writeFile("docs/b.md", { path: "docs/b.md", content: "v2-from-B" })
      await storeB.snapshot({ name: "v2-from-B" })

      await expect(storeA.snapshot({ name: "stale-A" })).rejects.toMatchObject({ code: "WORKSPACE_CONFLICT" })
    }
    finally {
      env.client.close()
    }
  })
})

describe("10WH r7 syncWorkspaceSources", () => {
  it("skips rewriting unchanged files while still writing metadata-only changes", async () => {
    const baseStore = createMemoryWorkspaceStore()
    const writes: string[] = []
    const store: WorkspaceStore = new Proxy(baseStore, {
      get(target, prop) {
        if (prop === "writeFile") {
          return async (path: string, file: Parameters<WorkspaceStore["writeFile"]>[1]) => {
            writes.push(path)
            return await target.writeFile(path, file)
          }
        }
        const value = Reflect.get(target, prop, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    })

    let metaVersion = 1
    let bodyVersion = 1
    const definition = {
      name: "sync-r7",
      sources: {
        docs: custom({
          mount: "docs",
          sync: true,
          async getKeys() {
            return Array.from({ length: 40 }, (_, i) => `doc-${String(i).padStart(2, "0")}.md`)
          },
          async getItem(key: string) {
            return {
              content: key === "doc-00.md" ? `body-${bodyVersion}` : `stable-${key}`,
              key,
              mediaType: "text/markdown",
              metadata: key === "doc-01.md" ? { version: metaVersion } : { fixed: true },
            }
          },
        }),
      },
      store,
    }

    await syncWorkspaceSources(definition, store, { sources: "all" })
    expect(writes).toHaveLength(40)

    writes.length = 0
    bodyVersion = 2
    const contentSync = await syncWorkspaceSources(definition, store, { sources: "all" })
    expect(contentSync.sources[0]?.counts).toEqual({ added: 0, removed: 0, unchanged: 39, updated: 1 })
    expect(writes).toEqual(["docs/doc-00.md"])

    writes.length = 0
    metaVersion = 2
    const metaSync = await syncWorkspaceSources(definition, store, { sources: "all" })
    expect(metaSync.sources[0]?.counts).toEqual({ added: 0, removed: 0, unchanged: 39, updated: 1 })
    expect(writes).toEqual(["docs/doc-01.md"])
    expect((await baseStore.readFile("docs/doc-01.md"))?.metadata).toMatchObject({ version: 2 })
  })
})

describe("10WH r7 GitHubWorkspaceStore unchanged-head fast path", () => {
  it("retries a moved head after a metadata read fails", async () => {
    const fake = createFakeGitHub({ repo: "head-retry" })
    fake.commit("main", { "a.md": "first" })
    vi.stubGlobal("fetch", vi.fn(fake.fetch))
    const store = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/head-retry", token: "tok", root: "" }, "head-retry")
    await store.stat("a.md")

    fake.commit("main", {
      "b.md": "second",
      ".vitehub/file-metadata/b.md.json": JSON.stringify({ metadata: { revision: "head-retry" } }),
    })
    let unavailable = true
    fake.respond(request => unavailable && request.path.includes("/git/blobs/") ? new Response(null, { status: 403 }) : undefined)
    await expect(store.stat("b.md")).rejects.toThrow()
    unavailable = false
    await expect(store.stat("b.md")).resolves.toMatchObject({ metadata: { revision: "head-retry" } })
  })

  it("reloads when branch head changes and after discard", async () => {
    const fake = createFakeGitHub({ repo: "head-fast-path" })
    fake.commit("main", { "docs/a.md": "v1\n" })
    vi.stubGlobal("fetch", vi.fn(fake.fetch))

    const store = createGitHubWorkspaceStore({ driver: "github", repo: "onmax/head-fast-path", token: "tok", root: "" }, "head-fast-path")
    expect(new TextDecoder().decode((await store.readFile("docs/a.md"))!.content as Uint8Array)).toBe("v1\n")

    fake.requests.length = 0
    await store.stat("docs/a.md")
    await store.list("docs")
    await store.diff()
    expect(fake.requests.filter(r => r.path.includes("/git/trees/"))).toHaveLength(0)

    fake.commit("main", { "docs/a.md": "v2\n", "docs/b.md": "new\n" })
    fake.requests.length = 0
    expect(await store.stat("docs/b.md")).toMatchObject({ path: "docs/b.md", type: "file" })
    expect(fake.requests.filter(r => r.path.includes("/git/trees/"))).toHaveLength(1)
    expect(new TextDecoder().decode((await store.readFile("docs/a.md"))!.content as Uint8Array)).toBe("v2\n")

    await store.writeFile("docs/a.md", { path: "docs/a.md", content: "local-dirty\n" })
    await (store as unknown as { [workspaceStoreDiscard](): Promise<void> })[workspaceStoreDiscard]()
    expect(new TextDecoder().decode((await store.readFile("docs/a.md"))!.content as Uint8Array)).toBe("v2\n")
  })
})

describe("10WH r7 history marked partial index and Postgres path query", () => {
  it("declares workspace_history_objects_marked on both SQLite and Postgres and uses it in EXPLAIN", async () => {
    expect(getSqliteTableConfig(sqliteHistorySchema.workspaceHistoryObjects).indexes.map(i => i.config.name))
      .toContain("workspace_history_objects_marked")
    expect(getPgTableConfig(pgHistorySchema.workspaceHistoryObjects).indexes.map(i => i.config.name))
      .toContain("workspace_history_objects_marked")

    const req = createRequire(new URL("../../database/package.json", import.meta.url))
    const { PGlite } = req("@electric-sql/pglite") as {
      PGlite: new () => {
        exec(sql: string): Promise<unknown>
        query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>
        close(): Promise<void>
      }
    }
    const pg = new PGlite()
    try {
      await pg.exec(`
        CREATE TABLE workspace_history_workspaces (workspace text PRIMARY KEY, deleted boolean NOT NULL DEFAULT false);
        CREATE TABLE workspace_history_refs (workspace text NOT NULL, ref text NOT NULL, head text, sequence integer NOT NULL DEFAULT 0, PRIMARY KEY (workspace, ref));
        CREATE TABLE workspace_history_revisions (workspace text NOT NULL, id text NOT NULL, ref text NOT NULL, parent_id text, sequence integer NOT NULL, created_at text NOT NULL, message text, metadata json, files integer NOT NULL, bytes bigint NOT NULL, entries json NOT NULL, file_index jsonb NOT NULL, committed boolean NOT NULL DEFAULT false, PRIMARY KEY (workspace, id));
        CREATE INDEX workspace_history_timeline ON workspace_history_revisions (workspace, ref, committed, sequence);
        CREATE TABLE workspace_history_objects (workspace text NOT NULL, digest text NOT NULL, size bigint NOT NULL, PRIMARY KEY (workspace, digest));
        CREATE INDEX workspace_history_objects_live_digest ON workspace_history_objects (workspace, left(digest, 64)) WHERE size >= 0;
        CREATE INDEX workspace_history_objects_marked ON workspace_history_objects (workspace, digest) WHERE size < 0;
        CREATE TABLE workspace_history_metadata (workspace text NOT NULL, key text NOT NULL, value json NOT NULL, PRIMARY KEY (workspace, key));
        CREATE TABLE workspace_history_partitions (parent text NOT NULL, partition text NOT NULL, workspace text NOT NULL UNIQUE, PRIMARY KEY (parent, partition));
        INSERT INTO workspace_history_workspaces (workspace, deleted) VALUES ('ws', false);
      `)
      const values: string[] = []
      for (let i = 0; i < 4_000; i++) {
        const hex = createHash("sha256").update(`marked-${i}`).digest("hex")
        values.push(`('ws', '${hex}-v1', ${i < 4 ? -1 : 128})`)
      }
      await pg.exec(`INSERT INTO workspace_history_objects (workspace, digest, size) VALUES ${values.join(",")};`)
      await pg.exec("ANALYZE workspace_history_objects;")

      const plan = (await pg.query<{ "QUERY PLAN": string }>(
        "EXPLAIN SELECT digest FROM workspace_history_objects WHERE workspace = $1 AND size < 0",
        ["ws"],
      )).rows.map(row => row["QUERY PLAN"]).join("\n")
      expect(plan).toContain("workspace_history_objects_marked")
      expect(plan).not.toContain("Seq Scan on workspace_history_objects")

      const db = drizzlePglite({ client: pg as never })
      const index = postgresHistoryIndex(db as never)
      expect(await index.markedObjects("ws")).toHaveLength(4)

      const d1 = createHash("sha256").update("a-v1").digest("hex")
      const d2 = createHash("sha256").update("a-v2").digest("hex")
      const d3 = createHash("sha256").update("b-v1").digest("hex")
      const publishRev = async (id: string, parentId: string | null, sequence: number, entries: Record<string, { digest: string, size: number, mediaType: string }>) => {
        expect(await index.publish("ws", {
          complete: true,
          ifHead: parentId,
          ifHeads: [],
          keys: [],
          revision: {
            bytes: 100,
            committed: false,
            createdAt: new Date(1700000000000 + sequence * 1000).toISOString(),
            entries,
            files: Object.keys(entries).length,
            id,
            message: null,
            metadata: null,
            parentId,
            ref: "main",
            sequence,
            workspace: "ws",
          },
        })).toBe(true)
      }
      await publishRev("r1", null, 1, { "docs/a.md": { digest: d1, size: 10, mediaType: "text/markdown" } })
      await publishRev("r2", "r1", 2, {
        "docs/a.md": { digest: d1, size: 10, mediaType: "text/markdown" },
        "docs/b.md": { digest: d3, size: 10, mediaType: "text/markdown" },
      })
      await publishRev("r3", "r2", 3, {
        "docs/a.md": { digest: d2, size: 10, mediaType: "text/markdown" },
        "docs/b.md": { digest: d3, size: 10, mediaType: "text/markdown" },
      })
      await publishRev("r4", "r3", 4, { "docs/b.md": { digest: d3, size: 10, mediaType: "text/markdown" } })

      expect((await index.list("ws", { limit: 10, path: "docs/a.md", ref: "main" })).map(r => r.id)).toEqual(["r4", "r3", "r1"])
      expect((await index.list("ws", { limit: 10, path: "docs", ref: "main" })).map(r => r.id)).toEqual(["r4", "r3", "r2", "r1"])
    }
    finally {
      await pg.close()
    }
  })
})

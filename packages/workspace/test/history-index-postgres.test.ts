import { createRequire } from "node:module"

import { drizzle } from "drizzle-orm/pglite"
import { getTableConfig } from "drizzle-orm/pg-core"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { createBlobStorage } from "../../blob/src/storage.ts"
import { createDriver } from "../../blob/src/drivers/fs.ts"
import { createBlobDatabaseWorkspaceStore } from "../src/blob-database.ts"
import { postgresHistoryIndex } from "../src/storage/history-index-postgres.ts"
import { workspaceHistorySchema } from "../src/storage/history-schema-postgres.ts"
import { tempDir } from "./support/temp.ts"

interface PGliteInstance {
  exec(sql: string): Promise<unknown>
  query<T = Record<string, unknown>>(sql: string, params?: unknown[], options?: unknown): Promise<{ rows: T[] }>
  close(): Promise<void>
}

const databaseRequire = createRequire(new URL("../../database/package.json", import.meta.url))
const { PGlite } = databaseRequire("@electric-sql/pglite") as { PGlite: new () => PGliteInstance }

const baseStatements = [
  "CREATE TABLE workspace_history_workspaces (workspace text PRIMARY KEY, deleted boolean NOT NULL DEFAULT false)",
  "CREATE TABLE workspace_history_refs (workspace text NOT NULL, ref text NOT NULL, head text, sequence integer NOT NULL DEFAULT 0, PRIMARY KEY (workspace, ref))",
  "CREATE TABLE workspace_history_revisions (workspace text NOT NULL, id text NOT NULL, ref text NOT NULL, parent_id text, sequence integer NOT NULL, created_at text NOT NULL, message text, metadata json, files integer NOT NULL, bytes bigint NOT NULL, entries json NOT NULL, file_index jsonb NOT NULL, committed boolean NOT NULL DEFAULT false, PRIMARY KEY (workspace, id))",
  "CREATE INDEX workspace_history_timeline ON workspace_history_revisions (workspace, ref, committed, sequence)",
  "CREATE TABLE workspace_history_objects (workspace text NOT NULL, digest text NOT NULL, size bigint NOT NULL, PRIMARY KEY (workspace, digest))",
  "CREATE INDEX IF NOT EXISTS workspace_history_objects_live_digest ON workspace_history_objects (workspace, left(digest, 64)) WHERE size >= 0",
  "CREATE INDEX IF NOT EXISTS workspace_history_objects_marked ON workspace_history_objects (workspace, digest) WHERE size < 0",
  "CREATE TABLE workspace_history_metadata (workspace text NOT NULL, key text NOT NULL, value json NOT NULL, PRIMARY KEY (workspace, key))",
  "CREATE TABLE workspace_history_partitions (parent text NOT NULL, partition text NOT NULL, workspace text NOT NULL UNIQUE, PRIMARY KEY (parent, partition))",
]

describe("postgresHistoryIndex digest expression index on PGlite", () => {
  let pglite: PGliteInstance

  beforeAll(async () => {
    pglite = new PGlite()
    for (const statement of baseStatements) {
      await pglite.exec(statement)
    }
  })

  afterAll(async () => {
    await pglite.close()
  })

  it("declares the (workspace, left(digest, 64)) index and uses Index Scan for objectKey, objectKeys, register, and deleteRef", async () => {
    const indexes = getTableConfig(workspaceHistorySchema.workspaceHistoryObjects).indexes
    expect(indexes.map(idx => idx.config.name)).toContain("workspace_history_objects_live_digest")

    const captured: Array<{ query: string, params?: unknown[] }> = []
    const db = drizzle({
      client: pglite as never,
      logger: { logQuery(query, params) { captured.push({ query, params }) } },
    })
    const index = postgresHistoryIndex(db as never)
    const ws = "ws-index-plan"
    await index.claim(ws, undefined)

    const total = 5_000
    const digests: string[] = []
    const values: string[] = []
    for (let i = 0; i < total; i++) {
      const hex = i.toString(16).padStart(64, "0")
      digests.push(hex)
      values.push(`('${ws}', '${hex}-${i.toString(16).padStart(12, "0")}', 128)`)
    }
    for (let offset = 0; offset < values.length; offset += 1_000) {
      await pglite.exec(`INSERT INTO workspace_history_objects (workspace, digest, size) VALUES ${values.slice(offset, offset + 1_000).join(",")}`)
    }
    await pglite.exec("ANALYZE workspace_history_objects")

    async function explain(query: string, params?: unknown[], rollback = false) {
      if (rollback) await pglite.exec("BEGIN")
      try {
        const result = await pglite.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) ${query}`, params)
        return result.rows.map(row => row["QUERY PLAN"]).join("\n")
      }
      finally {
        if (rollback) await pglite.exec("ROLLBACK")
      }
    }

    captured.length = 0
    const foundKey = await index.objectKey(ws, digests[1500]!)
    expect(foundKey).toMatch(new RegExp(`^${digests[1500]}-`))
    const objectKeyPlan = await explain(captured[0]!.query, captured[0]!.params)
    expect(objectKeyPlan).toContain("workspace_history_objects_live_digest")
    expect(objectKeyPlan).not.toContain("Seq Scan on workspace_history_objects")

    const batchDigests = Array.from({ length: 10 }, (_, i) => digests[i * 450]!)
    captured.length = 0
    const foundKeys = await index.objectKeys(ws, batchDigests)
    expect(foundKeys).toHaveLength(10)
    const objectKeysPlan = await explain(captured[0]!.query, captured[0]!.params)
    expect(objectKeysPlan).toContain("workspace_history_objects_live_digest")
    expect(objectKeysPlan).not.toContain("Seq Scan on workspace_history_objects")

    const newEntries = Array.from({ length: 10 }, (_, i) => {
      const hex = (total + i).toString(16).padStart(64, "0")
      return { digest: hex, key: `${hex}-new-${i}`, size: 64 }
    })
    captured.length = 0
    await index.register(ws, [
      ...newEntries,
      { digest: digests[0]!, key: `${digests[0]}-duplicate`, size: 128 },
    ])
    const registerQuery = captured.find(entry => entry.query.toLowerCase().includes("insert into"))!
    const registerPlan = await explain(registerQuery.query, registerQuery.params, true)
    expect(registerPlan).toContain("workspace_history_objects_live_digest")
    expect(registerPlan).not.toContain("Seq Scan on workspace_history_objects")
    expect(await index.objectKey(ws, newEntries[0]!.digest)).toBe(newEntries[0]!.key)
    expect(await index.hasObject(ws, `${digests[0]}-duplicate`)).toBe(false)

    const refEntries: Record<string, { digest: string, size: number, mediaType: string }> = {}
    const fileIndex: Record<string, { digest: string, size: number, fingerprint: string }> = {}
    for (let i = 0; i < 10; i++) {
      refEntries[`file-${i}.txt`] = { digest: digests[i]!, size: 128, mediaType: "text/plain" }
      fileIndex[JSON.stringify(`file-${i}.txt`)] = { digest: digests[i]!, size: 128, fingerprint: digests[i]! }
    }
    await pglite.query(`INSERT INTO workspace_history_refs (workspace, ref, head, sequence) VALUES ($1, 'run-1', 'rev-1', 1)`, [ws])
    await pglite.query(
      `INSERT INTO workspace_history_revisions (workspace, id, ref, parent_id, sequence, created_at, files, bytes, entries, file_index, committed) VALUES ($1, 'rev-1', 'run-1', NULL, 1, '2026-01-01T00:00:00Z', 10, 1280, $2::json, $3::jsonb, true)`,
      [ws, JSON.stringify(refEntries), JSON.stringify(fileIndex)],
    )
    await pglite.exec("ANALYZE workspace_history_revisions")

    captured.length = 0
    expect(await index.deleteRef(ws, "run-1", "rev-1")).toBe(true)
    const updateQuery = captured.find(entry => entry.query.toLowerCase().startsWith("update"))!
    const marked = await index.markedObjects(ws)
    expect(marked).toHaveLength(10)

    await pglite.exec("UPDATE workspace_history_objects SET size = 128 WHERE size < 0")
    await pglite.query(
      `INSERT INTO workspace_history_revisions (workspace, id, ref, parent_id, sequence, created_at, files, bytes, entries, file_index, committed) VALUES ($1, 'rev-1', 'run-1', NULL, 1, '2026-01-01T00:00:00Z', 10, 1280, $2::json, $3::jsonb, true)`,
      [ws, JSON.stringify(refEntries), JSON.stringify(fileIndex)],
    )
    const deleteRefPlan = await explain(updateQuery.query, updateQuery.params, true)
    expect(deleteRefPlan).toContain("workspace_history_objects_live_digest")
    expect(deleteRefPlan).not.toContain("Seq Scan on workspace_history_objects")
  })

  it("lists directory changes once per revision, including deletions and same-content renames", async () => {
    const blob = createBlobStorage(createDriver({ driver: "fs", base: await tempDir("vitehub-pglite-path-") }))
    const database = drizzle({ client: pglite as never })
    const { history } = createBlobDatabaseWorkspaceStore({ blob, database: database as never, workspace: "directory-history" })
    const files = Object.fromEntries(Array.from({ length: 64 }, (_, i) => {
      const path = `docs/${i}.txt`
      return [path, { path, content: "same" }]
    }))
    const first = await history.commit({ ifHead: null, files })
    const extra = { path: "docs/extra.txt", content: "same" }
    const add = await history.commit({ ifHead: first.id, files: { ...files, [extra.path]: extra } })
    const renamed = { ...extra, path: "docs/new.txt" }
    const rename = await history.commit({ ifHead: add.id, files: { ...files, [renamed.path]: renamed } })
    const remove = await history.commit({ ifHead: rename.id, files })
    await history.commit({ ifHead: remove.id, files: { ...files, "docs-old/a": { path: "docs-old/a", content: "other" } } })

    const page = await history.list({ path: "docs", limit: 2 })
    expect(page.revisions).toEqual([remove, rename])
    expect((await history.list({ path: "docs", cursor: page.cursor })).revisions).toEqual([add, first])
  })

  it("commits, reads, deletes refs, and drops marked objects end-to-end on PGlite", async () => {
    const root = await tempDir("vitehub-pglite-history-")
    const blob = createBlobStorage(createDriver({ driver: "fs", base: root }))
    const database = drizzle({ client: pglite as never })
    const store = createBlobDatabaseWorkspaceStore({ blob, database: database as never, workspace: "e2e-pglite" })

    const main = await store.history.commit({ ifHead: null, files: { "shared.txt": { path: "shared.txt", content: "shared" } } })
    const run = await store.history.commit({
      ref: "run-1",
      ifHead: null,
      files: {
        "shared.txt": { path: "shared.txt", content: "shared" },
        "only-run.txt": { path: "only-run.txt", content: "only-run" },
      },
    })

    expect(await (await store.history.open(run.id)).readFile("only-run.txt")).toBe("only-run")
    expect(await store.history.deleteRef!({ ref: "run-1", ifHead: run.id })).toBe(true)
    expect(await store.history.head({ ref: "run-1" })).toBeNull()
    expect(await (await store.history.open(main.id)).readFile("shared.txt")).toBe("shared")

    const readded = await store.history.commit({
      ref: "run-2",
      ifHead: null,
      files: { "only-run.txt": { path: "only-run.txt", content: "only-run" } },
    })
    expect(await (await store.history.open(readded.id)).readFile("only-run.txt")).toBe("only-run")
  })
})

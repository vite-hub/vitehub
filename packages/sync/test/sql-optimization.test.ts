import { createClient } from "@libsql/client"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { getTableConfig, integer, numeric, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { describe, expect, it, vi } from "vitest"

import { syncChanges, syncState, syncTables } from "../src/database.ts"
import { defineSync } from "../src/define.ts"
import { handleSyncRequest } from "../src/handler.ts"
import { summarizeSync } from "../src/inspect.ts"
import { liveChanges } from "../src/live-changes.ts"
import { wakeLiveStreams } from "../src/live.ts"
import { syncRoute } from "../src/protocol.ts"
import { createSyncHandler, installedSync } from "../src/runtime.ts"
import { createHarness, day, origin, readEvents, teamsOf } from "./handler-harness.ts"

import type { SyncDatabase } from "../src/database.ts"
import type { SyncPullResponse } from "../src/protocol.ts"
import type { SyncServices } from "../src/runtime.ts"

async function queryPlan(client: ReturnType<typeof createClient>, sql: string, args: unknown[] = []): Promise<string[]> {
  const { rows } = await client.execute({ sql: `EXPLAIN QUERY PLAN ${sql}`, args: args as never[] })
  return rows.map(row => String(row.detail))
}

describe("liveChanges SQL optimization", () => {
  it("seeks vitehub_sync_changes by integer primary key instead of scanning vitehub_sync_changes_seq", async () => {
    const client = createClient({ url: ":memory:" })
    await client.executeMultiple(`${syncTables.join(";\n")};`)
    const executed: { sql: string, args: unknown[] }[] = []
    const tracked = new Proxy(client, {
      get(target, property) {
        if (property === "execute") {
          return async (stmt: string | { sql: string, args?: unknown[] }) => {
            if (typeof stmt === "string") executed.push({ sql: stmt, args: [] })
            else executed.push({ sql: stmt.sql, args: stmt.args ?? [] })
            return await target.execute(stmt as never)
          }
        }
        const value: unknown = Reflect.get(target, property, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    })
    const db: SyncDatabase = drizzle({ client: tracked })

    const now = Date.now()
    await client.executeMultiple([
      `INSERT INTO vitehub_sync_changes (table_name, key, op, row, created_at) VALUES ('todos', 'k1', 'put', NULL, ${now})`,
      `INSERT INTO vitehub_sync_changes (table_name, key, op, row, created_at) VALUES ('notes', 'k2', 'put', NULL, ${now})`,
      `INSERT INTO vitehub_sync_changes (table_name, key, op, row, created_at) VALUES ('123_numeric_prefix', 'k3', 'put', NULL, ${now})`,
    ].join(";\n"))

    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    try {
      executed.length = 0
      const idle = await liveChanges(db, 3, 1000)
      expect(idle).toEqual({ tables: new Set(), cursor: 3 })
      expect(executed).toHaveLength(1)

      const plan = await queryPlan(client, executed[0]!.sql, executed[0]!.args)
      expect(plan.some(line => line.includes("USING INTEGER PRIMARY KEY (rowid>?)"))).toBe(true)
      expect(plan.some(line => line.includes("SCAN vitehub_sync_changes"))).toBe(false)

      const delta = await liveChanges(db, 1, 1000)
      expect(delta.cursor).toBe(3)
      expect([...delta.tables].sort()).toEqual(["123_numeric_prefix", "notes"])
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it("handles idle and delta SSE live polls with the PK seek", async () => {
    const notes = sqliteTable("notes", { id: text("id").primaryKey(), teamId: text("team_id").notNull(), body: text("body").notNull() })
    const ddl = "CREATE TABLE `notes` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `body` text NOT NULL)"
    const definition = defineSync({ table: notes, where: ({ user }) => user ? { teamId: teamsOf(user) } : false })
    const app = await createHarness({ name: "notes", definition, ddl: [ddl], live: { interval: 25, seconds: 10 } })
    const alice = { user: "alice", teams: ["a"] }
    const held = await app.start(alice)

    const { response, abort } = await app.live(alice, [{ scope: held.scope, version: held.version, cursor: held.cursor }])
    const events = readEvents(response)
    expect(await events.next(1000)).toMatchObject({ event: "open" })

    expect(await events.next(120)).toBe("timeout")
    const liveSql = app.sqls.find(statement => statement.includes("group by +\"vitehub_sync_changes\".\"table_name\""))
    expect(liveSql).toBeDefined()

    await app.db.insert(notes).values({ id: "n1", teamId: "a", body: "Fresh" })
    wakeLiveStreams(app.services.db, "notes")
    const pulled = await events.next(2000)
    expect(pulled).toMatchObject({ event: "pull", data: { name: "notes", pull: { rows: [{ id: "n1", body: "Fresh" }], deleted: [] } } })
    abort()

    const plan = await queryPlan(app.client, liveSql!, [held.cursor])
    expect(plan.some(line => line.includes("USING INTEGER PRIMARY KEY (rowid>?)"))).toBe(true)
  })
})

describe("pullPart single-query LEFT JOIN optimization", () => {
  it("avoids column name collisions with syncChanges metadata and handles nullable/typed columns on LEFT JOIN misses", async () => {
    const colliding = sqliteTable("colliding", {
      id: text("id").primaryKey(),
      ownerId: text("owner_id").notNull(),
      seq: integer("seq").notNull(),
      key: text("key").notNull(),
      op: text("op").notNull(),
      row: text("row"),
      current: text("current"),
      putRow: text("put_row"),
      vitehubSyncSeq: integer("vitehub_sync_seq").notNull(),
      vitehubSyncKey: text("vitehub_sync_key").notNull(),
      vitehubSyncOp: text("vitehub_sync_op").notNull(),
      vitehubSyncRow: text("vitehub_sync_row"),
      done: integer("done", { mode: "boolean" }).notNull().default(false),
      total: numeric("total", { mode: "bigint" }).notNull(),
      at: integer("at", { mode: "timestamp_ms" }),
    })
    const ddl = [
      "CREATE TABLE `colliding` (",
      "`id` text PRIMARY KEY NOT NULL,",
      "`owner_id` text NOT NULL,",
      "`seq` integer NOT NULL,",
      "`key` text NOT NULL,",
      "`op` text NOT NULL,",
      "`row` text,",
      "`current` text,",
      "`put_row` text,",
      "`vitehub_sync_seq` integer NOT NULL,",
      "`vitehub_sync_key` text NOT NULL,",
      "`vitehub_sync_op` text NOT NULL,",
      "`vitehub_sync_row` text,",
      "`done` integer DEFAULT 0 NOT NULL,",
      "`total` numeric NOT NULL,",
      "`at` integer",
      ")",
    ].join(" ")
    const definition = defineSync({
      table: colliding,
      where: ({ user }) => user ? { ownerId: user.id } : false,
    })
    const app = await createHarness({ name: "colliding", definition, ddl: [ddl] })
    const alice = await app.start("alice")
    const bob = await app.start("bob")

    await app.db.insert(colliding).values([
      {
        id: "r1",
        ownerId: "alice",
        seq: 777,
        key: "custom-key-1",
        op: "delete",
        row: "payload-row-1",
        current: "cur-1",
        putRow: "nested-1",
        vitehubSyncSeq: 999,
        vitehubSyncKey: "collision-key",
        vitehubSyncOp: "move",
        vitehubSyncRow: "collision-row",
        done: true,
        total: 9007199254740993n,
        at: new Date(1_700_000_000_000),
      },
      {
        id: "r2",
        ownerId: "bob",
        seq: 888,
        key: "bob-key",
        op: "put",
        row: null,
        current: null,
        putRow: null,
        vitehubSyncSeq: 111,
        vitehubSyncKey: "bob-sync-key",
        vitehubSyncOp: "put",
        vitehubSyncRow: null,
        done: false,
        total: 9007199254740995n,
        at: null,
      },
    ])

    app.sqls.length = 0
    const pull1 = (await app.pull("alice", { cursor: alice.cursor, scope: alice.scope, version: alice.version })).body
    expect(app.sqls).toHaveLength(3)
    expect(app.sqls.some(statement => statement.includes("inner join"))).toBe(false)
    expect(pull1.reset).toBe(false)
    expect(pull1.deleted).toEqual([])
    expect(pull1.rows).toEqual([{
      id: "r1",
      ownerId: "alice",
      seq: 777,
      key: "custom-key-1",
      op: "delete",
      row: "payload-row-1",
      current: "cur-1",
      putRow: "nested-1",
      vitehubSyncSeq: 999,
      vitehubSyncKey: "collision-key",
      vitehubSyncOp: "move",
      vitehubSyncRow: "collision-row",
      done: true,
      total: "9007199254740993",
      at: new Date(1_700_000_000_000).toISOString(),
    }])

    await app.db.delete(colliding).where(eq(colliding.id, "r1"))
    const pull2 = (await app.pull("alice", { cursor: pull1.cursor, scope: alice.scope, version: alice.version })).body
    expect(pull2).toMatchObject({ reset: false, rows: [], deleted: ["r1"], more: false })

    const bobPull = (await app.pull("bob", { cursor: bob.cursor, scope: bob.scope, version: bob.version })).body
    expect(bobPull.rows).toMatchObject([{ id: "r2", seq: 888, total: "9007199254740995", vitehubSyncSeq: 111 }])
  })

  it("handles rapid put, update, delete, re-insert, and multi-tenant scope moves within one cursor window", async () => {
    const items = sqliteTable("items", {
      id: text("id").primaryKey(),
      teamId: text("team_id").notNull(),
      title: text("title").notNull(),
    })
    const ddl = "CREATE TABLE `items` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `title` text NOT NULL)"
    const definition = defineSync({
      table: items,
      where: ({ user }) => user ? { teamId: teamsOf(user) } : false,
    })
    const app = await createHarness({ name: "items", definition, ddl: [ddl] })
    const alice = { user: "alice", teams: ["a"] }
    const bob = { user: "bob", teams: ["b"] }
    const both = { user: "dave", teams: ["a", "b"] }

    await app.db.insert(items).values([
      { id: "del-then-readd", teamId: "a", title: "v1" },
      { id: "del-then-other", teamId: "a", title: "v1" },
      { id: "move-out-and-back", teamId: "a", title: "v1" },
      { id: "move-a-to-b", teamId: "a", title: "v1" },
    ])
    const aStart = await app.start(alice)
    const bStart = await app.start(bob)
    const bothStart = await app.start(both)

    await app.db.insert(items).values({ id: "ephemeral", teamId: "a", title: "tmp" })
    await app.db.update(items).set({ title: "tmp2" }).where(eq(items.id, "ephemeral"))
    await app.db.delete(items).where(eq(items.id, "ephemeral"))

    await app.db.delete(items).where(eq(items.id, "del-then-readd"))
    await app.db.insert(items).values({ id: "del-then-readd", teamId: "a", title: "v2" })

    await app.db.delete(items).where(eq(items.id, "del-then-other"))
    await app.db.insert(items).values({ id: "del-then-other", teamId: "b", title: "bob-v2" })

    await app.db.update(items).set({ teamId: "b", title: "in-b" }).where(eq(items.id, "move-out-and-back"))
    await app.db.update(items).set({ teamId: "a", title: "back-in-a" }).where(eq(items.id, "move-out-and-back"))

    await app.db.update(items).set({ teamId: "b", title: "now-b" }).where(eq(items.id, "move-a-to-b"))

    const aPull = (await app.pull(alice, { cursor: aStart.cursor, scope: aStart.scope, version: aStart.version })).body
    expect(aPull.rows.map(row => [row.id, row.title])).toEqual([
      ["del-then-readd", "v2"],
      ["move-out-and-back", "back-in-a"],
    ])
    expect(aPull.deleted.sort()).toEqual(["del-then-other", "ephemeral", "move-a-to-b"])

    const bPull = (await app.pull(bob, { cursor: bStart.cursor, scope: bStart.scope, version: bStart.version })).body
    expect(bPull.rows.map(row => [row.id, row.title])).toEqual([
      ["del-then-other", "bob-v2"],
      ["move-a-to-b", "now-b"],
    ])
    expect(bPull.deleted).toEqual(["move-out-and-back"])

    const bothPull = (await app.pull(both, { cursor: bothStart.cursor, scope: bothStart.scope, version: bothStart.version })).body
    expect(bothPull.rows.map(row => [row.id, row.title])).toEqual([
      ["del-then-readd", "v2"],
      ["del-then-other", "bob-v2"],
      ["move-out-and-back", "back-in-a"],
      ["move-a-to-b", "now-b"],
    ])
    expect(bothPull.deleted).toEqual(["ephemeral"])
  })

  it("paginates multi-page backlogs accurately and converges to the exact snapshot", async () => {
    const tasks = sqliteTable("tasks", {
      id: text("id").primaryKey(),
      ownerId: text("owner_id").notNull(),
      title: text("title").notNull(),
    })
    const ddl = "CREATE TABLE `tasks` (`id` text PRIMARY KEY NOT NULL, `owner_id` text NOT NULL, `title` text NOT NULL)"
    const definition = defineSync({
      table: tasks,
      where: ({ user }) => user ? { ownerId: user.id } : false,
    })
    const app = await createHarness({ name: "tasks", definition, ddl: [ddl] })
    const alice = await app.start("user-3")

    const statements: string[] = []
    for (let i = 0; i < 1150; i++) {
      statements.push(`INSERT INTO tasks (id, owner_id, title) VALUES ('t-${i}', 'user-${i % 25}', 'Task ${i}')`)
    }
    for (let i = 0; i < 50; i++) {
      const idx = i * 20 + 3
      statements.push(`UPDATE tasks SET owner_id = 'user-99' WHERE id = 't-${idx}'`)
    }
    for (let i = 0; i < 50; i++) {
      const idx = i * 20 + 13
      statements.push(`DELETE FROM tasks WHERE id = 't-${idx}'`)
    }
    await app.client.executeMultiple(statements.join(";\n"))

    const state = new Map<string, Record<string, unknown>>()
    let cursor = alice.cursor
    let pages = 0
    for (;;) {
      const { body } = await app.pull("user-3", { cursor, scope: alice.scope, version: alice.version })
      expect(body.reset).toBe(false)
      expect(body.cursor).toBeGreaterThan(cursor)
      pages++
      for (const id of body.deleted) state.delete(id)
      for (const row of body.rows) state.set(String(row.id), row)
      cursor = body.cursor
      if (!body.more) break
    }

    expect(pages).toBe(3)
    const snapshot = (await app.pull("user-3")).body
    expect(cursor).toBe(snapshot.cursor)
    const materialized = [...state.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)))
    const expected = [...snapshot.rows].sort((a, b) => String(a.id).localeCompare(String(b.id)))
    expect(materialized).toEqual(expected)
  })
})

describe("compact partial index optimization", () => {
  it("declares vitehub_sync_changes_exits in both syncSchema and syncTables and uses it in compact() and inspect()", async () => {
    const config = getTableConfig(syncChanges)
    const exitIndex = config.indexes.find(item => item.config.name === "vitehub_sync_changes_exits")
    expect(exitIndex).toBeDefined()
    expect(syncTables.some(statement => statement.includes("vitehub_sync_changes_exits") && statement.includes("WHERE op <> 'put'"))).toBe(true)

    const todos = sqliteTable("todos", {
      id: text("id").primaryKey(),
      ownerId: text("owner_id").notNull(),
      title: text("title").notNull(),
    })
    const ddl = "CREATE TABLE `todos` (`id` text PRIMARY KEY NOT NULL, `owner_id` text NOT NULL, `title` text NOT NULL)"
    const definition = defineSync({
      table: todos,
      where: ({ user }) => user ? { ownerId: user.id } : false,
      write: true,
    })
    const app = await createHarness({ name: "todos", definition, ddl: [ddl] })
    const alice = await app.start("alice")

    const oldTs = app.clock.now - 35 * day
    const recentTs = app.clock.now - 1 * day
    await app.client.executeMultiple([
      `INSERT INTO todos (id, owner_id, title) VALUES ('old-put', 'alice', 'Keep old put')`,
      `UPDATE vitehub_sync_changes SET created_at = ${oldTs} WHERE key = 'old-put'`,
      `INSERT INTO vitehub_sync_changes (table_name, key, op, row, created_at) VALUES ('todos', 'old-del', 'delete', '{"id":"old-del","owner_id":"alice"}', ${oldTs})`,
      `INSERT INTO vitehub_sync_changes (table_name, key, op, row, created_at) VALUES ('todos', 'old-move', 'move', '{"id":"old-move","owner_id":"alice"}', ${oldTs + 1})`,
      `INSERT INTO vitehub_sync_changes (table_name, key, op, row, created_at) VALUES ('todos', 'new-del', 'delete', '{"id":"new-del","owner_id":"alice"}', ${recentTs})`,
    ].join(";\n"))

    const oldMoveSeq = Number((await app.client.execute("SELECT seq FROM vitehub_sync_changes WHERE key = 'old-move'")).rows[0]!.seq)

    app.sqls.length = 0
    const pushed = await app.push("alice", {
      account: alice.account,
      scope: alice.scope,
      version: alice.version,
      cursor: alice.cursor,
      mutations: [{ id: "m1", op: "insert", value: { id: "fresh", title: "Fresh" } }],
    })
    expect(pushed.status).toBe(200)

    const floorSql = app.sqls.find(statement => statement.startsWith("INSERT INTO \"vitehub_sync_state\"") && statement.includes("created_at"))
    const deleteSql = app.sqls.find(statement => statement.startsWith("delete from \"vitehub_sync_changes\"") && statement.includes("created_at"))
    expect(floorSql).toBeDefined()
    expect(deleteSql).toBeDefined()

    const remaining = await app.db.select({ key: syncChanges.key, op: syncChanges.op }).from(syncChanges).orderBy(syncChanges.seq)
    expect(remaining).toEqual([
      { key: "old-put", op: "put" },
      { key: "new-del", op: "delete" },
      { key: "fresh", op: "put" },
    ])
    const [state] = await app.db.select().from(syncState).where(eq(syncState.tableName, "todos"))
    expect(state?.floor).toBe(oldMoveSeq)

    expect((await app.pull("alice", { cursor: oldMoveSeq - 1, scope: alice.scope, version: alice.version })).body.reset).toBe(true)
    expect((await app.pull("alice", { cursor: oldMoveSeq, scope: alice.scope, version: alice.version })).body).toMatchObject({
      reset: false,
      rows: [{ id: "fresh", title: "Fresh" }],
      deleted: ["new-del"],
    })

    app.sqls.length = 0
    createSyncHandler({ definitions: { todos: definition }, db: () => app.db })
    const summaries = await summarizeSync(installedSync()!)
    expect(summaries[0]).toMatchObject({ name: "todos", exits: 1, floor: oldMoveSeq })
    const exitCountSql = app.sqls.find(statement => statement.includes("op\" <> 'put'") && statement.includes("count("))
    expect(exitCountSql).toBeDefined()

    const floorPlan = await queryPlan(app.client, floorSql!, ["todos", "todos", app.clock.now - 30 * day])
    const deletePlan = await queryPlan(app.client, deleteSql!, ["todos", app.clock.now - 30 * day])
    const inspectPlan = await queryPlan(app.client, exitCountSql!, ["todos"])
    expect(floorPlan.some(line => line.includes("USING INDEX vitehub_sync_changes_exits (table_name=? AND created_at<?)"))).toBe(true)
    expect(deletePlan.some(line => line.includes("USING INDEX vitehub_sync_changes_exits (table_name=? AND created_at<?)"))).toBe(true)
    expect(inspectPlan.some(line => line.includes("USING INDEX vitehub_sync_changes_exits (table_name=?)"))).toBe(true)
  })

  it("handles duplicate put rows cleanly without unique put index in the single-query pullPart", async () => {
    const client = createClient({ url: ":memory:" })
    const tablesWithoutUniquePut = syncTables.filter(statement => !statement.includes("vitehub_sync_changes_put"))
    const issues = sqliteTable("issues", { id: text("id").primaryKey(), teamId: text("team_id").notNull(), title: text("title").notNull() })
    await client.executeMultiple(`${[...tablesWithoutUniquePut, "CREATE TABLE `issues` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `title` text NOT NULL)"].join(";\n")};`)
    const db: SyncDatabase = drizzle({ client })
    const definition = defineSync({ table: issues, where: () => ({ teamId: "t1" }), write: true })
    const services: SyncServices = { db, definitions: { issues: definition } }

    const start = await (await handleSyncRequest("issues", definition, new Request(new URL(syncRoute("issues"), origin)), services)).json() as SyncPullResponse
    await client.executeMultiple([
      "INSERT INTO issues (id, team_id, title) VALUES ('a', 't1', 'A'), ('b', 't1', 'B')",
      `INSERT INTO vitehub_sync_changes (table_name, key, op, row, created_at) VALUES ('issues', 'a', 'put', NULL, ${Date.now()})`,
    ].join(";\n"))

    const url = new URL(syncRoute("issues"), origin)
    url.searchParams.set("cursor", String(start.cursor))
    url.searchParams.set("scope", start.scope.id)
    url.searchParams.set("version", start.version)
    const body = await (await handleSyncRequest("issues", definition, new Request(url), services)).json() as SyncPullResponse
    expect(body.rows.map(row => row.id)).toEqual(["b", "a"])
  })
})

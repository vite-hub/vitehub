import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/d1"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Miniflare } from "miniflare"
import { afterAll, beforeAll, expect, it } from "vitest"

import { syncTables } from "../src/database.ts"
import { defineSync } from "../src/define.ts"
import { syncLiveRoute } from "../src/protocol.ts"
import { handleSyncLiveRequest, handleSyncRequest } from "../src/runtime.ts"
import { origin, readEvents, teamsOf } from "./handler-harness.ts"

import type { SyncPullResponse, SyncPushResponse } from "../src/protocol.ts"
import type { SyncLiveServices, SyncServices } from "../src/runtime.ts"
import type { SyncDefinition } from "../src/types.ts"

const columns = {
  id: text("id").primaryKey(),
  teamId: text("team_id").notNull(),
  title: text("title").notNull(),
  done: integer("done", { mode: "boolean" }).notNull().default(false),
}
const issues = sqliteTable("issues", columns)
const labeled = sqliteTable("issues", { ...columns, label: text("label") })

const counted = { id: text("id").primaryKey(), teamId: text("team_id").notNull(), count: integer("count").notNull().default(0) }
const cards = sqliteTable("cards", counted)
const notes = sqliteTable("notes", counted)

declare global {
  interface ViteHubSyncMap {
    d1Notes: SyncDefinition<typeof notes>
  }
}

let worker: Miniflare
let d1: Awaited<ReturnType<Miniflare["getD1Database"]>>

beforeAll(async () => {
  worker = new Miniflare({ compatibilityDate: "2026-07-14", d1Databases: ["DB"], modules: true, script: "export default { fetch() { return new Response('sync d1 test') } }" })
  d1 = await worker.getD1Database("DB")
  await d1.batch([...syncTables, "CREATE TABLE `issues` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `title` text NOT NULL, `done` integer DEFAULT 0 NOT NULL)"].map(statement => d1.prepare(statement)))
})
afterAll(async () => {
  await worker?.dispose()
})

function processOf<TTable, TRow, TArgs>(definition: SyncDefinition<TTable, TRow, TArgs>, name = "issues", definitions?: SyncServices["definitions"]) {
  const route = `/_vitehub/sync/${name}`
  const services: SyncServices = {
    db: () => drizzle(d1),
    identify: async (request) => {
      const id = request.headers.get("x-user")
      return id ? { user: { id, teams: (request.headers.get("x-teams") ?? "").split(",") }, session: null } : null
    },
    ...(definitions ? { definitions } : {}),
  }
  const headers = (caller: { user: string, teams: string[] }) => ({ "x-user": caller.user, "x-teams": caller.teams.join(",") })
  return {
    async pull(caller: { user: string, teams: string[] }, held: { cursor?: number, scope?: string, version?: string, where?: Record<string, unknown> } = {}) {
      const url = new URL(route, origin)
      if (held.cursor !== undefined) url.searchParams.set("cursor", String(held.cursor))
      if (held.scope) url.searchParams.set("scope", held.scope)
      if (held.version) url.searchParams.set("version", held.version)
      if (held.where) url.searchParams.set("where", JSON.stringify(held.where))
      return await (await handleSyncRequest(name, definition, new Request(url, { headers: headers(caller) }), services)).json() as SyncPullResponse
    },
    async push(caller: { user: string, teams: string[] }, account: string, mutations: unknown[]) {
      const request = new Request(new URL(route, origin), { method: "POST", headers: { "content-type": "application/json", origin, ...headers(caller) }, body: JSON.stringify({ account, mutations }) })
      return await (await handleSyncRequest(name, definition, request, services)).json() as SyncPushResponse
    },
  }
}

const held = (pull: SyncPullResponse, where?: Record<string, unknown>) => ({ cursor: pull.cursor, scope: pull.scope.id, version: pull.version, ...(where ? { where } : {}) })
const alice = { user: "alice", teams: ["a"] }
const bob = { user: "bob", teams: ["b"] }

it("captures every write on a local D1 with triggers, also after a migration adds a column", async () => {
  const db = drizzle(d1)
  const server = processOf(defineSync({ table: issues, where: ({ user }) => user ? { teamId: teamsOf(user) } : false }))
  const a = await server.pull(alice)
  const b = await server.pull(bob)

  await db.insert(issues).values([{ id: "i1", teamId: "a", title: "From a job" }, { id: "i2", teamId: "b", title: "Other team" }])
  const added = await server.pull(alice, held(a))
  expect(added).toMatchObject({ reset: false, rows: [{ id: "i1", title: "From a job" }], deleted: [] })
  await db.update(issues).set({ teamId: "b" }).where(eq(issues.id, "i1"))
  const moved = await server.pull(alice, held(added))
  expect(moved).toMatchObject({ reset: false, rows: [], deleted: ["i1"] })
  expect((await server.pull(bob, held(b))).rows.map(row => row.id).sort()).toEqual(["i1", "i2"])

  const pushed = await server.push(alice, a.account, [{ id: "m1", op: "insert", value: { id: "i3", teamId: "a", title: "Pushed" } }, { id: "m2", op: "insert", value: { id: "i4", teamId: "a" } }])
  expect(pushed.results).toEqual([{ id: "m1", status: "applied" }, { id: "m2", status: "rejected", error: expect.objectContaining({ code: "SYNC_INVALID", message: expect.stringContaining("NOT NULL") }) }])
  expect((await server.push(alice, a.account, [{ id: "m1", op: "insert", value: { id: "i3", teamId: "a", title: "Pushed" } }])).results).toEqual([{ id: "m1", status: "duplicate" }])
  const pushedPull = await server.pull(alice, held(moved))
  expect(pushedPull).toMatchObject({ reset: false, rows: [{ id: "i3" }], deleted: [] })

  await d1.prepare("ALTER TABLE `issues` ADD COLUMN `label` text").run()
  await d1.prepare("INSERT INTO `issues` (`id`, `team_id`, `title`, `label`) VALUES ('i5', 'a', 'Bug', 'bug')").run()
  expect(await server.pull(alice, held(pushedPull))).toMatchObject({ reset: false, rows: [{ id: "i5" }] })

  const next = processOf(defineSync({ table: labeled, where: ({ user }) => user ? { teamId: teamsOf(user) } : false, subsets: ["label"] }))
  const bugs = await next.pull(alice, { where: { label: "bug" } })
  expect(bugs.rows.map(row => row.id)).toEqual(["i5"])
  await drizzle(d1).update(labeled).set({ label: "feature" }).where(eq(labeled.id, "i5"))
  expect(await next.pull(alice, held(bugs, { label: "bug" }))).toMatchObject({ reset: false, rows: [], deleted: ["i5"] })

  await d1.prepare("ALTER TABLE `issues` DROP COLUMN `done`").run()
  await d1.prepare("DELETE FROM `issues` WHERE `id` = 'i2'").run()
  const { results } = await d1.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all()
  expect(results).toEqual([{ name: "vitehub_sync_issues_delete" }, { name: "vitehub_sync_issues_insert" }, { name: "vitehub_sync_issues_replace_insert" }, { name: "vitehub_sync_issues_replace_update" }, { name: "vitehub_sync_issues_update" }])
})

it("applies an action that reads 60 rows of two definitions on D1, which allows 100 parameters in a statement", async () => {
  await d1.batch(["cards", "notes"].map(table => d1.prepare(`CREATE TABLE \`${table}\` (\`id\` text PRIMARY KEY NOT NULL, \`team_id\` text NOT NULL, \`count\` integer DEFAULT 0 NOT NULL)`)))
  const ids = Array.from({ length: 30 }, (_, index) => `k${index}`)
  await d1.batch(["cards", "notes"].map(table => d1.prepare(`INSERT INTO \`${table}\` (\`id\`, \`team_id\`) SELECT value, 'a' FROM json_each(?)`).bind(JSON.stringify(ids))))
  const db = drizzle(d1)
  const noteSync = defineSync({ table: notes, where: ({ user }) => user ? { teamId: teamsOf(user) } : false })
  const cardSync = defineSync({
    table: cards,
    where: ({ user }) => user ? { teamId: teamsOf(user) } : false,
    actions: {
      bump: async ({ get, update, sync }, { ids: keys }: { ids: string[] }) => {
        for (const key of keys) {
          const card = await get(key)
          if (card) update(key, { count: card.count + 1 })
          const note = await sync("d1Notes").get(key)
          if (note) sync("d1Notes").update(key, { count: note.count + 1 })
        }
      },
    },
  })
  const server = processOf(cardSync, "cards", { cards: cardSync, d1Notes: noteSync })
  const { account } = await server.pull(alice)
  const pushed = await server.push(alice, account, [{ id: "b1", op: "action", name: "bump", args: { ids: [...ids, "gone"] } }])
  expect(pushed.results).toEqual([{ id: "b1", status: "applied" }])
  expect((await db.select().from(cards)).every(row => row.count === 1)).toBe(true)
  expect((await db.select().from(notes)).every(row => row.count === 1)).toBe(true)
}, 30_000)

it("streams a change of 50 stores on D1, where one batch of 200 statements pulls them all", async () => {
  await d1.prepare("CREATE TABLE `tickets` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `title` text NOT NULL)").run()
  const tickets = sqliteTable("tickets", { id: text("id").primaryKey(), teamId: text("team_id").notNull(), title: text("title").notNull() })
  const definition = defineSync({ table: tickets, where: ({ user }) => user ? { teamId: teamsOf(user) } : false })
  const teams = Array.from({ length: 50 }, (_, index) => `t${index}`)
  const caller = { user: "alice", teams }
  const server = processOf(definition, "tickets", { tickets: definition })
  const pulls = []
  for (const teamId of teams) pulls.push({ name: "tickets", ...held(await server.pull(caller, { where: { teamId } }), { teamId }) })
  const services: SyncLiveServices = { db: () => drizzle(d1), definitions: { tickets: definition }, identify: async () => ({ user: { id: "alice", teams }, session: null }), live: { interval: 50, seconds: 20 } }
  const controller = new AbortController()
  const response = await handleSyncLiveRequest(new Request(new URL(syncLiveRoute, origin), { method: "POST", signal: controller.signal, headers: { "content-type": "application/json", origin }, body: JSON.stringify({ pulls }) }), services)
  const events = readEvents(response)
  expect(await events.next(5000)).toMatchObject({ event: "open" })

  await d1.prepare("INSERT INTO `tickets` (`id`, `team_id`, `title`) SELECT 'x-' || value, value, 'New' FROM json_each(?)").bind(JSON.stringify(teams)).run()
  const streamed = new Set<unknown>()
  while (streamed.size < teams.length) {
    const event = await events.next(10_000)
    if (typeof event !== "object") throw new Error(`The stream sent ${streamed.size} of ${teams.length} pulls, then: ${event}`)
    const { where, pull } = event.data as { where: { teamId: string }, pull: SyncPullResponse }
    expect(pull.rows).toEqual([{ id: `x-${where.teamId}`, teamId: where.teamId, title: "New" }])
    streamed.add(where.teamId)
  }
  controller.abort()
}, 30_000)

it("pulls tables whose column names collide with vitehub_sync_changes columns cleanly on D1 batch()", async () => {
  await d1.prepare("CREATE TABLE `events` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `seq` integer NOT NULL, `key` text NOT NULL, `op` text NOT NULL, `row` text, `vitehub_sync_seq` integer NOT NULL)").run()
  const eventsTable = sqliteTable("events", {
    id: text("id").primaryKey(),
    teamId: text("team_id").notNull(),
    seq: integer("seq").notNull(),
    key: text("key").notNull(),
    op: text("op").notNull(),
    row: text("row"),
    vitehubSyncSeq: integer("vitehub_sync_seq").notNull(),
  })
  const definition = defineSync({ table: eventsTable, where: ({ user }) => user ? { teamId: teamsOf(user) } : false })
  const server = processOf(definition, "events", { events: definition })
  const start = await server.pull(alice)

  await drizzle(d1).insert(eventsTable).values([
    { id: "e1", teamId: "a", seq: 42, key: "k-user", op: "delete", row: "user-row", vitehubSyncSeq: 900 },
    { id: "e2", teamId: "b", seq: 99, key: "k-other", op: "put", row: null, vitehubSyncSeq: 901 },
  ])
  const added = await server.pull(alice, held(start))
  expect(added).toMatchObject({
    reset: false,
    deleted: [],
    rows: [{ id: "e1", teamId: "a", seq: 42, key: "k-user", op: "delete", row: "user-row", vitehubSyncSeq: 900 }],
  })

  await drizzle(d1).delete(eventsTable).where(eq(eventsTable.id, "e1"))
  const removed = await server.pull(alice, held(added))
  expect(removed).toMatchObject({ reset: false, rows: [], deleted: ["e1"] })
}, 30_000)

import { createClient } from "@libsql/client"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { describe, expect, it } from "vitest"

import { createSyncLive } from "../src/client/live.ts"
import { createMemoryStorage } from "../src/client/storage.ts"
import { createSyncStore } from "../src/client/store.ts"
import { pullChange } from "../src/client/view.ts"
import { negotiateEncoding } from "../src/compress.ts"
import { syncState, syncTables } from "../src/database.ts"
import { defineSync } from "../src/define.ts"
import { handleSyncLiveRequest, handleSyncRequest } from "../src/handler.ts"
import { wakeLiveStreams } from "../src/live.ts"
import { syncLiveRoute, syncRoute } from "../src/protocol.ts"
import { createFakeBrowser, until } from "./client-harness.ts"
import { serveNotes } from "./client-http-harness.ts"
import { createHarness, origin, readEvents, teamsOf } from "./handler-harness.ts"

import type { SyncDatabase } from "../src/database.ts"
import type { SyncPullDelta, SyncPullResponse, SyncPushResponse } from "../src/protocol.ts"
import type { SyncLiveServices, SyncServices } from "../src/runtime.ts"

const issues = sqliteTable("issues", {
  id: text("id").primaryKey(),
  teamId: text("team_id").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  status: text("status").notNull().default("open"),
  priority: integer("priority").notNull().default(0),
  done: integer("done", { mode: "boolean" }).notNull().default(false),
  assignee: text("assignee"),
  label: text("label"),
})

const issuesDdl = "CREATE TABLE `issues` (`id` text PRIMARY KEY NOT NULL, `team_id` text NOT NULL, `title` text NOT NULL, `body` text DEFAULT '' NOT NULL, `status` text DEFAULT 'open' NOT NULL, `priority` integer DEFAULT 0 NOT NULL, `done` integer DEFAULT 0 NOT NULL, `assignee` text, `label` text)"

const encoder = new TextEncoder()

async function createUnindexedChangeLog() {
  const client = createClient({ url: ":memory:" })
  const tablesWithoutUniquePut = syncTables.filter(statement => !statement.includes("vitehub_sync_changes_put"))
  await client.executeMultiple(`${[...tablesWithoutUniquePut, issuesDdl].join(";\n")};`)
  const db: SyncDatabase = drizzle({ client })
  const definition = defineSync({ table: issues, where: () => ({ teamId: "team-a" }), write: true })
  const services: SyncServices = { db, definitions: { issues: definition } }
  return { client, db, definition, services }
}

function realisticRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `issue-${String(index).padStart(4, "0")}-${((index * 2654435761) >>> 0).toString(16)}`,
    teamId: "team-a",
    title: `Task #${index}: optimize wire payload ${(index * 7919) % 1000}`,
    body: `Item ${index} tracks sync payload sizing, cursor state, and snapshot delivery across shard ${index % 17} with code ${((index * 1103515245 + 12345) >>> 0).toString(36)}.`,
    status: ["open", "in_progress", "done"][index % 3]!,
    priority: index % 4,
    done: index % 3 === 0,
    assignee: `user-${index % 12}`,
    label: ["perf", "sync", "wire", "client"][index % 4]!,
  }))
}

describe("row put deduplication", () => {
  it("deduplicates repeated put rows for a hot key and advances cursor cleanly", async () => {
    const { client, definition, services } = await createUnindexedChangeLog()
    const start = await (await handleSyncRequest("issues", definition, new Request(new URL(syncRoute("issues"), origin)), services)).json() as SyncPullResponse

    await client.execute({
      sql: "INSERT INTO issues (id, team_id, title, body) VALUES (?, ?, ?, ?)",
      args: ["hot-1", "team-a", "Latest title", "payload ".repeat(30)],
    })
    for (let index = 0; index < 19; index++) {
      await client.execute({
        sql: "INSERT INTO vitehub_sync_changes (table_name, key, op, row, created_at) VALUES (?, ?, ?, NULL, ?)",
        args: ["issues", "hot-1", "put", Date.now() + index],
      })
    }

    const url = new URL(syncRoute("issues"), origin)
    url.searchParams.set("cursor", String(start.cursor))
    url.searchParams.set("scope", start.scope.id)
    url.searchParams.set("version", start.version)
    const response = await handleSyncRequest("issues", definition, new Request(url), services)
    const rawBytes = (await response.clone().arrayBuffer()).byteLength
    const body = await response.json() as SyncPullResponse

    expect(body.reset).toBe(false)
    expect(body.rows).toHaveLength(1)
    expect(body.rows[0]).toMatchObject({ id: "hot-1", title: "Latest title" })
    expect(body.deleted).toEqual([])
    expect(body.cursor).toBe(start.cursor + 20)

    const repeatedBytes = encoder.encode(JSON.stringify({ ...body, rows: Array.from({ length: 20 }, () => body.rows[0]) })).byteLength
    expect(rawBytes).toBeLessThan(repeatedBytes * 0.2)

    const dedupedChange = pullChange(undefined, body, [])
    const repeatedChange = pullChange(undefined, { ...body, rows: Array.from({ length: 20 }, () => body.rows[0]!) }, [])
    expect(new Map(dedupedChange.put)).toEqual(new Map(repeatedChange.put))

    url.searchParams.set("cursor", String(body.cursor))
    const next = await (await handleSyncRequest("issues", definition, new Request(url), services)).json() as SyncPullResponse
    expect(next).toMatchObject({ reset: false, rows: [], deleted: [], cursor: body.cursor })
  })

  it("preserves ascending latest-seq order across interleaved keys and handles deletes", async () => {
    const { client, definition, services } = await createUnindexedChangeLog()
    const start = await (await handleSyncRequest("issues", definition, new Request(new URL(syncRoute("issues"), origin)), services)).json() as SyncPullResponse

    await client.executeMultiple([
      "INSERT INTO issues (id, team_id, title) VALUES ('a', 'team-a', 'A')",
      "INSERT INTO issues (id, team_id, title) VALUES ('b', 'team-a', 'B')",
      "INSERT INTO issues (id, team_id, title) VALUES ('c', 'team-a', 'C')",
      "INSERT INTO issues (id, team_id, title) VALUES ('d', 'team-a', 'D')",
    ].join(";\n"))
    const now = Date.now()
    for (const key of ["a", "c", "b", "d"]) {
      await client.execute({
        sql: "INSERT INTO vitehub_sync_changes (table_name, key, op, row, created_at) VALUES (?, ?, 'put', NULL, ?)",
        args: ["issues", key, now],
      })
    }
    await client.execute({ sql: "DELETE FROM issues WHERE id = 'd'", args: [] })

    const url = new URL(syncRoute("issues"), origin)
    url.searchParams.set("cursor", String(start.cursor))
    url.searchParams.set("scope", start.scope.id)
    url.searchParams.set("version", start.version)
    const body = await (await handleSyncRequest("issues", definition, new Request(url), services)).json() as SyncPullResponse

    expect(body.rows.map(row => row.id)).toEqual(["a", "c", "b"])
    expect(body.deleted).toEqual(["d"])
  })
})

describe("pull response compression", () => {
  it("negotiates Accept-Encoding according to q-values, rejections, and wildcards", () => {
    expect(negotiateEncoding(null)).toBeUndefined()
    expect(negotiateEncoding("")).toBeUndefined()
    expect(negotiateEncoding("identity")).toBeUndefined()
    expect(negotiateEncoding("gzip, deflate, br")).toBe("br")
    expect(negotiateEncoding("gzip")).toBe("gzip")
    expect(negotiateEncoding("gzip;q=1.0, br;q=0.5")).toBe("gzip")
    expect(negotiateEncoding("br;q=0, gzip;q=0.8")).toBe("gzip")
    expect(negotiateEncoding("br;q=0, gzip;q=0")).toBeUndefined()
    expect(negotiateEncoding("br;q=0, *;q=0.5")).toBe("gzip")
    expect(negotiateEncoding("*")).toBe("br")
  })

  it("leaves small responses <= 1 KiB uncompressed even with Accept-Encoding", async () => {
    const app = await createHarness({
      name: "issues",
      definition: defineSync({ table: issues, where: () => ({ teamId: "team-a" }) }),
      ddl: [issuesDdl],
    })
    const response = await app.call(new Request(new URL(syncRoute("issues"), origin), {
      headers: { "accept-encoding": "br, gzip" },
    }))
    expect(response.status).toBe(200)
    expect(response.headers.get("content-encoding")).toBeNull()
    expect(response.headers.get("vary")).toBeNull()
    const body = await response.json() as SyncPullResponse
    expect(body.rows).toEqual([])
  })

  it("compresses 500-row pull snapshots with br and gzip and cuts wire bytes by > 75%", async () => {
    const app = await createHarness({
      name: "issues",
      definition: defineSync({ table: issues, where: () => ({ teamId: "team-a" }) }),
      ddl: [issuesDdl],
    })
    await app.db.insert(issues).values(realisticRows(500))

    const url = new URL(`${syncRoute("issues")}?paged=1`, origin)
    const rawResponse = await app.call(new Request(url))
    const rawBytes = Buffer.from(await rawResponse.arrayBuffer())
    const expected = JSON.parse(rawBytes.toString("utf8")) as SyncPullResponse
    expect(rawResponse.headers.get("content-encoding")).toBeNull()
    expect(rawResponse.headers.get("vary")).toBe("Accept-Encoding")
    expect(expected.rows).toHaveLength(500)

    const brResponse = await app.call(new Request(url, { headers: { "accept-encoding": "gzip, deflate, br" } }))
    expect(brResponse.headers.get("content-encoding")).toBe("br")
    expect(brResponse.headers.get("vary")).toBe("Accept-Encoding")
    const brBytes = Buffer.from(await brResponse.arrayBuffer())
    expect(JSON.parse(brotliDecompressSync(brBytes).toString("utf8"))).toEqual(expected)
    expect(brBytes.byteLength).toBeLessThan(rawBytes.byteLength * 0.25)

    const gzResponse = await app.call(new Request(url, { headers: { "accept-encoding": "gzip" } }))
    expect(gzResponse.headers.get("content-encoding")).toBe("gzip")
    expect(gzResponse.headers.get("vary")).toBe("Accept-Encoding")
    const gzBytes = Buffer.from(await gzResponse.arrayBuffer())
    expect(JSON.parse(gunzipSync(gzBytes).toString("utf8"))).toEqual(expected)
    expect(gzBytes.byteLength).toBeLessThan(rawBytes.byteLength * 0.25)

    const identityResponse = await app.call(new Request(url, { headers: { "accept-encoding": "identity" } }))
    expect(identityResponse.headers.get("content-encoding")).toBeNull()
    expect(identityResponse.headers.get("vary")).toBe("Accept-Encoding")
    expect(Buffer.from(await identityResponse.arrayBuffer()).byteLength).toBe(rawBytes.byteLength)
  })

  it("compresses large push responses when the client accepts br or gzip", async () => {
    const app = await createHarness({
      name: "issues",
      definition: defineSync({ table: issues, where: () => ({ teamId: "team-a" }), write: true }),
      ddl: [issuesDdl],
    })
    await app.db.insert(issues).values(realisticRows(50))
    const start = await app.start(null)
    const response = await app.call(new Request(new URL(syncRoute("issues"), origin), {
      method: "POST",
      headers: { "content-type": "application/json", origin, "accept-encoding": "gzip" },
      body: JSON.stringify({
        account: start.account,
        mutations: [{ id: "m1", op: "insert", value: { id: "new-1", teamId: "team-a", title: "New" } }],
      }),
    }))
    expect(response.status).toBe(200)
    expect(response.headers.get("content-encoding")).toBe("gzip")
    expect(response.headers.get("vary")).toBe("Accept-Encoding")
    const decoded = JSON.parse(gunzipSync(Buffer.from(await response.arrayBuffer())).toString("utf8")) as SyncPushResponse
    expect(decoded.results).toEqual([{ id: "m1", status: "applied" }])
    expect(decoded.pull.rows).toHaveLength(51)
  })

  it("round-trips compressed snapshots transparently over HTTP with fetch and createSyncStore", async () => {
    const http = await serveNotes()
    try {
      const writer = http.open()
      await writer.store.refresh()
      await Promise.all(Array.from({ length: 30 }, (_, index) => writer.store.insert({ body: `Note body #${index}: ${"sync ".repeat(20)}` })))
      writer.store.destroy()

      const reader = http.open()
      await reader.store.refresh()
      expect(reader.store.getState().rows).toHaveLength(30)
      reader.store.destroy()
    }
    finally {
      await http.close()
    }
  })
})

describe("SSE incremental delta trimming", () => {
  it("omits unchanged static fields on incremental frames when delta is true and keeps full payloads for legacy clients", async () => {
    const teams = Array.from({ length: 20 }, (_, index) => `team-${String(index).padStart(2, "0")}`)
    const definition = defineSync({
      table: issues,
      where: ({ user }) => user ? { teamId: teamsOf(user) } : false,
      write: true,
    })
    const app = await createHarness({
      name: "issues",
      definition,
      ddl: [issuesDdl],
      live: { interval: 60_000, seconds: 10, calls: 100 },
    })
    const caller = { user: "alice", teams }
    const start = await app.start(caller)

    const openStream = async (delta?: boolean) => {
      const controller = new AbortController()
      const response = await app.liveCall(new Request(new URL(syncLiveRoute, origin), {
        method: "POST",
        signal: controller.signal,
        headers: { "content-type": "application/json", origin, "x-user": "alice", "x-teams": teams.join(",") },
        body: JSON.stringify({
          pulls: [{ name: "issues", cursor: start.cursor, scope: start.scope, version: start.version }],
          ...(delta === undefined ? {} : { delta }),
        }),
      }))
      return { response, abort: () => controller.abort() }
    }

    const legacy = await openStream()
    const compact = await openStream(true)
    const legacyEvents = readEvents(legacy.response)
    const compactEvents = readEvents(compact.response)
    expect(await legacyEvents.next(1000)).toMatchObject({ event: "open" })
    expect(await compactEvents.next(1000)).toMatchObject({ event: "open" })

    let legacyBytes = 0
    let compactBytes = 0
    for (let index = 0; index < 10; index++) {
      await app.db.insert(issues).values({ id: `live-${index}`, teamId: "team-00", title: `Msg ${index}` })
      wakeLiveStreams(app.services.db, "issues")
      const fullEvent = await legacyEvents.next(2000)
      const deltaEvent = await compactEvents.next(2000)
      if (typeof fullEvent !== "object" || typeof deltaEvent !== "object") {
        throw new Error(`Expected pull events, got legacy=${String(fullEvent)} compact=${String(deltaEvent)}`)
      }
      legacyBytes += encoder.encode(JSON.stringify(fullEvent.data)).byteLength
      compactBytes += encoder.encode(JSON.stringify(deltaEvent.data)).byteLength

      const fullPull = (fullEvent.data as { pull: SyncPullResponse }).pull
      const nextPull = (deltaEvent.data as { pull: SyncPullResponse | SyncPullDelta }).pull
      expect(fullPull).toHaveProperty("scope")
      expect(fullPull).toHaveProperty("account")
      expect(fullPull).toHaveProperty("version")
      expect(fullPull).toHaveProperty("defaults")
      if (index === 0) {
        expect(nextPull).toEqual(fullPull)
      }
      else {
        expect(nextPull).not.toHaveProperty("key")
        expect(nextPull).not.toHaveProperty("scope")
        expect(nextPull).not.toHaveProperty("account")
        expect(nextPull).not.toHaveProperty("version")
        expect(nextPull).not.toHaveProperty("defaults")
        expect(nextPull).toEqual({
          cursor: fullPull.cursor,
          reset: false,
          rows: fullPull.rows,
          deleted: fullPull.deleted,
          more: fullPull.more,
        })
      }
    }

    expect(compactBytes).toBeLessThan(legacyBytes * 0.5)
    legacy.abort()
    compact.abort()
  })

  it("rehydrates delta frames in createSyncLive and keeps identical client store state", async () => {
    const teams = Array.from({ length: 12 }, (_, index) => `team-${String(index).padStart(2, "0")}`)
    const definition = defineSync({
      table: issues,
      where: ({ user }) => user ? { teamId: teamsOf(user) } : false,
      write: true,
    })
    const app = await createHarness({
      name: "issues",
      definition,
      ddl: [issuesDdl],
      live: { interval: 60_000, seconds: 10, calls: 100 },
    })
    const services: SyncLiveServices = app.services
    const authHeaders = { origin, "x-user": "alice", "x-teams": teams.join(",") }
    const observedLiveBodies: string[] = []

    const fetchRoute: typeof fetch = async (input, init) => {
      const url = new URL(String(input), origin)
      const requestHeaders = new Headers(init?.headers)
      for (const [key, value] of Object.entries(authHeaders)) {
        if (!requestHeaders.has(key)) requestHeaders.set(key, value)
      }
      const request = new Request(url, { ...init, headers: requestHeaders })
      if (url.pathname === syncLiveRoute) {
        if (typeof init?.body === "string") observedLiveBodies.push(init.body)
        return await handleSyncLiveRequest(request, services)
      }
      return await handleSyncRequest("issues", definition, request, services)
    }

    const browser = createFakeBrowser()
    const live = createSyncLive({ url: syncLiveRoute, fetch: fetchRoute, environment: browser })
    const store = createSyncStore<typeof issues.$inferSelect>("issues", {
      url: syncRoute("issues"),
      fetch: fetchRoute,
      storage: createMemoryStorage(),
      environment: browser,
      live,
      interval: false,
    })

    await store.refresh()
    await until(() => store.getState().live)
    expect(observedLiveBodies).toHaveLength(1)
    expect(JSON.parse(observedLiveBodies[0]!)).toMatchObject({ delta: true })

    for (let index = 0; index < 5; index++) {
      await app.db.insert(issues).values({ id: `s-${index}`, teamId: "team-00", title: `Title ${index}` })
      wakeLiveStreams(services.db, "issues")
      await until(() => store.get(`s-${index}`)?.title === `Title ${index}`)
    }
    await app.db.update(issues).set({ title: "Updated 2", done: true }).where(eq(issues.id, "s-2"))
    wakeLiveStreams(services.db, "issues")
    await until(() => store.get("s-2")?.title === "Updated 2" && store.get("s-2")?.done === true)

    await app.db.delete(issues).where(eq(issues.id, "s-1"))
    wakeLiveStreams(services.db, "issues")
    await until(() => store.get("s-1") === undefined)

    expect(store.getState().rows.map(row => [row.id, row.title, row.done]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ["s-0", "Title 0", false],
      ["s-2", "Updated 2", true],
      ["s-3", "Title 3", false],
      ["s-4", "Title 4", false],
    ])
    store.destroy()
  })

  it("sends full static fields on a mid-stream reset even when delta is true", async () => {
    const definition = defineSync({ table: issues, where: () => ({ teamId: "team-a" }), write: true })
    const app = await createHarness({
      name: "issues",
      definition,
      ddl: [issuesDdl],
      live: { interval: 60_000, seconds: 10, calls: 100 },
    })
    const start = await app.start(null)
    const controller = new AbortController()
    const response = await app.liveCall(new Request(new URL(syncLiveRoute, origin), {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        pulls: [{ name: "issues", cursor: start.cursor, scope: start.scope, version: start.version }],
        delta: true,
      }),
    }))
    const events = readEvents(response)
    expect(await events.next(1000)).toMatchObject({ event: "open" })

    await app.db.insert(issues).values({ id: "r1", teamId: "team-a", title: "One" })
    wakeLiveStreams(app.services.db, "issues")
    const first = await events.next(2000)
    if (typeof first !== "object") throw new Error(`Expected first pull, got ${String(first)}`)
    expect((first.data as { pull: SyncPullResponse }).pull).toMatchObject({ reset: false, key: "id", version: start.version })

    await app.db.insert(issues).values({ id: "r2", teamId: "team-a", title: "Two" })
    wakeLiveStreams(app.services.db, "issues")
    const second = await events.next(2000)
    if (typeof second !== "object") throw new Error(`Expected delta pull, got ${String(second)}`)
    expect((second.data as { pull: SyncPullDelta }).pull).not.toHaveProperty("scope")

    await app.db.insert(syncState).values({ tableName: "issues", floor: 9999 }).onConflictDoUpdate({ target: syncState.tableName, set: { floor: 9999 } })
    await app.db.insert(issues).values({ id: "r3", teamId: "team-a", title: "Three" })
    wakeLiveStreams(app.services.db, "issues")
    const resetEvent = await events.next(2000)
    if (typeof resetEvent !== "object") throw new Error(`Expected reset pull, got ${String(resetEvent)}`)
    const resetPull = (resetEvent.data as { pull: SyncPullResponse }).pull
    expect(resetPull).toMatchObject({ reset: true, key: "id", version: start.version, account: start.account })
    expect(resetPull.rows.map(row => row.id).sort()).toEqual(["r1", "r2", "r3"])

    controller.abort()
  })
})

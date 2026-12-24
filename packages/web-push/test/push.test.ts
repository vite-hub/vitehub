import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { drizzle as drizzlePostgres } from "drizzle-orm/pglite"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createSealing } from "@vite-hub/env/server"

import { webPushPostgresTables, webPushTables } from "../src/database.ts"
import { createWebPush } from "../src/index.ts"
import { generateVapidKeys, maxPayloadBytes } from "../src/web-push.ts"
import { subscription } from "./browser.ts"

import type { WebPushDatabase } from "../src/index.ts"

const { seal, unseal } = createSealing(async purpose => `${purpose}-secret`.padEnd(64, "0").replaceAll(/[^\da-f]/g, "0"))

interface TestDatabase {
  db: WebPushDatabase
  sql: (statement: string) => Promise<Record<string, unknown>[]>
}

const databases: Record<string, () => Promise<TestDatabase>> = {
  async libsql() {
    const client = createClient({ url: ":memory:" })
    return { db: drizzle({ client }), sql: async statement => (await client.execute(statement)).rows.map(row => ({ ...row })) }
  },
  async postgres() {
    const client = new PGlite()
    return { db: drizzlePostgres({ client }), sql: async statement => (await client.query<Record<string, unknown>>(statement)).rows }
  },
}

let statuses: Record<string, number[]> = {}
const requests: { url: string, init: RequestInit }[] = []

beforeEach(() => {
  statuses = {}
  requests.length = 0
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push({ url, init })
    return new Response(null, { status: statuses[url.split("/").at(-1)!]?.shift() ?? 201 })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe.each(Object.keys(databases))("Web Push on %s", { timeout: 20_000 }, (name) => {
  async function start(options: { tables?: boolean, sessions?: string[] } = {}) {
    const database = await databases[name]!()
    if (options.tables !== false) for (const statement of name === "postgres" ? webPushPostgresTables : webPushTables) await database.sql(statement)
    const webPush = createWebPush({
      database: () => database.db,
      seal,
      unseal,
      subject: () => "https://example.com",
      ...options.sessions ? { sessions: async () => options.sessions! } : {},
    })
    const endpoints = async () => (await database.sql("select endpoint from vitehub_web_push_subscriptions order by endpoint")).map(row => String(row.endpoint).split("/").at(-1))
    return { ...database, webPush, endpoints }
  }

  it("sends to every device of the user and to nobody else", async () => {
    const { webPush } = await start()
    await webPush.save(subscription("phone"), { user: "ada" })
    await webPush.save(subscription("laptop"), { user: "ada" })
    await webPush.save(subscription("other"), { user: "bob" })
    expect(await webPush.send({ to: { user: "ada" }, title: "Hi", ttl: "10m" })).toEqual([undefined, { sent: 2, gone: 0, failed: 0 }])
    expect(requests.map(({ url }) => url.split("/").at(-1)).sort()).toEqual(["laptop", "phone"])
    expect(requests[0]!.init.headers).toMatchObject({ ttl: "600" })
    expect(await webPush.send({ to: { user: "nobody" }, title: "Hi" })).toEqual([undefined, { sent: 0, gone: 0, failed: 0 }])
  })

  it("keeps native apps with the same id apart by user", async () => {
    const { webPush, endpoints } = await start()
    await webPush.save(subscription("ada-pixel"), { user: "ada", device: "pixel-9" })
    await webPush.save(subscription("ada-tablet"), { user: "ada", device: "tablet" })
    await webPush.save(subscription("bob-pixel"), { user: "bob", device: "pixel-9" })
    expect(await webPush.send({ to: { user: "ada", device: "pixel-9" }, data: { type: "sync" } })).toEqual([undefined, { sent: 1, gone: 0, failed: 0 }])
    expect(requests.map(({ url }) => url.split("/").at(-1))).toEqual(["ada-pixel"])
    await webPush.remove({ user: "ada", device: "pixel-9" })
    expect(await endpoints()).toEqual(["ada-tablet", "bob-pixel"])
  })

  it("gives the subscription of a browser to the user who saved it last", async () => {
    const { webPush } = await start()
    await webPush.save(subscription("shared"), { user: "ada", session: "s1" })
    await webPush.save(subscription("shared"), { user: "bob" })
    expect(await webPush.has(subscription("shared").endpoint, "ada", "s1")).toEqual([undefined, false])
    expect(await webPush.has(subscription("shared").endpoint, "bob", "s1")).toEqual([undefined, true])
    await webPush.removeEndpoint(subscription("shared").endpoint, "ada")
    expect(await webPush.has(subscription("shared").endpoint, "bob", "s1")).toEqual([undefined, true])
  })

  it("stops when the session of the browser ends, and keeps a native app without one", async () => {
    const { webPush, endpoints } = await start({ sessions: ["open"] })
    await webPush.save(subscription("a-open"), { user: "ada", session: "open" })
    await webPush.save(subscription("b-ended"), { user: "ada", session: "ended" })
    await webPush.save(subscription("c-app"), { user: "ada" })
    expect(await webPush.send({ to: { user: "ada" }, title: "Hi" })).toEqual([undefined, { sent: 2, gone: 0, failed: 0 }])
    expect(await endpoints()).toEqual(["a-open", "c-app"])
  })

  it("tries a new subscription twice before it removes it, and an old one once", async () => {
    const { webPush, endpoints, sql } = await start()
    await webPush.save(subscription("early"), { user: "ada" })
    await webPush.save(subscription("gone"), { user: "ada" })
    await webPush.save(subscription("old"), { user: "ada" })
    await sql("update vitehub_web_push_subscriptions set created_at = 0 where endpoint like '%old'")
    statuses = { early: [410, 201], gone: [404, 410], old: [410, 201] }
    expect(await webPush.send({ to: { user: "ada" }, title: "Hi" })).toEqual([undefined, { sent: 1, gone: 2, failed: 0 }])
    expect(await endpoints()).toEqual(["early"])
  })

  it("keeps a device that failed and never logs its endpoint", async () => {
    const { webPush, endpoints } = await start()
    await webPush.save(subscription("private-token"), { user: "ada" })
    statuses = { "private-token": [500] }
    expect(await webPush.send({ to: { user: "ada" }, title: "Hi" })).toEqual([undefined, { sent: 0, gone: 0, failed: 1 }])
    expect(await endpoints()).toEqual(["private-token"])
    const logged = vi.mocked(console.error).mock.calls.flat().map(String).join(" ")
    expect(logged).toContain("fcm.googleapis.com answered 500")
    expect(logged).not.toContain("private-token")
  })

  it("makes one key pair for concurrent first calls and stores the private key sealed", async () => {
    const { webPush, sql } = await start()
    const keys = await Promise.all([webPush.publicKey(), webPush.publicKey(), webPush.publicKey()])
    expect(new Set(keys.map(([, key]) => key)).size).toBe(1)
    const [row] = await sql("select private_key from vitehub_web_push_keys")
    expect(String(row!.private_key).length).toBeGreaterThan(60)
  })

  it("keeps a key pair that a migration copied in plain text, and seals it on the first send", async () => {
    const { webPush, sql } = await start()
    const { privateKey, publicKey } = await generateVapidKeys()
    await sql(`insert into vitehub_web_push_keys (id, public_key, private_key) values ('vapid', '${publicKey}', '${privateKey}')`)
    await webPush.save(subscription("phone"), { user: "ada" })
    for (let round = 0; round < 2; round++) expect(await webPush.send({ to: { user: "ada" }, title: "Hi" })).toEqual([undefined, { sent: 1, gone: 0, failed: 0 }])
    expect(await webPush.publicKey()).toEqual([undefined, publicKey])
    const [row] = await sql("select private_key from vitehub_web_push_keys")
    expect(row!.private_key).not.toBe(privateKey)
  })

  it("returns an error when another secret sealed the key", async () => {
    const { webPush, sql } = await start()
    await webPush.save(subscription("phone"), { user: "ada" })
    await webPush.publicKey()
    await sql(`update vitehub_web_push_keys set private_key = '${await createSealing(async () => "f".repeat(64)).seal("web-push:vapid", "x")}'`)
    expect((await webPush.send({ to: { user: "ada" }, title: "Hi" }))[0]?.code).toBe("WEB_PUSH_KEYS_UNREADABLE")
  })

  it("names missing tables", async () => {
    const { webPush } = await start({ tables: false })
    expect((await webPush.publicKey())[0]?.code).toBe("WEB_PUSH_TABLES_MISSING")
  })

  it("refuses a subscription of an unknown service and a message that no service takes", async () => {
    const { webPush } = await start()
    await webPush.save(subscription("phone"), { user: "ada" })
    const to = { user: "ada" }
    const most = maxPayloadBytes - "{\"title\":\"\"}".length
    expect((await webPush.save({ ...subscription("a"), endpoint: "https://push.example.com/a" }, { user: "ada" }))[0]?.code).toBe("WEB_PUSH_SUBSCRIPTION_INVALID")
    expect(await webPush.send({ to, title: "x".repeat(most) })).toEqual([undefined, { sent: 1, gone: 0, failed: 0 }])
    expect(requests[0]!.init.body).toHaveLength(4096)
    expect((await webPush.send({ to, title: "x".repeat(most + 1) }))[0]?.code).toBe("WEB_PUSH_MESSAGE_INVALID")
    expect((await webPush.send({ to, title: "" }))[0]?.code).toBe("WEB_PUSH_MESSAGE_INVALID")
    // @ts-expect-error -- the test passes a ttl that the types refuse.
    expect((await webPush.send({ to, title: "Hi", ttl: "soon" }))[0]?.code).toBe("WEB_PUSH_MESSAGE_INVALID")
  })
})

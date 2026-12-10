import { sql } from "drizzle-orm"
import { beforeEach, expect, test } from "vitest"
import { useDatabase } from "vite-hub/database"
import { setupViteHubTest } from "vite-hub/test"

const hub = setupViteHubTest()

beforeEach(async () => {
  await hub.reset()
})

test("runs Postgres SQL on an in-memory PGlite, not on the configured server", async () => {
  const { db, schema } = useDatabase("default")
  await db.insert(schema.events).values({ payload: { kind: "signup", tags: ["new"] } })

  const signups = await db
    .select({ kind: sql<string>`${schema.events.payload}->>'kind'`, tags: sql<number>`jsonb_array_length(${schema.events.payload}->'tags')` })
    .from(schema.events)
    .where(sql`${schema.events.payload} @> '{"kind":"signup"}'::jsonb`)
  expect(signups).toEqual([{ kind: "signup", tags: 1 }])

  const rows = await db.transaction(tx => tx.$query("insert into events (payload) values ($1::jsonb) returning payload->'tags' as tags", [JSON.stringify({ kind: "login", tags: ["a", "b"] })]))
  expect(rows).toEqual([{ tags: ["a", "b"] }])
})

test("each test starts with an empty Postgres database", async () => {
  const { db, schema } = useDatabase("default")
  expect(await db.select().from(schema.events)).toEqual([])
})

test("reads Postgres int8 as a string, as the production drivers do", async () => {
  const { db, schema } = useDatabase("default")
  await db.insert(schema.events).values([{ payload: { kind: "signup", tags: [] } }, { payload: { kind: "login", tags: [] } }])
  expect(await db.$query("select count(*) from events")).toEqual([{ count: "2" }])
})

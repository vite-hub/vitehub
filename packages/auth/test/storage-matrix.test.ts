import { randomUUID } from "node:crypto"
import { DatabaseSync } from "node:sqlite"
import { afterAll, describe, expect, it } from "vitest"
import { drizzleAdapter } from "@better-auth/drizzle-adapter/relations-v2"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres"
import { drizzle as drizzleSqlite } from "drizzle-orm/node-sqlite"
import { getTableConfig } from "drizzle-orm/sqlite-core"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { createDatabaseAuthEventStore } from "../src/index.ts"
import { aggregateAuthEvents, handleAuthRequest, listAuthEvents } from "../src/internal/server.ts"
import { authPostgresSchema, authSqliteSchema } from "../src/schema.ts"
import { defineFixedAuth } from "./fixed-auth.ts"

import type { AuthResolvedDefinitionOptions } from "../src/types.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const origin = "http://localhost:3000"
const secret = "auth-storage-matrix-secret-1234567890123456"
const cleanup: Array<() => Promise<void>> = []
afterAll(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function sqliteStorage(): Promise<Pick<AuthResolvedDefinitionOptions, "database" | "events">> {
  const client = new DatabaseSync(":memory:")
  for (const table of Object.values(authSqliteSchema)) {
    const config = getTableConfig(table)
    const columns = config.columns.map(column => `"${column.name}" ${column.getSQLType()}${column.primary ? " PRIMARY KEY" : ""}${column.notNull ? " NOT NULL" : ""}`)
    client.exec(`CREATE TABLE "${config.name}" (${columns.join(", ")})`)
  }
  const db = drizzleSqlite({ client })
  return { database: drizzleAdapter(db, { provider: "sqlite", schema: authSqliteSchema }), events: { store: createDatabaseAuthEventStore({ db }) } }
}

async function postgresStorage(): Promise<Pick<AuthResolvedDefinitionOptions, "database" | "events">> {
  const schema = `auth_storage_${randomUUID().replaceAll("-", "")}`
  const admin = postgres(url!, { max: 1, onnotice: () => {} })
  cleanup.push(() => admin.end())
  await admin`CREATE SCHEMA ${admin(schema)}`
  cleanup.push(async () => { await admin`DROP SCHEMA ${admin(schema)} CASCADE` })
  const client = postgres(url!, { max: 4, connection: { search_path: schema } })
  cleanup.push(() => client.end())
  for (const statement of await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...authPostgresSchema }))) await client.unsafe(statement)
  const db = drizzlePostgres({ client })
  return { database: drizzleAdapter(db, { provider: "pg", schema: authPostgresSchema }), events: { store: createDatabaseAuthEventStore({ db }) } }
}

const storages = [["SQLite", sqliteStorage], ...(url ? [["Postgres", postgresStorage] as const] : [])] as const

describe.each(storages)("Auth storage on %s", (_name, storage) => {
  it("signs up, signs in, reads the session, signs out, and records the events", async () => {
    const definition = defineFixedAuth({ ...await storage(), emailAndPassword: { enabled: true }, secret, baseURL: origin })
    const request = (path: string, body?: object, cookie?: string) => handleAuthRequest(definition, new Request(`${origin}/api/auth/${path}`, {
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
      headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) },
    }))
    const cookieOf = (response: Response) => response.headers.getSetCookie().map(value => value.split(";")[0]).filter(value => !value?.endsWith("=")).join("; ")

    const signUp = await request("sign-up/email", { name: "Ada", email: "ada@example.com", password: "passwordpassword" })
    expect(signUp.status).toBe(200)
    const { user } = await signUp.json() as { user: { id: string } }
    expect((await request("sign-in/email", { email: "ada@example.com", password: "wrong-password" })).status).toBe(401)
    const signIn = await request("sign-in/email", { email: "ada@example.com", password: "passwordpassword" })
    expect(signIn.status).toBe(200)
    const cookie = cookieOf(signIn)

    const session = await (await request("get-session", undefined, cookie)).json() as { user: { id: string, email: string } }
    expect(session.user).toMatchObject({ id: user.id, email: "ada@example.com" })
    expect((await request("sign-out", {}, cookie)).status).toBe(200)
    expect(await (await request("get-session", undefined, cookie)).json()).toBeNull()

    const [listError, page] = await listAuthEvents({ limit: 50 }, definition)
    expect(listError).toBeUndefined()
    expect(page?.events.map(event => event.type).sort()).toEqual(["sign_in.failed", "user.signed_in", "user.signed_in", "user.signed_out", "user.signed_up"])
    expect(page?.events.find(event => event.type === "user.signed_up")).toMatchObject({ userId: user.id, actor: `user:${user.id}` })
    const [nextError, next] = await listAuthEvents({ limit: 2 }, definition)
    expect(nextError).toBeUndefined()
    expect((await listAuthEvents({ limit: 50, cursor: next?.nextCursor }, definition))[1]?.events).toHaveLength(3)
    const window = { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 1000).toISOString() }
    const [aggregateError, aggregates] = await aggregateAuthEvents(window, definition)
    expect(aggregateError).toBeUndefined()
    expect(aggregates?.totals).toEqual({ signUps: 1, signIns: 2, activeUsers: 1, methods: { "email-password": 2 } })
    expect(aggregates?.days.reduce((total, day) => total + day.signIns, 0)).toBe(2)
  })
})

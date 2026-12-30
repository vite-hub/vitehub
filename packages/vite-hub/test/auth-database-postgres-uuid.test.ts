import { PGlite } from "@electric-sql/pglite"
import { admin, twoFactor } from "better-auth/plugins"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/payload/postgres"
import { sql } from "drizzle-orm"
import { boolean, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core"
import { drizzle } from "drizzle-orm/pglite"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { defineAuth } from "../src/auth.ts"
import { authDatabase } from "../src/auth/database.ts"
import { authPostgresSchema, createAuthPostgresSchema } from "../src/auth/schema.ts"
import { createAuthForRequest } from "../src/_internal/auth/internal/server.ts"
import { mcpOAuth } from "../src/auth/mcp.ts"

const app = "https://app.example.com"
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const state = vi.hoisted(() => ({ databases: {} as Record<string, { db: unknown, schema: Record<string, unknown> }> }))
vi.mock("@vite-hub/database/runtime/registry", () => ({ databases: state.databases }))

const options = { generateId: "uuid", plugins: ["admin", "twoFactor"] } as const
const schema = createAuthPostgresSchema(options)
const client = new PGlite()
let migration: string[]

beforeAll(async () => {
  migration = await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...schema }))
  for (const statement of migration) await client.exec(statement)
  state.databases.default = { db: drizzle({ client }), schema: { ...schema } }
})

afterAll(() => client.close())

it("keeps literal array defaults when a PostgreSQL insert omits the columns", async () => {
  const roles = ["NULL", " reader ", " ", "", "quote'\"", "back\\slash", "comma,braces{}", "line\nbreak"]
  const scores = [1, 2]
  const schema = createAuthPostgresSchema({ additionalFields: { user: {
    roles: { type: "string[]", required: true, defaultValue: roles },
    tags: { type: "string[]", required: true, defaultValue: [] },
    scores: { type: "number[]", required: true, defaultValue: scores },
  } } })
  await using database = new PGlite()
  const statements = await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ user: schema.user }))
  for (const statement of statements) await database.exec(statement)
  const { rows } = await database.query(`
    INSERT INTO "user" (id, name, email) VALUES ('user-1', 'Reader', 'reader@example.com')
    RETURNING roles, tags, scores
  `)
  expect(rows).toEqual([{ roles, tags: [], scores }])
})

describe("authDatabase() with `generateId: \"uuid\"` on Postgres", () => {
  it("writes uuid IDs and uuid foreign keys in the migration", async () => {
    const { rows } = await client.query<{ table_name: string, column_name: string, data_type: string, column_default: string | null }>(
      "select table_name, column_name, data_type, column_default from information_schema.columns where table_schema = 'public' and (column_name = 'id' or data_type = 'uuid') order by table_name, column_name",
    )
    const ids = rows.filter(row => row.column_name === "id")
    expect(ids.length).toBe(Object.keys(schema).length)
    for (const row of ids) expect(row, row.table_name).toMatchObject({ data_type: "uuid", column_default: "gen_random_uuid()" })
    expect(rows.filter(row => row.column_name !== "id").map(row => `${row.table_name}.${row.column_name}`)).toEqual([
      "account.user_id",
      "invitation.inviter_id",
      "invitation.organization_id",
      "member.organization_id",
      "member.user_id",
      "oauth_access_token.refresh_id",
      "oauth_access_token.session_id",
      "oauth_access_token.user_id",
      "oauth_client.user_id",
      "oauth_consent.user_id",
      "oauth_refresh_token.session_id",
      "oauth_refresh_token.user_id",
      "passkey.user_id",
      "session.user_id",
      "two_factor.user_id",
    ])
  })

  it("signs up and signs in with IDs that the database makes", async () => {
    const definition = defineAuth({
      advanced: { database: { generateId: "uuid" } },
      database: authDatabase(),
      emailAndPassword: { enabled: true },
      plugins: [admin(), twoFactor(), ...mcpOAuth({ resource: `${app}/mcp`, loginPage: "/oauth" })],
    })
    const auth = createAuthForRequest(definition, new Request(app))
    const post = (path: string, body: unknown, cookie = "") => auth.handler(new Request(`${app}/api/auth${path}`, {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json", cookie, origin: app },
      method: "POST",
    }))
    const signUp = await post("/sign-up/email", { email: "ada@example.com", name: "Ada", password: "correct-horse-battery" })
    expect(signUp.status, await signUp.clone().text()).toBe(200)
    const { user } = await signUp.json() as { user: { id: string } }
    expect(user.id).toMatch(uuidPattern)

    const signIn = await post("/sign-in/email", { email: "ada@example.com", password: "correct-horse-battery" })
    expect(signIn.status, await signIn.clone().text()).toBe(200)
    const cookie = signIn.headers.getSetCookie().map(value => value.split(";")[0]).join("; ")
    const session = await auth.handler(new Request(`${app}/api/auth/get-session`, { headers: { cookie } }))
    expect(await session.json()).toMatchObject({ user: { id: user.id, role: "user" }, session: { userId: user.id } })

    const stored = await client.query<{ id: string, user_id: string, type: string }>("select id::text, user_id::text, pg_typeof(user_id)::text as type from session")
    expect(stored.rows.length).toBe(2)
    for (const row of stored.rows) expect(row).toEqual({ id: expect.stringMatching(uuidPattern), user_id: user.id, type: "uuid" })
    expect((await client.query("select user_id::text from account")).rows).toEqual([{ user_id: user.id }])

    const enable = await post("/two-factor/enable", { password: "correct-horse-battery" }, cookie)
    expect(enable.status, await enable.clone().text()).toBe(200)
    expect((await client.query("select user_id::text from two_factor")).rows).toEqual([{ user_id: user.id }])
    const registration = await post("/oauth2/register", { client_name: "Claude Code", redirect_uris: ["http://localhost:53682/callback"], token_endpoint_auth_method: "none" })
    expect(registration.status, await registration.clone().text()).toBe(201)
    expect((await client.query<{ id: string }>("select id::text from oauth_client")).rows[0]?.id).toMatch(uuidPattern)
  })

  it("generates no migration for a database that the app made with uuid IDs and `gen_random_uuid()` defaults", async () => {
    const user = pgTable("user", {
      id: uuid("id").primaryKey().defaultRandom(),
      name: text("name").notNull(),
      email: text("email").notNull().unique(),
      emailVerified: boolean("email_verified").notNull().default(false),
      image: text("image"),
      createdAt: timestamp("created_at").notNull().defaultNow(),
      updatedAt: timestamp("updated_at").notNull().defaultNow(),
    }, table => [index("user_createdAt_idx").on(table.createdAt)])
    const session = pgTable("session", {
      id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
      userId: uuid("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
    })
    const generated = createAuthPostgresSchema({ generateId: "uuid" })
    const existing = await generateDrizzleJson({ user, session })
    const moved = await generateMigration(existing, await generateDrizzleJson({ user: generated.user, session: generated.session }))
    expect(moved.filter(statement => /ALTER COLUMN "(id|user_id)"|FOREIGN KEY/.test(statement))).toEqual([])
    expect(await generateMigration(await generateDrizzleJson({ user }), await generateDrizzleJson({ user: generated.user }))).toEqual([])
  })

  it("refuses ID columns that do not match the ID strategy", () => {
    expect(() => authDatabase()({ plugins: [admin(), twoFactor()] })).toThrow(expect.objectContaining({ code: "AUTH_C0053", message: expect.stringMatching(/`user` table of the "default" Database of `authDatabase\(\)` has a `uuid` ID/) }))
    state.databases.text = { db: drizzle({ client }), schema: { ...authPostgresSchema } }
    expect(() => authDatabase("text")({ advanced: { database: { generateId: "uuid" } } })).toThrow(expect.objectContaining({ code: "AUTH_C0053", message: expect.stringMatching(/has no `uuid` ID/) }))
    expect(() => authDatabase("text")({})).not.toThrow()
  })
})

import { DatabaseSync } from "node:sqlite"
import { apiKey } from "@better-auth/api-key"
import { organization, twoFactor, username } from "better-auth/plugins"
import { drizzle as sqlite } from "drizzle-orm/node-sqlite"
import { getTableConfig } from "drizzle-orm/pg-core"
import { drizzle as postgres } from "drizzle-orm/pg-proxy"
import { describe, expect, it, vi } from "vitest"

import { authDatabase } from "../src/database.ts"
import { authSqliteSchema, createAuthPostgresSchema, createAuthSqliteSchema } from "../src/schema.ts"

const state = vi.hoisted(() => ({ databases: {} as Record<string, { db: unknown, relations?: unknown, schema: Record<string, unknown> }> }))
vi.mock("@vite-hub/database/runtime/registry", () => ({ databases: state.databases }))

const db = {}

describe("owned Database adapter validation", () => {
  it("rejects schema mappings before looking up the Database", () => {
    expect(() => authDatabase()({ user: { modelName: "users" } })).toThrow(/user.modelName/)
    expect(() => authDatabase()({ session: { fields: { token: "session_token" } } })).toThrow(/session.token cannot map/)
  })

  it("still reports missing tables for compatible options", () => {
    expect(() => authDatabase("missing")({})).toThrow(/found no Better Auth tables/)
  })

  it("opens a Database whose tables have the plugins and additional fields of the options", () => {
    state.databases.extended = { db, schema: { ...createAuthSqliteSchema({ plugins: ["apiKey", "twoFactor"], additionalFields: { user: { login: { type: "string" } } } }) } }
    const options = { plugins: [apiKey(), twoFactor()], user: { additionalFields: { login: { type: "string" as const, required: false } } } }
    expect(authDatabase("extended")(options)).toMatchObject({ id: "drizzle" })
  })

  it.each([
    [{ user: { additionalFields: { tenant: { type: "string" as const } } } }, /`user` table of the "plain" Database has no `tenant` column/],
    [{ session: { additionalFields: { device: { type: "string" as const } } } }, /`session` table of the "plain" Database has no `device` column/],
    [{ plugins: [username()] }, /`user` table of the "plain" Database has no `username` column/],
    [{ plugins: [apiKey()] }, /the "plain" Database has no `apikey` table/],
  ])("names the table or column that the Database lacks: %#", (options, message) => {
    state.databases.plain = { db, schema: { ...authSqliteSchema } }
    expect(() => authDatabase("plain")(options)).toThrow(expect.objectContaining({ code: "AUTH_C0056", message: expect.stringMatching(message) }))
  })

  it("names the relation that advanced.database.joins needs", () => {
    state.databases.noRelations = { db, relations: {}, schema: { ...authSqliteSchema } }
    expect(() => authDatabase("noRelations")({ advanced: { database: { joins: true } } })).toThrow(expect.objectContaining({
      code: "AUTH_C0056",
      message: expect.stringMatching(/the `user` table of the "noRelations" Database has no `sessions` relation, which `advanced.database.joins` reads/),
    }))
  })
})

describe("dynamic role name conflicts", () => {
  const options = { plugins: [organization({ dynamicAccessControl: { enabled: true } })] }
  const schema = { plugins: ["organization.dynamicAccessControl"] } as const
  const model = "organizationRole"
  const data = { organizationId: "acme", role: "editor", permission: "{}", createdAt: new Date() }
  const taken = { statusCode: 400, body: { code: "ROLE_NAME_IS_ALREADY_TAKEN", message: "That role name is already taken" } }

  it("reports the same conflict for a duplicate insert or rename on SQLite", async () => {
    using client = new DatabaseSync(":memory:")
    client.exec(`CREATE TABLE organization_role (
      id TEXT PRIMARY KEY, organization_id TEXT, role TEXT, permission TEXT, created_at INTEGER, updated_at INTEGER,
      UNIQUE (organization_id, role)
    )`)
    state.databases.roles = { db: sqlite({ client }), schema: createAuthSqliteSchema(schema) }
    const adapter = authDatabase("roles")(options)
    await adapter.create({ model, data })
    await adapter.create({ model, data: { ...data, role: "writer" } })
    await expect(adapter.create({ model, data })).rejects.toMatchObject(taken)
    await expect(adapter.updateMany({ model, where: [{ field: "role", value: "writer" }], update: { role: "editor" } })).rejects.toMatchObject(taken)
  })

  it.each(["constraint_name", "constraint"])("translates only the Postgres role name conflict reported via %s", async (key) => {
    const tables = createAuthPostgresSchema(schema)
    const index = getTableConfig(tables.organizationRole).indexes.find(index => index.config.unique)
    const cause = Object.assign(new Error("duplicate key"), { code: "23505", [key]: index?.config.name })
    state.databases.pgRoles = { db: postgres(async () => { throw cause }), schema: tables }
    const adapter = authDatabase("pgRoles")(options)
    await expect(adapter.create({ model, data })).rejects.toMatchObject(taken)
    cause[key] = "organization_role_pkey"
    await expect(adapter.create({ model, data })).rejects.toMatchObject({ cause })
  })
})

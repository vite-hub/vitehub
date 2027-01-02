import { execFile } from "node:child_process"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"

import { getTableConfig } from "drizzle-orm/sqlite-core"
import { describe, expect, it } from "vitest"

import { readAuthExistingSnapshot } from "../src/existing-tables.ts"
import { createAuthSqliteSchema } from "../src/schema.ts"
import { authSqlName, resolveAuthTableSpecs } from "../src/table-specs.ts"
import { managedSqlite } from "./support/http.ts"
import { tempDir } from "./support/temp-dir.ts"

import type { AuthExistingSnapshot } from "../src/existing-tables.ts"
import type { AuthSchemaOptions } from "../src/table-specs.ts"

const execFileAsync = promisify(execFile)
const schemaModule = fileURLToPath(new URL("../src/schema.ts", import.meta.url))
const drizzleKit = fileURLToPath(new URL("../node_modules/drizzle-kit/bin.js", import.meta.url))

const handSchema = `
import { sql } from "drizzle-orm"
import { index, integer, sqliteTable, text, unique, uniqueIndex } from "drizzle-orm/sqlite-core"

const now = sql\`(cast(unixepoch('subsecond') * 1000 as integer))\`
const createdAt = () => integer("created_at", { mode: "timestamp_ms" }).default(now).notNull()
const updatedAt = () => integer("updated_at", { mode: "timestamp_ms" }).default(now).notNull()

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  emailVerified: integer("email_verified", { mode: "boolean" }).default(false).notNull(),
  image: text("image").unique(),
  role: text("role").notNull().default("user"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, table => [uniqueIndex("user_email_unique").on(table.email)])

export const session = sqliteTable("session", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  token: text("token").notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  activeOrganizationId: text("active_organization_id"),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
}, table => [index("session_user_idx").on(table.userId), uniqueIndex("session_token_unique").on(table.token)])

export const account = sqliteTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
  refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
  scope: text("scope"),
  password: text("password"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, table => [index("account_user_idx").on(table.userId), uniqueIndex("account_provider_idx").on(table.providerId, table.accountId)])

export const verification = sqliteTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, table => [index("verification_identifier_idx").on(table.identifier)])

export const organization = sqliteTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull(),
  logo: text("logo"),
  metadata: text("metadata"),
  createdAt: createdAt(),
}, table => [uniqueIndex("organization_slug_idx").on(table.slug)])

export const member = sqliteTable("member", {
  id: text("id").primaryKey(),
  organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  role: text("role").notNull().default("member"),
  createdAt: createdAt(),
}, table => [
  unique("member_user_organization_key").on(table.userId, table.organizationId),
  uniqueIndex("member_owner_per_org").on(table.organizationId).where(sql\`role = 'owner'\`),
  index("member_organizationid_idx").on(table.organizationId).where(sql\`role = 'owner'\`),
])

export const oauthClient = sqliteTable("oauth_client", {
  id: text("id").primaryKey(),
  clientId: text("client_id").notNull(),
  clientSecret: text("client_secret"),
  userId: text("user_id"),
  redirectUris: text("redirect_uris").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" }),
}, table => [uniqueIndex("oauth_client_client_id_unique").on(table.clientId), index("oauth_client_user_id_idx").on(table.userId)])

export const budget = sqliteTable("budget", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  householdId: text("household_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
}, table => [index("member_organizationId_idx_full").on(table.householdId)])
`

const options: AuthSchemaOptions = { plugins: ["admin"], additionalFields: { user: { language: { type: "string" } } } }

function authSchema(snapshot: AuthExistingSnapshot | undefined) {
  return `
import { index, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { createAuthSqliteSchema } from ${JSON.stringify(schemaModule)}

export const { user, session, account, verification, organization, member, invitation, passkey, jwks, oauthClient, oauthResource, oauthClientResource, oauthRefreshToken, oauthAccessToken, oauthConsent, oauthClientAssertion, rateLimit } = createAuthSqliteSchema(${JSON.stringify(options)}${snapshot ? `, ${JSON.stringify(snapshot.tables)}, ${JSON.stringify(snapshot.schemaNames)}` : ""})

export const budget = sqliteTable("budget", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  householdId: text("household_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
}, table => [index("member_organizationId_idx_full").on(table.householdId)])
`
}

async function generate(root: string, schema: string, name: string, hints: readonly object[] = []): Promise<string> {
  await writeFile(join(root, "schema.ts"), schema)
  await execFileAsync(process.execPath, [drizzleKit, "generate", "--config", "drizzle.config.ts", "--name", name, "--hints", JSON.stringify(hints)], { cwd: root })
  const folder = (await readdir(join(root, "migrations"))).find(entry => entry.endsWith(`_${name}`))
  return folder ? await readFile(join(root, "migrations", folder, "migration.sql"), "utf8") : ""
}

async function handProject() {
  const root = await tempDir(".existing-tables-", import.meta.dirname)
  await writeFile(join(root, "drizzle.config.ts"), `export default { dialect: "sqlite", schema: "./schema.ts", out: "./migrations" }\n`)
  const initialSql = await generate(root, handSchema, "1_hand")
  return { root, initialSql }
}

const upgradedTables = "user, account, organization, member, passkey"

function upgradedSchema(dialect: "sqlite" | "postgres", snapshot?: AuthExistingSnapshot) {
  const create = dialect === "sqlite" ? "createAuthSqliteSchema" : "createAuthPostgresSchema"
  return `
import { ${create} } from ${JSON.stringify(schemaModule)}

export const { ${upgradedTables} } = ${create}({}${snapshot ? `, ${JSON.stringify(snapshot.tables)}, ${JSON.stringify(snapshot.schemaNames)}` : ""})
`
}

function earlierSchema(dialect: "sqlite" | "postgres") {
  const core = dialect === "sqlite" ? "sqlite-core" : "pg-core"
  return `
import { index, uniqueIndex } from "drizzle-orm/${core}"
${upgradedSchema(dialect)}
const earlierIndexes = {
  account: [account, t => [index("account_userId_idx").on(t.userId), index("account_provider_account_idx").on(t.providerId, t.accountId)]],
  organization: [organization, t => [uniqueIndex("organization_slug_uidx").on(t.slug)]],
  member: [member, t => [index("member_organizationId_idx").on(t.organizationId), index("member_userId_idx").on(t.userId), index("member_userId_organizationId_idx").on(t.userId, t.organizationId)]],
  passkey: [passkey, t => [index("passkey_userId_idx").on(t.userId), index("passkey_credentialID_idx").on(t.credentialID)]],
}
for (const [table, indexes] of Object.values(earlierIndexes)) table[Symbol.for("drizzle:ExtraConfigBuilder")] = indexes
`
}

const upgradeStatements = [
  "CREATE UNIQUE INDEX account_providerId_accountId_uidx ON account (provider_id,account_id);",
  "CREATE UNIQUE INDEX member_userId_organizationId_uidx ON member (user_id,organization_id);",
  "CREATE UNIQUE INDEX passkey_credentialID_uidx ON passkey (credential_id);",
  "DROP INDEX account_provider_account_idx;",
  "DROP INDEX member_userId_idx;",
  "DROP INDEX member_userId_organizationId_idx;",
  "DROP INDEX passkey_credentialID_idx;",
]

const plainStatements = (sql: string) => sql.split("--> statement-breakpoint").map(statement => statement.trim().replace(/[`"]/g, "").replace("IF EXISTS ", "")).filter(Boolean).sort()

const rows = `
INSERT INTO user (id, name, email) VALUES ('u1', 'Ada', 'ada@example.com'), ('u2', 'Bob', 'bob@example.com');
INSERT INTO organization (id, name, slug, created_at) VALUES ('o1', 'Acme', 'acme', 1);
INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES ('a1', '42', 'github', 'u1', 1);
INSERT INTO member (id, organization_id, user_id, created_at) VALUES ('m1', 'o1', 'u1', 1);
INSERT INTO passkey (id, public_key, user_id, credential_id, counter, device_type, backed_up) VALUES ('p1', 'key', 'u1', 'c1', 0, 'singleDevice', 0);
`

const duplicates = [
  ["INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES ('a2', '42', 'github', 'u2', 1)", "account.provider_id, account.account_id"],
  ["INSERT INTO member (id, organization_id, user_id, created_at) VALUES ('m2', 'o1', 'u1', 1)", "member.user_id, member.organization_id"],
  ["INSERT INTO passkey (id, public_key, user_id, credential_id, counter, device_type, backed_up) VALUES ('p2', 'key', 'u2', 'c1', 0, 'singleDevice', 0)", "passkey.credential_id"],
  ["INSERT INTO organization (id, name, slug, created_at) VALUES ('o2', 'Acme 2', 'acme', 1)", "organization.slug"],
] as const

const tableNames = Object.keys(resolveAuthTableSpecs(options)).map(authSqlName)

describe("authDatabase() on a Database with Better Auth tables", () => {
  it("rebuilds the hand-written tables without the existing tables", async () => {
    const { root } = await handProject()
    const sql = await generate(root, authSchema(undefined), "2_auth")
    expect(sql).toContain("CREATE TABLE `__new_organization`")
    expect(sql).toContain("DROP TABLE `organization`;")
  }, 120_000)

  it("adds columns, tables, and indexes and rebuilds no table with the existing tables", async () => {
    const { root, initialSql } = await handProject()
    const snapshot = readAuthExistingSnapshot(join(root, "migrations"), tableNames)
    expect(Object.keys(snapshot?.tables ?? {}).sort()).toEqual(["account", "member", "oauth_client", "organization", "session", "user", "verification"])
    const sql = await generate(root, authSchema(snapshot), "2_auth")
    expect(sql).not.toMatch(/__new_|DROP TABLE|DROP INDEX|DROP COLUMN/)
    const statements = sql.split("--> statement-breakpoint").map(statement => statement.trim().split("\n")[0]).filter(Boolean)
    expect(statements.every(statement => /^(?:CREATE TABLE|ALTER TABLE `\w+` ADD|CREATE (?:UNIQUE )?INDEX)/.test(statement!)), sql).toBe(true)
    expect(snapshot?.tables.user?.columns.role).toMatchObject({ notNull: true })
    expect(sql).not.toContain("ALTER TABLE `user` ADD `role`")
    expect(sql).toContain("ALTER TABLE `user` ADD `language` text;")
    expect(sql).toContain("ALTER TABLE `oauth_client` ADD `sector_identifier` text;")
    expect(sql).toContain("CREATE TABLE `rate_limit`")
    expect(sql).toContain("CREATE INDEX `member_organizationId_idx_full_full` ON `member` (`organization_id`)")
    expect(sql).toContain("CREATE INDEX `session_active_organization_idx` ON `session` (`active_organization_id`) WHERE active_organization_id IS NOT NULL;")
    expect(sql).not.toMatch(/INDEX `\w+` ON `(?:account|organization)`|CREATE UNIQUE INDEX `\w+` ON `member`/)
    expect(sql).toContain("CREATE INDEX `invitation_lower_email_status_expires_idx` ON `invitation` (lower(email),`status`,`expires_at`);")
    expect(sql).toContain("CREATE INDEX `invitation_org_status_expires_idx` ON `invitation` (`organization_id`,`status`,`expires_at`);")
    expect(sql).not.toContain("member_owner_per_org")

    const db = managedSqlite()
    db.exec(initialSql)
    db.exec(sql)
    const indexes = db.prepare("SELECT name, partial FROM pragma_index_list('member')").all()
    expect(indexes).toEqual(expect.arrayContaining([
      { name: "member_organizationid_idx", partial: 1 },
      { name: "member_organizationId_idx_full_full", partial: 0 },
    ]))

    const next = readAuthExistingSnapshot(join(root, "migrations"), tableNames)
    expect(await generate(root, authSchema(next), "3_again")).toBe("")
  }, 120_000)

  it("replaces the indexes of an earlier Auth version and keeps every row", async () => {
    const root = await tempDir(".existing-tables-", import.meta.dirname)
    await writeFile(join(root, "drizzle.config.ts"), `export default { dialect: "sqlite", schema: "./schema.ts", out: "./migrations" }\n`)
    const initialSql = await generate(root, earlierSchema("sqlite"), "1_earlier")
    const db = managedSqlite()
    db.exec("PRAGMA foreign_keys = ON")
    db.exec(initialSql)
    db.exec(rows)

    const snapshot = readAuthExistingSnapshot(join(root, "migrations"), ["account", "member", "organization", "passkey", "user"])
    const sql = await generate(root, upgradedSchema("sqlite", snapshot), "2_unique")
    expect(plainStatements(sql)).toEqual(upgradeStatements)
    db.exec(sql)
    for (const table of ["account", "member", "passkey"]) expect(db.prepare(`SELECT count(*) AS count FROM ${table}`).get()).toEqual({ count: 1 })

    const next = readAuthExistingSnapshot(join(root, "migrations"), ["account", "member", "organization", "passkey", "user"])
    expect(await generate(root, upgradedSchema("sqlite", next), "3_again")).toBe("")
    for (const [duplicate, columns] of duplicates) expect(() => db.exec(duplicate)).toThrow(`UNIQUE constraint failed: ${columns}`)
  }, 120_000)

  it("replaces the indexes of an earlier Auth version on Postgres", async () => {
    const root = await tempDir(".existing-tables-", import.meta.dirname)
    await writeFile(join(root, "drizzle.config.ts"), `export default { dialect: "postgresql", schema: "./schema.ts", out: "./migrations" }\n`)
    await generate(root, earlierSchema("postgres"), "1_earlier")
    const hints = [["account", "account_providerId_accountId_uidx"], ["member", "member_userId_organizationId_uidx"], ["passkey", "passkey_credentialID_uidx"]]
      .map(names => ({ type: "create", kind: "index", entity: ["public", ...names] }))
    expect(plainStatements(await generate(root, upgradedSchema("postgres"), "2_unique", hints))).toEqual([...upgradeStatements, "DROP INDEX organization_slug_uidx;"].sort())
  }, 120_000)

  it("rejects duplicate accounts, passkeys, members, and slugs in a new database", async () => {
    const root = await tempDir(".existing-tables-", import.meta.dirname)
    await writeFile(join(root, "drizzle.config.ts"), `export default { dialect: "sqlite", schema: "./schema.ts", out: "./migrations" }\n`)
    const db = managedSqlite()
    db.exec(await generate(root, upgradedSchema("sqlite"), "1_new"))
    db.exec(rows)
    for (const [duplicate, columns] of duplicates) expect(() => db.exec(duplicate)).toThrow(`UNIQUE constraint failed: ${columns}`)
    expect(db.prepare("SELECT count(*) AS count FROM pragma_index_list('organization') WHERE \"unique\" = 1 AND origin <> 'pk'").get()).toEqual({ count: 1 })
  }, 120_000)

  it("keeps one of two equal unique indexes and recognizes a unique index in the other column order", () => {
    const unique = (name: string, columns: string[]) => ({ name, columns, unique: true })
    const schema = createAuthSqliteSchema({}, { organization: {
      columns: {}, uniques: [], foreignKeys: [],
      indexes: [unique("organization_slug_unique", ["slug"]), unique("organization_slug_uidx", ["slug"])],
    }, member: {
      columns: {}, uniques: [], foreignKeys: [],
      indexes: [unique("team_people", ["organization_id", "user_id"]), { name: "member_userId_idx", columns: ["user_id"], unique: false }],
    } })
    const names = (table: typeof schema.member | typeof schema.organization) => getTableConfig(table).indexes.map(index => index.config.name)
    expect(names(schema.member)).toEqual(["member_userId_idx", "team_people"])
    expect(names(schema.organization)).toEqual(["organization_slug_unique"])
  })

  it("preserves unique expressions with distinct SQL literals", () => {
    const indexes = ["A", "a"].map((letter, index) => ({
      name: `prefix_${index}`,
      unique: true,
      columns: [{ expression: `CASE WHEN substr(name, 1, 1) = '${letter}' THEN name END` }],
    }))
    const schema = createAuthSqliteSchema({}, { organization: { columns: {}, uniques: [], foreignKeys: [], indexes } })
    expect(getTableConfig(schema.organization).indexes.map(index => index.config.name)).toEqual(expect.arrayContaining(["prefix_0", "prefix_1"]))
  })

  it("reads nothing from a folder without a SQLite snapshot", () => {
    expect(readAuthExistingSnapshot(join(import.meta.dirname, "no-such-migrations"), tableNames)).toBeUndefined()
  })
})

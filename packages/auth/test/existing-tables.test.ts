import { execFile } from "node:child_process"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

import { readAuthExistingSnapshot } from "../src/existing-tables.ts"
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
  index("member_userid_idx").on(table.userId).where(sql\`role = 'owner'\`),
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
}, table => [index("member_userId_idx_full").on(table.userId)])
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
}, table => [index("member_userId_idx_full").on(table.userId)])
`
}

async function generate(root: string, schema: string, name: string): Promise<string> {
  await writeFile(join(root, "schema.ts"), schema)
  await execFileAsync(process.execPath, [drizzleKit, "generate", "--config", "drizzle.config.ts", "--name", name], { cwd: root })
  const folder = (await readdir(join(root, "migrations"))).find(entry => entry.endsWith(`_${name}`))
  return folder ? await readFile(join(root, "migrations", folder, "migration.sql"), "utf8") : ""
}

async function handProject() {
  const root = await tempDir(".existing-tables-", import.meta.dirname)
  await writeFile(join(root, "drizzle.config.ts"), `export default { dialect: "sqlite", schema: "./schema.ts", out: "./migrations" }\n`)
  const initialSql = await generate(root, handSchema, "1_hand")
  return { root, initialSql }
}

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
    expect(sql).toContain("CREATE INDEX `member_userId_idx_full_full` ON `member` (`user_id`)")
    expect(sql).toContain("CREATE INDEX `session_active_organization_idx` ON `session` (`active_organization_id`) WHERE active_organization_id IS NOT NULL;")
    expect(sql).toContain("CREATE INDEX `account_provider_account_idx` ON `account` (`provider_id`,`account_id`);")
    expect(sql).toContain("CREATE INDEX `invitation_lower_email_status_expires_idx` ON `invitation` (lower(email),`status`,`expires_at`);")
    expect(sql).toContain("CREATE INDEX `invitation_org_status_expires_idx` ON `invitation` (`organization_id`,`status`,`expires_at`);")
    expect(sql).not.toContain("member_owner_per_org")

    const db = managedSqlite()
    db.exec(initialSql)
    db.exec(sql)
    const indexes = db.prepare("SELECT name, partial FROM pragma_index_list('member')").all()
    expect(indexes).toEqual(expect.arrayContaining([
      { name: "member_userid_idx", partial: 1 },
      { name: "member_userId_idx_full_full", partial: 0 },
    ]))

    const next = readAuthExistingSnapshot(join(root, "migrations"), tableNames)
    expect(await generate(root, authSchema(next), "3_again")).toBe("")
  }, 120_000)

  it("reads nothing from a folder without a SQLite snapshot", () => {
    expect(readAuthExistingSnapshot(join(import.meta.dirname, "no-such-migrations"), tableNames)).toBeUndefined()
  })
})

import { resolve } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { describe, expect, it, vi } from "vitest"

import { readStartMigrations, resolveMigrateOnStart } from "../../database/src/internal/migrate-on-start.ts"
import { ensureDatabaseMigrations } from "../../database/src/runtime/migrate-on-start.ts"
import { consoleMemberApps, memberAppColumns, memberPolicyFor } from "../src/member-apps.ts"
import { selfHostedDatabase } from "../src/self-hosted-database.ts"

const folder = resolve(import.meta.dirname, "../server/databases/default/migrations")

describe("Console migrations", () => {
  it("add the Comments tables and keep the users, sessions, and teams of an existing Console", async () => {
    const client = createClient({ url: ":memory:" })
    const db = drizzle({ client })
    await migrate(db, { migrationsFolder: folder })
    const tables = (await client.execute("select name from sqlite_master where type = 'table'")).rows.map(row => String(row.name))
    expect(tables).toEqual(expect.arrayContaining(["user", "session", "organization", "member", "console_projects", "vitehub_comment_threads", "vitehub_comment_messages", "vitehub_comment_counters", "vitehub_comment_forge", "console_api_keys", "device_code", "console_site_grants", "console_site_links", "console_mcp_connections", "console_mcp_clients", "console_comment_threads", "console_comment_messages", "console_comment_counters", "console_comment_sessions", "console_member_apps", "console_invitation_apps"]))
    const sql = await import("node:fs/promises").then(fs => fs.readFile(resolve(folder, "20261113093416_comments/migration.sql"), "utf8"))
    expect(sql).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO)\b/)
    const cli = await import("node:fs/promises").then(fs => fs.readFile(resolve(folder, "20261115091657_cli_auth/migration.sql"), "utf8"))
    expect(cli).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO)\b/)
    const site = await import("node:fs/promises").then(fs => fs.readFile(resolve(folder, "20261123162439_site_access/migration.sql"), "utf8"))
    expect(site).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO)\b/)
    const mcp = await import("node:fs/promises").then(fs => fs.readFile(resolve(folder, "20261123175540_mcp_client/migration.sql"), "utf8"))
    expect(mcp).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO)\b/)
    const hosted = await import("node:fs/promises").then(fs => fs.readFile(resolve(folder, "20261123194651_hosted_comments/migration.sql"), "utf8"))
    expect(hosted).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO)\b/)
    const sessions = await import("node:fs/promises").then(fs => fs.readFile(resolve(folder, "20261124092954_hosted_comments_sessions/migration.sql"), "utf8"))
    expect(sessions).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO)\b/)
    const memberApps = await import("node:fs/promises").then(fs => fs.readFile(resolve(folder, "20261206155021_member_apps/migration.sql"), "utf8"))
    expect(memberApps).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO)\b/)
    const invitationApps = await import("node:fs/promises").then(fs => fs.readFile(resolve(folder, "20261206183050_invitation_apps/migration.sql"), "utf8"))
    expect(invitationApps).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO)\b/)
  })

  it("add the account-wide flag to API keys and keep every existing key bound to its team", async () => {
    const { cp, mkdtemp, readFile } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const added = "20261205150000_cli_account_wide_keys"
    const before = await mkdtemp(resolve(tmpdir(), "console-migrations-"))
    await cp(folder, before, { filter: source => (/\/(\d{14})_/.exec(source.slice(folder.length))?.[1] ?? "") < added.slice(0, 14), recursive: true })
    const client = createClient({ url: ":memory:" })
    const db = drizzle({ client })
    await migrate(db, { migrationsFolder: before })
    const now = Date.now()
    await client.execute({ sql: "insert into user (id, name, email, email_verified, created_at, updated_at) values ('u1', 'Ada', 'ada@example.com', 0, ?, ?)", args: [now, now] })
    await client.execute({ sql: "insert into organization (id, name, slug, created_at) values ('t1', 'Acme', 'acme', ?)", args: [now] })
    await client.execute({ sql: "insert into console_api_keys (id, team_id, user_id, name, start, key_hash, created_at, expires_at) values ('k1', 't1', 'u1', 'CI', 'vhk_abcd', 'hash', ?, ?)", args: [now, now + 1000] })

    await migrate(db, { migrationsFolder: folder })
    expect((await client.execute("select * from pragma_table_info('console_api_keys') where name = 'account_wide'")).rows[0]).toMatchObject({ dflt_value: "false", notnull: 1, type: "INTEGER" })
    expect((await client.execute("select account_wide from console_api_keys where id = 'k1'")).rows[0]).toMatchObject({ account_wide: 0 })
    expect(await readFile(resolve(folder, added, "migration.sql"), "utf8")).toMatch(/^(?:--[^\n]*\n)?ALTER TABLE `console_api_keys` ADD `account_wide` integer DEFAULT false NOT NULL;$/)
  })

  it("keep the app lists of members and invitations, and make a member without a list read-only", async () => {
    const { cp, mkdtemp, readFile } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const added = "20261216124616_member_write_every_app"
    const before = await mkdtemp(resolve(tmpdir(), "console-migrations-"))
    await cp(folder, before, { filter: source => (/\/(\d{14})_/.exec(source.slice(folder.length))?.[1] ?? "") < added.slice(0, 14), recursive: true })
    const client = createClient({ url: ":memory:" })
    const db = drizzle({ client })
    await migrate(db, { migrationsFolder: before })
    const now = Date.now()
    await client.execute({ sql: "insert into user (id, name, email, email_verified, created_at, updated_at) values ('u1', 'Ada', 'ada@example.com', 0, ?, ?), ('u2', 'Bob', 'bob@example.com', 0, ?, ?)", args: [now, now, now, now] })
    await client.execute({ sql: "insert into organization (id, name, slug, created_at) values ('t1', 'Acme', 'acme', ?)", args: [now] })
    await client.execute({ sql: "insert into member (id, organization_id, user_id, role, created_at) values ('m1', 't1', 'u1', 'member', ?), ('m2', 't1', 'u2', 'member', ?)", args: [now, now] })
    await client.execute({ sql: "insert into invitation (id, organization_id, email, role, status, expires_at, created_at, inviter_id) values ('i1', 't1', 'cy@example.com', 'member', 'pending', ?, ?, 'u1')", args: [now + 1000, now] })
    await client.execute(`insert into console_member_apps (member_id, project_ids, project_sections) values ('m1', '["p1"]', '{"p1":["kv:read"]}')`)
    await client.execute(`insert into console_invitation_apps (invitation_id, project_ids, project_sections) values ('i1', '["p1"]', null)`)

    await migrate(db, { migrationsFolder: folder })
    expect((await client.execute("select member_id, project_ids, project_sections, write_every_app from console_member_apps")).rows.map(row => ({ ...row }))).toEqual([{ member_id: "m1", project_ids: '["p1"]', project_sections: '{"p1":["kv:read"]}', write_every_app: null }])
    expect((await client.execute("select invitation_id, project_ids, project_sections, write_every_app from console_invitation_apps")).rows.map(row => ({ ...row }))).toEqual([{ invitation_id: "i1", project_ids: '["p1"]', project_sections: null, write_every_app: null }])
    const [listed] = await db.select(memberAppColumns).from(consoleMemberApps)
    expect(memberPolicyFor(["member"], listed)).toEqual({ access: "apps", projectIds: ["p1"], projectSections: { p1: ["kv:read"] }, readOnly: false })
    expect(memberPolicyFor(["member"], undefined)).toMatchObject({ access: "read", projectIds: null, readOnly: true })
    expect(await readFile(resolve(folder, added, "migration.sql"), "utf8")).not.toMatch(/\b(?:DROP TABLE|INSERT INTO|UPDATE|DELETE)\b/)
  })

  it("add Trash and keep every existing app and team out of it", async () => {
    const { cp, mkdtemp, readFile } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const added = "20261218065819_trash"
    const before = await mkdtemp(resolve(tmpdir(), "console-migrations-"))
    await cp(folder, before, { filter: source => (/\/(\d{14})_/.exec(source.slice(folder.length))?.[1] ?? "") < added.slice(0, 14), recursive: true })
    const client = createClient({ url: ":memory:" })
    const db = drizzle({ client })
    await migrate(db, { migrationsFolder: before })
    const now = Date.now()
    await client.execute("PRAGMA foreign_keys = ON")
    await client.execute({ sql: "insert into user (id, name, email, email_verified, created_at, updated_at) values ('u1', 'Ada', 'ada@example.com', 0, ?, ?)", args: [now, now] })
    await client.execute({ sql: "insert into organization (id, name, slug, created_at) values ('t1', 'Acme', 'acme', ?)", args: [now] })
    await client.execute({ sql: "insert into member (id, organization_id, user_id, role, created_at) values ('m1', 't1', 'u1', 'owner', ?)", args: [now] })
    await client.execute({ sql: "insert into console_projects (id, team_id, url, label, key_sealed, public_key, created_by, created_at) values ('p1', 't1', 'https://app.example.com', 'App', 'sealed', 'public', 'u1', ?)", args: [now] })

    await migrate(db, { migrationsFolder: folder })
    expect((await client.execute("select name, \"notnull\", type from pragma_table_info('console_projects') where name like 'archived_%' order by name")).rows.map(row => ({ ...row }))).toEqual([{ name: "archived_at", notnull: 0, type: "INTEGER" }, { name: "archived_by", notnull: 0, type: "TEXT" }])
    expect((await client.execute("select id, team_id, url, label, key_sealed, public_key, archived_at, archived_by from console_projects")).rows.map(row => ({ ...row }))).toEqual([{ archived_at: null, archived_by: null, id: "p1", key_sealed: "sealed", label: "App", public_key: "public", team_id: "t1", url: "https://app.example.com" }])
    expect((await client.execute("select team_id from console_archived_teams")).rows).toEqual([])
    expect((await client.execute("select id from member")).rows).toHaveLength(1)
    await client.execute({ sql: "insert into console_archived_teams (team_id, archived_at, archived_by) values ('t1', ?, 'u1')", args: [now] })
    await client.execute("delete from organization where id = 't1'")
    expect((await client.execute("select team_id from console_archived_teams")).rows).toEqual([])
    expect(await readFile(resolve(folder, added, "migration.sql"), "utf8")).not.toMatch(/\b(?:DROP TABLE|INSERT INTO|UPDATE|DELETE FROM)\b/)
  })

  it("backs up the old admin columns before migrating a self-hosted Console", async () => {
    const { cp, mkdir, mkdtemp, readdir, rm } = await import("node:fs/promises")
    const { tmpdir } = await import("node:os")
    const { pathToFileURL } = await import("node:url")
    const removal = "20261204100915_drop_admin_plugin_columns"
    const root = await mkdtemp(resolve(tmpdir(), "console-upgrade-"))
    vi.stubEnv("VITEHUB_DATABASE_ALLOW_DATA_LOSS", undefined)
    try {
      using cleanup = new DisposableStack()
      const before = resolve(root, "migrations")
      await cp(folder, before, { filter: source => (/\/(\d{14})_/.exec(source.slice(folder.length))?.[1] ?? "") < removal.slice(0, 14), recursive: true })
      await mkdir(resolve(root, "database"))
      const options = selfHostedDatabase(root)
      const settings = resolveMigrateOnStart(options)!
      const migrations = readStartMigrations(folder, "sqlite")
      expect(settings.allowDataLoss).toEqual([removal, "20261212180000_mcp_client_per_user"])
      expect(migrations.map(migration => migration.name)).toContain(removal)

      const client = createClient(options.connection)
      cleanup.defer(() => client.close())
      const db = drizzle({ client })
      await migrate(db, { migrationsFolder: before })
      const now = Date.now()
      await client.execute({ sql: "insert into user (id, name, email, email_verified, created_at, updated_at, role) values ('u1', 'Ada', 'ada@example.com', 0, ?, ?, 'admin')", args: [now, now] })

      await ensureDatabaseMigrations({ databases: { default: { db } }, load: async () => ({ ...settings, databases: { default: { dialect: "sqlite", migrations } } }) }, ["default"])
      expect((await client.execute("select id from user")).rows[0]).toMatchObject({ id: "u1" })
      expect((await client.execute("select name from pragma_table_info('user')")).rows.map(row => row.name)).not.toContain("role")
      expect((await client.execute("select name from pragma_table_info('session')")).rows.map(row => row.name)).not.toContain("impersonated_by")

      const backups = resolve(root, "database/backups")
      const copies = await readdir(backups)
      expect(copies).toHaveLength(1)
      const backup = createClient({ url: pathToFileURL(resolve(backups, copies[0]!)).href })
      cleanup.defer(() => backup.close())
      expect((await backup.execute("select role, banned, ban_reason, ban_expires from user where id = 'u1'")).rows[0]).toMatchObject({ role: "admin" })
      expect((await backup.execute("select name from pragma_table_info('session')")).rows.map(row => row.name)).toContain("impersonated_by")
    }
    finally {
      vi.unstubAllEnvs()
      await rm(root, { force: true, recursive: true })
    }
  })
})

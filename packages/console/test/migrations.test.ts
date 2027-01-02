import { mkdir, readdir, readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { migrate } from "drizzle-orm/libsql/migrator"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { readStartMigrations, resolveMigrateOnStart } from "../../database/src/internal/migrate-on-start.ts"
import { ensureDatabaseMigrations } from "../../database/src/runtime/migrate-on-start.ts"
import { memberPolicyFor } from "../src/member-apps.ts"
import { selfHostedDatabase } from "../src/self-hosted-database.ts"
import { consoleMigrationsFolder, copyMigrationsBefore, openConsoleDatabase, seedConsole, tempDir } from "./support/database.ts"

async function openBefore(added: string, foreignKeys = false) {
  const before = await copyMigrationsBefore(added)
  return openConsoleDatabase({ foreignKeys, migrationsFolder: before })
}

describe("Console migrations", () => {
  it("add the Comments tables and keep the users, sessions, and teams of an existing Console", async () => {
    const { client } = await openConsoleDatabase({ foreignKeys: false })
    const tables = (await client.execute("select name from sqlite_master where type = 'table'")).rows.map(row => String(row.name))
    expect(tables).toEqual(expect.arrayContaining(["user", "session", "organization", "member", "console_projects", "vitehub_comment_threads", "vitehub_comment_messages", "vitehub_comment_counters", "vitehub_comment_forge", "console_api_keys", "device_code", "console_site_grants", "console_site_links", "console_mcp_connections", "console_mcp_clients", "console_comment_threads", "console_comment_messages", "console_comment_counters", "console_comment_sessions", "console_member_apps", "console_invitation_apps", "console_member_projects", "console_invitation_projects", "console_api_key_projects"]))
    for (const name of [
      "20261113093416_comments",
      "20261115091657_cli_auth",
      "20261123162439_site_access",
      "20261123175540_mcp_client",
      "20261123194651_hosted_comments",
      "20261124092954_hosted_comments_sessions",
      "20261206155021_member_apps",
      "20261206183050_invitation_apps",
    ]) {
      const sql = await readFile(resolve(consoleMigrationsFolder, name, "migration.sql"), "utf8")
      expect(sql, name).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO)\b/)
    }
  })

  it("add the account-wide flag to API keys and keep every existing key bound to its team", async () => {
    const added = "20261205150000_cli_account_wide_keys"
    const { client, db } = await openBefore(added)
    const now = Date.now()
    await seedConsole(client, { users: [["u1", "Ada"]], teams: [["t1", "Acme", "acme"]], now })
    await client.execute({ sql: "insert into console_api_keys (id, team_id, user_id, name, start, key_hash, created_at, expires_at) values ('k1', 't1', 'u1', 'CI', 'vhk_abcd', 'hash', ?, ?)", args: [now, now + 1000] })

    await migrate(db, { migrationsFolder: consoleMigrationsFolder })
    expect((await client.execute("select * from pragma_table_info('console_api_keys') where name = 'account_wide'")).rows[0]).toMatchObject({ dflt_value: "false", notnull: 1, type: "INTEGER" })
    expect((await client.execute("select account_wide from console_api_keys where id = 'k1'")).rows[0]).toMatchObject({ account_wide: 0 })
    expect(await readFile(resolve(consoleMigrationsFolder, added, "migration.sql"), "utf8")).toMatch(/^(?:--[^\n]*\n)?ALTER TABLE `console_api_keys` ADD `account_wide` integer DEFAULT false NOT NULL;$/)
  })

  it("keep the app lists of members and invitations, and make a member without a list read-only", async () => {
    const added = "20261216124616_member_write_every_app"
    const { client, db } = await openBefore(added)
    const now = Date.now()
    await seedConsole(client, {
      users: [["u1", "Ada"], ["u2", "Bob"]],
      teams: [["t1", "Acme", "acme"]],
      members: [["m1", "t1", "u1", "member"], ["m2", "t1", "u2", "member"]],
      now,
    })
    await client.execute({ sql: "insert into invitation (id, organization_id, email, role, status, expires_at, created_at, inviter_id) values ('i1', 't1', 'cy@example.com', 'member', 'pending', ?, ?, 'u1')", args: [now + 1000, now] })
    await client.execute(`insert into console_member_apps (member_id, project_ids, project_sections) values ('m1', '["p1"]', '{"p1":["kv:read"]}')`)
    await client.execute(`insert into console_invitation_apps (invitation_id, project_ids, project_sections) values ('i1', '["p1"]', null)`)

    await migrate(db, { migrationsFolder: await copyMigrationsBefore("20270102082940_project_link_tables") })
    expect((await client.execute("select member_id, project_ids, project_sections, write_every_app from console_member_apps")).rows.map(row => ({ ...row }))).toEqual([{ member_id: "m1", project_ids: '["p1"]', project_sections: '{"p1":["kv:read"]}', write_every_app: null }])
    expect((await client.execute("select invitation_id, project_ids, project_sections, write_every_app from console_invitation_apps")).rows.map(row => ({ ...row }))).toEqual([{ invitation_id: "i1", project_ids: '["p1"]', project_sections: null, write_every_app: null }])
    expect(memberPolicyFor(["member"], undefined)).toMatchObject({ access: "read", projectIds: null, readOnly: true })
    expect(await readFile(resolve(consoleMigrationsFolder, added, "migration.sql"), "utf8")).not.toMatch(/\b(?:DROP TABLE|INSERT INTO|UPDATE|DELETE)\b/)
  })

  it("add Trash and keep every existing app and team out of it", async () => {
    const added = "20261218065819_trash"
    const { client, db } = await openBefore(added, true)
    const now = Date.now()
    await seedConsole(client, {
      users: [["u1", "Ada"]],
      teams: [["t1", "Acme", "acme"]],
      members: [["m1", "t1", "u1", "owner"]],
      now,
    })
    await client.execute({ sql: "insert into console_projects (id, team_id, url, label, key_sealed, public_key, created_by, created_at) values ('p1', 't1', 'https://app.example.com', 'App', 'sealed', 'public', 'u1', ?)", args: [now] })

    await migrate(db, { migrationsFolder: consoleMigrationsFolder })
    expect((await client.execute("select name, \"notnull\", type from pragma_table_info('console_projects') where name like 'archived_%' order by name")).rows.map(row => ({ ...row }))).toEqual([{ name: "archived_at", notnull: 0, type: "INTEGER" }, { name: "archived_by", notnull: 0, type: "TEXT" }])
    expect((await client.execute("select id, team_id, url, label, key_sealed, public_key, archived_at, archived_by from console_projects")).rows.map(row => ({ ...row }))).toEqual([{ archived_at: null, archived_by: null, id: "p1", key_sealed: "sealed", label: "App", public_key: "public", team_id: "t1", url: "https://app.example.com" }])
    expect((await client.execute("select team_id from console_archived_teams")).rows).toEqual([])
    expect((await client.execute("select id from member")).rows).toHaveLength(1)
    await client.execute({ sql: "insert into console_archived_teams (team_id, archived_at, archived_by) values ('t1', ?, 'u1')", args: [now] })
    await client.execute("delete from organization where id = 't1'")
    expect((await client.execute("select team_id from console_archived_teams")).rows).toEqual([])
    expect(await readFile(resolve(consoleMigrationsFolder, added, "migration.sql"), "utf8")).not.toMatch(/\b(?:DROP TABLE|INSERT INTO|UPDATE|DELETE FROM)\b/)
  })

  it("add lookup and foreign-key indexes without modifying existing rows", async () => {
    const added = "20261227052000_console_indexes"
    const { client, db } = await openBefore(added, true)
    const now = Date.now()
    await seedConsole(client, {
      users: [["u1", "Ada"]],
      teams: [["t1", "Acme", "acme"]],
      members: [["m1", "t1", "u1", "owner"]],
      now,
    })
    await client.execute({ sql: "insert into console_projects (id, team_id, url, label, key_sealed, public_key, created_by, created_at) values ('p1', 't1', 'https://app.example.com', 'App', 'sealed', 'public', 'u1', ?)", args: [now] })

    await migrate(db, { migrationsFolder: consoleMigrationsFolder })
    const indexes = (await client.execute("select name from sqlite_master where type = 'index'")).rows.map(row => String(row.name))
    expect(indexes).toEqual(expect.arrayContaining([
      "console_api_keys_team_idx",
      "console_comment_sessions_grant_idx",
      "console_comment_sessions_user_idx",
      "console_projects_public_key_idx",
      "console_projects_url_idx",
      "console_site_grants_link_idx",
      "console_site_grants_user_idx",
      "console_site_links_user_idx",
    ]))
    expect(await readFile(resolve(consoleMigrationsFolder, added, "migration.sql"), "utf8")).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO|UPDATE|DELETE FROM)\b/)
  })

  it("backs up the old admin columns before migrating a self-hosted Console", async () => {
    const removal = "20261204100915_drop_admin_plugin_columns"
    const root = await tempDir("console-upgrade-")
    vi.stubEnv("VITEHUB_DATABASE_ALLOW_DATA_LOSS", undefined)
    onTestFinished(() => { vi.unstubAllEnvs() })
    const before = await copyMigrationsBefore(removal, resolve(root, "migrations"))
    await mkdir(resolve(root, "database"))
    const options = selfHostedDatabase(root)
    const settings = resolveMigrateOnStart(options)!
    const migrations = readStartMigrations(consoleMigrationsFolder, "sqlite")
    expect(settings.allowDataLoss).toEqual([removal, "20261212180000_mcp_client_per_user", "20270102082940_project_link_tables"])
    expect(migrations.map(migration => migration.name)).toContain(removal)

    const client = createClient(options.connection)
    onTestFinished(() => { client.close() })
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
    onTestFinished(() => { backup.close() })
    expect((await backup.execute("select role, banned, ban_reason, ban_expires from user where id = 'u1'")).rows[0]).toMatchObject({ role: "admin" })
    expect((await backup.execute("select name from pragma_table_info('session')")).rows.map(row => row.name)).toContain("impersonated_by")
  })

  it("adds site grant link_id and composite comment indexes without modifying existing rows", async () => {
    const added = "20261227041500_site_grants_and_comment_indexes"
    const { client, db } = await openBefore(added, true)
    const now = Date.now()
    await seedConsole(client, {
      users: [["u1", "Ada"]],
      teams: [["t1", "Acme", "acme"]],
      members: [["m1", "t1", "u1", "owner"]],
      now,
    })
    await client.execute({ sql: "insert into console_projects (id, team_id, url, label, key_sealed, public_key, created_by, created_at) values ('p1', 't1', 'https://app.example.com', 'App', 'sealed', 'public', 'u1', ?)", args: [now] })
    await client.execute({ sql: "insert into console_site_links (id, project_id, kind, secret_hash, path, created_by, created_by_name, created_at, expires_at) values ('l1', 'p1', 'invite', 'lh1', '/', 'u1', 'Ada', ?, ?)", args: [now, now + 60_000] })
    await client.execute({ sql: "insert into console_site_grants (id, project_id, kind, name, roles, secret_hash, device, link_id, created_by, created_at, last_seen_at, expires_at) values ('g1', 'p1', 'guest', 'Grace', '[\"comments-read\"]', 'gh1', 'Chrome', 'l1', 'u1', ?, ?, ?)", args: [now, now, now + 60_000] })
    await client.execute({ sql: "insert into console_comment_threads (id, scope, n, subject_kind, subject_id, anchor, status, author_id, created_at, updated_at) values ('th1', 'p1', 1, 'page', '/', '{\"kind\":\"page\"}', 'open', 'u1', ?, ?)", args: [now, now] })
    await client.execute({ sql: "insert into console_comment_messages (id, thread_id, body, author_id, mentions, attachments, created_at) values ('m1', 'th1', 'Hello', 'u1', '[]', '[]', ?)", args: [now] })

    await migrate(db, { migrationsFolder: consoleMigrationsFolder })

    const sql = await readFile(resolve(consoleMigrationsFolder, added, "migration.sql"), "utf8")
    expect(sql).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO|UPDATE|DELETE FROM)\b/)

    const indexes = (await client.execute("select name from sqlite_master where type = 'index'")).rows.map(row => String(row.name))
    expect(indexes).toEqual(expect.arrayContaining([
      "console_site_grants_link_idx",
      "console_comment_threads_updated",
      "console_comment_threads_scope_updated",
      "console_comment_threads_subject_updated",
      "console_comment_threads_scope_subject_updated",
      "console_comment_threads_author_updated",
      "console_comment_messages_author_created",
      "vitehub_comment_threads_updated",
      "vitehub_comment_threads_scope_updated",
      "vitehub_comment_threads_subject_updated",
      "vitehub_comment_threads_scope_subject_updated",
      "vitehub_comment_threads_author_updated",
      "vitehub_comment_messages_author_created",
    ]))

    expect((await client.execute("select id, link_id from console_site_grants")).rows.map(row => ({ ...row }))).toEqual([{ id: "g1", link_id: "l1" }])
    expect((await client.execute("select id, scope from console_comment_threads")).rows.map(row => ({ ...row }))).toEqual([{ id: "th1", scope: "p1" }])

    const invitesPlan = (await client.execute({
      sql: "EXPLAIN QUERY PLAN SELECT * FROM console_site_links WHERE project_id = ? AND kind = 'invite' AND NOT EXISTS (SELECT id FROM console_site_grants WHERE link_id = console_site_links.id) AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC",
      args: ["p1", now],
    })).rows.map(row => String(row.detail)).join(" | ")
    expect(invitesPlan).toContain("console_site_grants_link_idx")
    expect(invitesPlan).not.toContain("SCAN console_site_grants")

    const threadsPlan = (await client.execute({
      sql: "EXPLAIN QUERY PLAN SELECT * FROM console_comment_threads WHERE scope = ? AND subject_kind = 'page' AND subject_id = '/' ORDER BY updated_at DESC, id DESC LIMIT 50",
      args: ["p1"],
    })).rows.map(row => String(row.detail)).join(" | ")
    expect(threadsPlan).toContain("console_comment_threads_scope_subject_updated")
    expect(threadsPlan).not.toContain("TEMP B-TREE")
  })

  it("adds auth and site-access lookup indexes without modifying existing rows", async () => {
    const added = "20261227084500_console_auth_and_site_access_indexes"
    const { client, db } = await openBefore(added, true)
    const now = Date.now()
    const future = now + 60_000
    await seedConsole(client, {
      users: [["u1", "Ada", "ada@example.com", 1]],
      teams: [["t1", "Acme", "acme"]],
      members: [["m1", "t1", "u1", "owner"]],
      sessions: [["s1", "u1", "t1"]],
      now,
    })
    await client.execute({ sql: "insert into account (id, account_id, provider_id, user_id, created_at, updated_at) values ('a1', '42', 'github', 'u1', ?, ?)", args: [now, now] })
    await client.execute({ sql: "insert into invitation (id, organization_id, email, role, status, expires_at, created_at, inviter_id) values ('i1', 't1', 'Ada@Example.com', 'member', 'pending', ?, ?, 'u1')", args: [future, now] })
    await client.execute({ sql: "insert into console_projects (id, team_id, url, label, key_sealed, public_key, created_by, created_at) values ('p1', 't1', 'https://app.example.com', 'App', 'sealed', 'public', 'u1', ?)", args: [now] })
    await client.execute({ sql: "insert into console_site_links (id, project_id, kind, secret_hash, path, created_by, created_by_name, created_at, expires_at) values ('l1', 'p1', 'invite', 'lh1', '/', 'u1', 'Ada', ?, ?)", args: [now, future] })
    await client.execute({ sql: "insert into console_site_grants (id, project_id, kind, user_id, name, roles, secret_hash, device, link_id, created_by, created_at, last_seen_at, expires_at) values ('g1', 'p1', 'member', 'u1', 'Ada', '[\"console\"]', 'gh1', 'Chrome', null, 'u1', ?, ?, ?)", args: [now, now, future] })

    await migrate(db, { migrationsFolder: consoleMigrationsFolder })

    const migrationSql = await readFile(resolve(consoleMigrationsFolder, added, "migration.sql"), "utf8")
    expect(migrationSql).not.toMatch(/\b(?:DROP TABLE|ALTER TABLE|INSERT INTO|UPDATE|DELETE FROM)\b/)

    const indexes = (await client.execute("select name from sqlite_master where type = 'index'")).rows.map(row => String(row.name))
    expect(indexes).toEqual(expect.arrayContaining([
      "invitation_lower_email_status_expires_idx",
      "invitation_org_status_expires_idx",
      "session_active_organization_idx",
      "account_providerId_accountId_uidx",
      "console_site_grants_project_active_idx",
      "console_site_links_project_kind_active_idx",
    ]))

    expect((await client.execute("select id, active_organization_id from session")).rows.map(row => ({ ...row }))).toEqual([{ active_organization_id: "t1", id: "s1" }])
    expect((await client.execute("select id, email from invitation")).rows.map(row => ({ ...row }))).toEqual([{ email: "Ada@Example.com", id: "i1" }])

    const planOf = async (sqlText: string, args: (string | number)[] = []) =>
      (await client.execute({ sql: `EXPLAIN QUERY PLAN ${sqlText}`, args })).rows.map(row => String(row.detail)).join(" | ")

    const minePlan = await planOf("SELECT id FROM invitation WHERE lower(email) = ? AND status = 'pending' AND expires_at > ?", ["ada@example.com", now])
    expect(minePlan).toContain("invitation_lower_email_status_expires_idx")
    expect(minePlan).not.toContain("SCAN invitation")

    const orgInvPlan = await planOf("SELECT id FROM invitation WHERE organization_id = ? AND status = 'pending' AND expires_at > ?", ["t1", now])
    expect(orgInvPlan).toContain("invitation_org_status_expires_idx")
    expect(orgInvPlan).not.toContain("SCAN invitation")

    const sessionPlan = await planOf("SELECT id FROM session WHERE active_organization_id = ?", ["t1"])
    expect(sessionPlan).toContain("session_active_organization_idx")
    expect(sessionPlan).not.toContain("SCAN session")

    const accountPlan = await planOf("SELECT user_id FROM account WHERE provider_id = 'github' AND account_id = ?", ["42"])
    expect(accountPlan).toContain("account_providerId_accountId_uidx")
    expect(accountPlan).not.toContain("SCAN account")

    const grantsPlan = await planOf("SELECT id FROM console_site_grants WHERE project_id = ? AND revoked_at IS NULL AND expires_at > ?", ["p1", now])
    expect(grantsPlan).toContain("console_site_grants_project_active_idx")
    expect(grantsPlan).not.toContain("SCAN console_site_grants")

    const linksPlan = await planOf("SELECT id FROM console_site_links WHERE project_id = ? AND kind = 'invite' AND revoked_at IS NULL AND expires_at > ?", ["p1", now])
    expect(linksPlan).toContain("console_site_links_project_kind_active_idx")
    expect(linksPlan).not.toContain("SCAN console_site_links")
  })

  it("reject duplicate accounts, passkeys, and members, and keep every existing row", async () => {
    const added = "20270102083541_auth_unique_indexes"
    const { client, db, count } = await openBefore(added, true)
    const now = Date.now()
    await seedConsole(client, { users: [["u1", "Ada"], ["u2", "Bob"]], teams: [["t1", "Acme", "acme"]], members: [["m1", "t1", "u1", "owner"]], now })
    const insert = {
      account: (id: string, userId: string) => `insert into account (id, account_id, provider_id, user_id, created_at, updated_at) values ('${id}', '42', 'github', '${userId}', ${now}, ${now})`,
      member: (id: string, userId: string) => `insert into member (id, organization_id, user_id, role, created_at) values ('${id}', 't1', '${userId}', 'member', ${now})`,
      passkey: (id: string, userId: string) => `insert into passkey (id, public_key, user_id, credential_id, counter, device_type, backed_up) values ('${id}', 'key', '${userId}', 'c1', 0, 'singleDevice', 0)`,
    }
    await client.execute(insert.account("a1", "u1"))
    await client.execute(insert.passkey("p1", "u1"))

    await migrate(db, { migrationsFolder: consoleMigrationsFolder })
    expect([await count("account"), await count("member"), await count("passkey")]).toEqual([1, 1, 1])
    await expect(client.execute(insert.account("a2", "u2"))).rejects.toThrow("UNIQUE constraint failed: account.provider_id, account.account_id")
    expect((await client.execute("select name from pragma_index_list('member')")).rows.map(row => row.name)).not.toContain("member_userId_organizationId_idx")
    await expect(client.execute(insert.member("m2", "u1"))).rejects.toThrow("UNIQUE constraint failed: member.user_id, member.organization_id")
    await expect(client.execute(insert.passkey("p2", "u2"))).rejects.toThrow("UNIQUE constraint failed: passkey.credential_id")
    expect((await client.execute("select name from pragma_index_list('organization') where \"unique\" = 1 and origin <> 'pk'")).rows.map(row => row.name)).toEqual(["organization_slug_uidx"])
    const statements = (await readFile(resolve(consoleMigrationsFolder, added, "migration.sql"), "utf8")).split("--> statement-breakpoint").map(statement => statement.trim())
    expect(statements.filter(statement => !/^(?:CREATE (?:UNIQUE )?INDEX|DROP INDEX) /.test(statement))).toEqual([])
  })
})

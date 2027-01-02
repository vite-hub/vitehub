import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

import { and, eq } from "drizzle-orm"
import { migrate } from "drizzle-orm/libsql/migrator"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { describe, expect, it } from "vitest"

import { consoleApiKeyPrefix, listConsoleApiKeys } from "../src/api-keys.ts"
import { consoleInvitationApps, invitationAppColumns } from "../src/invitation-apps.ts"
import { memberAppPolicy, memberPolicyFor, memberReaches } from "../src/member-apps.ts"
import { consoleProjects } from "../src/project-table.ts"
import { consoleMigrationsFolder, copyMigrationsBefore, openConsoleDatabase, seedConsole } from "./support/database.ts"

const added = "20270102082940_project_link_tables"
const { member } = authSqliteSchema

const memberCases = [
  { name: "no row", row: null, access: "read", reach: ["p1", "p2", "p3"], sections: null },
  { name: "an empty list", row: { ids: [] }, access: "apps", reach: [], sections: null },
  { name: "a moved app and a retained app", row: { ids: ["moved", "p1"] }, access: "apps", reach: ["p1"], sections: null },
  { name: "one app", row: { ids: ["p1"] }, access: "apps", reach: ["p1"], sections: null },
  { name: "several apps and a repeat", row: { ids: ["p2", "p1", "p2"] }, access: "apps", reach: ["p1", "p2"], sections: null },
  { name: "a missing app", row: { ids: ["gone", "p1"] }, access: "apps", reach: ["p1"], sections: null },
  { name: "only a missing app", row: { ids: ["gone"] }, access: "apps", reach: [], sections: null },
  { name: "sections of one app", row: { ids: ["p1", "p2"], sections: { p1: ["kv:read", "site"] } }, access: "apps", reach: ["p1", "p2"], sections: { p1: ["kv:read", "site"] } },
  { name: "sections of a missing app and of an app outside the list", row: { ids: ["p1", "gone"], sections: { gone: ["site"], p2: ["kv"] } }, access: "apps", reach: ["p1"], sections: null },
  { name: "write access to every app", row: { ids: [], write: 1 }, access: "write", reach: ["p1", "p2", "p3"], sections: null },
  { name: "a list that an older Console wrote over write access", row: { ids: ["p1"], write: 1 }, access: "apps", reach: ["p1"], sections: null },
  { name: "a missing app that an older Console wrote over write access", row: { ids: ["gone"], write: 1 }, access: "apps", reach: [], sections: null },
] as const

const keyCases = [
  { name: "a moved app and a retained app", ids: ["moved", "p1"], all: 0, reach: ["p1"] },
  { name: "no list", ids: null, all: 1, reach: null },
  { name: "an empty list", ids: [], all: 0, reach: [] },
  { name: "several apps and a repeat", ids: ["p2", "p1", "p2"], all: 0, reach: ["p1", "p2"] },
  { name: "a missing app", ids: ["gone", "p3"], all: 0, reach: ["p3"] },
  { name: "only a missing app", ids: ["gone"], all: 0, reach: [] },
] as const

async function upgraded() {
  const { client, db, rows } = await openConsoleDatabase({ migrationsFolder: await copyMigrationsBefore(added) })
  const now = Date.now()
  await seedConsole(client, {
    users: [["owner", "Ada"], ...memberCases.map((_, index) => [`u${index}`, `User ${index}`, `u${index}@example.com`] as const)],
    teams: ["t1", "t2"],
    members: [["m-owner", "t1", "owner", "owner"], ...memberCases.map((_, index) => [`m${index}`, "t1", `u${index}`, "member"] as const)],
    now,
  })
  for (const id of ["p1", "p2", "p3"]) {
    await client.execute({ sql: "insert into console_projects (id, team_id, url, key_sealed, public_key, created_by, created_at) values (?, 't1', ?, 'sealed', 'public', 'owner', ?)", args: [id, `https://${id}.example.com`, now] })
  }
  await client.execute({ sql: "insert into console_projects (id, team_id, url, key_sealed, public_key, created_by, created_at) values ('moved', 't2', 'https://moved.example.com', 'sealed', 'public', 'owner', ?)", args: [now] })
  for (const [index, { row }] of memberCases.entries()) {
    await client.execute({ sql: "insert into invitation (id, organization_id, email, role, status, expires_at, created_at, inviter_id) values (?, 't1', ?, 'member', 'pending', ?, ?, 'owner')", args: [`i${index}`, `i${index}@example.com`, now + 60_000, now] })
    if (!row) continue
    const values = [JSON.stringify(row.ids), "sections" in row ? JSON.stringify(row.sections) : null, "write" in row ? row.write : null]
    await client.execute({ sql: "insert into console_member_apps (member_id, project_ids, project_sections, write_every_app) values (?, ?, ?, ?)", args: [`m${index}`, ...values] })
    await client.execute({ sql: "insert into console_invitation_apps (invitation_id, project_ids, project_sections, write_every_app) values (?, ?, ?, ?)", args: [`i${index}`, ...values] })
  }
  for (const [index, { ids }] of keyCases.entries()) {
    await client.execute({ sql: "insert into console_api_keys (id, team_id, user_id, name, start, key_hash, project_ids, created_at, expires_at) values (?, 't1', 'owner', 'CI', ?, ?, ?, ?, ?)", args: [`k${index}`, consoleApiKeyPrefix, `hash${index}`, ids && JSON.stringify(ids), now, now + 60_000] })
  }
  const reachWithJsonLists = Object.fromEntries((await rows(`select m.id, (select json_group_array(p.id) from (select id from console_projects where team_id = 't1' order by id) p
    where not exists (select 1 from console_member_apps a where a.member_id = m.id and (coalesce(a.write_every_app, 0) = 0 or json_array_length(a.project_ids) > 0))
      or exists (select 1 from console_member_apps a, json_each(a.project_ids) l where a.member_id = m.id and l.value = p.id)) as reach
    from member m where m.role = 'member'`)).map(row => [String(row.id), JSON.parse(String(row.reach))]))
  await migrate(db, { migrationsFolder: consoleMigrationsFolder })
  return { db, reachWithJsonLists, rows }
}

describe("migration from JSON lists to link tables", () => {
  it("keeps the access of every member", async () => {
    const { db, reachWithJsonLists } = await upgraded()
    for (const [index, { access, name, reach, sections }] of memberCases.entries()) {
      const policy = await memberAppPolicy(db, "t1", `u${index}`)
      expect(policy, name).toMatchObject({ access, projectSections: sections, projectIds: access === "apps" ? reach : null })
      expect(reachWithJsonLists[`m${index}`], name).toEqual(reach)
      const reached = await db.select({ id: consoleProjects.id }).from(consoleProjects).innerJoin(member, eq(member.id, `m${index}`)).where(and(eq(consoleProjects.teamId, "t1"), memberReaches(consoleProjects.id))).orderBy(consoleProjects.id)
      expect(reached.map(project => project.id), name).toEqual(reach)
    }
    await expect(memberAppPolicy(db, "t1", "owner")).resolves.toMatchObject({ access: "write", projectIds: null })
  })

  it("keeps the access of every waiting invitation", async () => {
    const { db } = await upgraded()
    for (const [index, { access, name, reach, sections }] of memberCases.entries()) {
      const [row] = await db.select(invitationAppColumns).from(consoleInvitationApps).where(eq(consoleInvitationApps.invitationId, `i${index}`))
      expect(memberPolicyFor(["member"], row), name).toMatchObject({ access, projectSections: sections, projectIds: access === "apps" ? reach : null })
    }
  })

  it("gives every app only to the keys that had no list", async () => {
    const { db, rows } = await upgraded()
    const keys = new Map((await listConsoleApiKeys(db, "owner")).map(key => [key.id, key.projectIds]))
    const flags = new Map((await rows("select id, all_projects from console_api_keys")).map(row => [row.id, row.all_projects]))
    for (const [index, { all, name, reach }] of keyCases.entries()) {
      expect(flags.get(`k${index}`), name).toBe(all)
      expect(keys.get(`k${index}`), name).toEqual(reach)
    }
  })

  it("drops the JSON columns without rebuilding a table, and leaves valid foreign keys", async () => {
    const { rows } = await upgraded()
    expect(await rows("select m.name from sqlite_master m join pragma_table_info(m.name) c where m.type = 'table' and c.name in ('project_ids', 'project_sections')")).toEqual([])
    expect(await rows("pragma foreign_key_check")).toEqual([])
    expect((await rows("select name from sqlite_master where type = 'index' and name like 'console_%_projects_project_idx' order by name")).map(row => row.name)).toEqual(["console_api_key_projects_project_idx", "console_invitation_projects_project_idx", "console_member_projects_project_idx"])
    expect(await readFile(resolve(consoleMigrationsFolder, added, "migration.sql"), "utf8")).not.toMatch(/\b(?:DROP TABLE|RENAME|DELETE FROM)\b/)
  })
})

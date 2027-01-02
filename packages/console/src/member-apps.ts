/*
 * The apps that a member of a team may reach, and whether they may change them. A team member with no row in
 * `console_member_apps` reads every app and every section of the team and changes nothing. A row with `write_every_app`
 * writes every app of the team, also apps linked later. Another row limits the member to the apps in
 * `console_member_projects`, and no link there is no app. The row counts only while the roles of the person are exactly
 * `member`: owners and admins always write every app, so a limited person never manages the team. A new app has no
 * link, so a limited member does not see it until an owner or admin adds it.
 * `sections` of a link limits the Console sections of the member in that app. It only takes sections away inside what
 * the app gives, and a link without `sections` keeps the app's sections. Deleting the row, the member, or the app
 * deletes the links.
 * This module does not check who may change the access; the `members.update` operation does.
 */
import { and, eq, sql } from "drizzle-orm"
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { z } from "zod"

import { readOnlySectionSuffix } from "@vite-hub/internal/operations"
import { authSqliteSchema } from "vite-hub/auth/schema"

import { consoleProjects } from "./project-table.ts"

import type { ConsoleMemberAccess, ConsoleProjectSections } from "@vite-hub/internal/console-operations"
import type { SQL, SQLWrapper } from "drizzle-orm"
import type { SQLiteColumn } from "drizzle-orm/sqlite-core"
import type { consoleInvitationProjects } from "./invitation-apps.ts"
import type { BatchConsoleDatabase, ConsoleDatabase } from "./projects.ts"

const { invitation, member } = authSqliteSchema

/** One row for each member of a team who reaches only the apps in {@link consoleMemberProjects}, or who writes every app. */
export const consoleMemberApps = sqliteTable("console_member_apps", {
  memberId: text("member_id").notNull().references(() => member.id, { onDelete: "cascade" }),
  writeEveryApp: integer("write_every_app", { mode: "boolean" }),
}, table => [primaryKey({ columns: [table.memberId] })])

/** One row for each app of a limited member. `sections` is `null` when the member reaches every section of the app. */
export const consoleMemberProjects = sqliteTable("console_member_projects", {
  memberId: text("member_id").notNull().references(() => consoleMemberApps.memberId, { onDelete: "cascade" }),
  projectId: text("project_id").notNull().references(() => consoleProjects.id, { onDelete: "cascade" }),
  sections: text("sections", { mode: "json" }).$type<string[]>(),
}, table => [
  primaryKey({ columns: [table.memberId, table.projectId] }),
  index("console_member_projects_project_idx").on(table.projectId),
])

/** The stored access of a member: each linked app with its section limits. Empty fields when the member has no row. */
export interface MemberAppRow {
  apps?: Record<string, string[] | null> | null
  writeEveryApp?: boolean | null
}

/** The policy of a person in a team. `projectIds` `null` is every app, and `projectSections` `null` is no section limit. */
export interface MemberAppPolicy {
  access: ConsoleMemberAccess
  projectIds: string[] | null
  projectSections: ConsoleProjectSections | null
  /** The person only reads: a plain member without a row. */
  readOnly: boolean
}

/** `true` when the roles are exactly `member`, the only roles that an app list limits. */
export function isPlainMember(roles: readonly string[]): boolean {
  return roles.length === 1 && roles[0] === "member"
}

/** The policy of a person with these roles and this stored row. Owners and admins always write every app. */
export function memberPolicyFor(roles: readonly string[], row: MemberAppRow | null | undefined): MemberAppPolicy {
  if (!isPlainMember(roles) || row?.writeEveryApp) return { access: "write", projectIds: null, projectSections: null, readOnly: false }
  if (!row?.apps) return { access: "read", projectIds: null, projectSections: null, readOnly: true }
  const limited = Object.entries(row.apps).flatMap(([id, sections]) => sections ? [[id, sections] as const] : [])
  return { access: "apps", projectIds: Object.keys(row.apps).sort(), projectSections: limited.length ? Object.fromEntries(limited) : null, readOnly: false }
}

/** The section limits of the apps in `projectIds`, each list without repeats. `null` when no app in the list has limits. */
export function projectSectionsIn(sections: Readonly<ConsoleProjectSections> | null | undefined, projectIds: readonly string[] | null): ConsoleProjectSections | null {
  if (!sections || !projectIds) return null
  const allowed = new Set(projectIds)
  const kept = Object.entries(sections).filter(([id]) => allowed.has(id)).map<[string, string[]]>(([id, list]) => [id, [...new Set(list)]])
  return kept.length ? Object.fromEntries(kept) : null
}

/**
 * What a section list of one app gives in `section`: `"write"`, `"read"`, or `undefined` for nothing. No list is no
 * limit, so it gives `"write"`. A list with both `<section>` and `<section>:read` only reads.
 */
export function sectionModeIn(sections: readonly string[] | null | undefined, section: string): "read" | "write" | undefined {
  if (!sections) return "write"
  if (sections.includes(`${section}${readOnlySectionSuffix}`)) return "read"
  return sections.includes(section) ? "write" : undefined
}

/** What a person gives in `section` of one app: the mode of its section list, and only `"read"` for a read-only person. */
export function memberSectionMode(policy: { readOnly?: boolean, projectSections?: Readonly<ConsoleProjectSections> | null }, projectId: string, section: string): "read" | "write" | undefined {
  const mode = sectionModeIn(policy.projectSections?.[projectId], section)
  return mode && policy.readOnly ? "read" : mode
}

/** The apps that both lists allow. `null` in a list is every app. */
export function bothProjectLists(first: readonly string[] | null, second: readonly string[] | null): string[] | null {
  if (!first || !second) return first ? [...first] : second ? [...second] : null
  const allowed = new Set(second)
  return first.filter(id => allowed.has(id))
}

/**
 * SQL for the links of a row as `{ [app id]: sections }`, or `null` when the joined row does not exist. The comparison of
 * the two tables is a nested expression, because Drizzle drops the table name of a top-level column in a query of one table.
 */
export function linkedApps(owner: SQLiteColumn, links: typeof consoleMemberProjects | typeof consoleInvitationProjects, linkOwner: SQLiteColumn): SQL<MemberAppRow["apps"]> {
  return sql`case when ${owner} is not null then (select json_group_object(${links.projectId}, json(${links.sections})) from ${links} where ${eq(linkOwner, owner)}) end`
    .mapWith(value => z.record(z.string(), z.array(z.string()).nullable()).parse(JSON.parse(String(value))))
}

/** The columns that {@link memberPolicyFor} reads, for a query that joins `console_member_apps`. */
export const memberAppColumns = { apps: linkedApps(consoleMemberApps.memberId, consoleMemberProjects, consoleMemberProjects.memberId), writeEveryApp: consoleMemberApps.writeEveryApp }

/** The policy of a person in a team, or `undefined` when they are no member. */
export async function memberAppPolicy(db: ConsoleDatabase, teamId: string, userId: string): Promise<MemberAppPolicy | undefined> {
  const [row] = await db.select({ role: member.role, ...memberAppColumns }).from(member)
    .leftJoin(consoleMemberApps, eq(consoleMemberApps.memberId, member.id))
    .where(and(eq(member.organizationId, teamId), eq(member.userId, userId))).limit(1)
  return row && memberPolicyFor(row.role.split(",").map(role => role.trim()), row)
}

/** The app list of a person in a team: `null` for every app, also when they are no member. */
export async function memberAppIds(db: ConsoleDatabase, teamId: string, userId: string): Promise<string[] | null> {
  return (await memberAppPolicy(db, teamId, userId))?.projectIds ?? null
}

/**
 * SQL for the link rows of a `member` or `invitation`: its id, each listed app of its team, and the section limits of
 * that app. An id that is no app of the team gives no row. The list is one parameter, because D1 takes at most 100.
 */
export function projectLinks(owner: typeof invitation | typeof member, where: SQL | undefined, projectIds: readonly string[], projectSections?: Readonly<ConsoleProjectSections> | null): SQL {
  const sections = projectSectionsIn(projectSections, projectIds)
  const apps = JSON.stringify(Object.fromEntries(projectIds.map(id => [id, sections?.[id] ?? null])))
  return sql`select ${owner.id}, ${consoleProjects.id}, json_each.value from ${owner}
    join ${consoleProjects} on ${eq(consoleProjects.teamId, owner.organizationId)}
    join json_each(${apps}) on json_each.key = ${consoleProjects.id} where ${where}`
}

/**
 * Store the access of a person in a team. A list of apps keeps the section limits of its apps. `"read"` removes the row,
 * so the person reads every app. `"write"` writes every app.
 */
export async function setMemberApps(db: BatchConsoleDatabase, memberId: string, projectIds: readonly string[] | "read" | "write", projectSections?: Readonly<ConsoleProjectSections> | null): Promise<void> {
  const remove = db.delete(consoleMemberApps).where(eq(consoleMemberApps.memberId, memberId))
  if (projectIds === "read") {
    await remove
    return
  }
  const writeEveryApp = projectIds === "write" ? true : null
  await db.batch([
    remove,
    db.insert(consoleMemberApps).values({ memberId, writeEveryApp }),
    db.insert(consoleMemberProjects).select(projectLinks(member, eq(member.id, memberId), projectIds === "write" ? [] : projectIds, projectSections)),
  ])
}

/** SQL that is true when the `member` row of the query may reach the project. */
export function memberReaches(projectId: SQLWrapper | string): SQL {
  return sql`(trim(${member.role}) <> 'member'
    or not exists (select 1 from ${consoleMemberApps} where ${eq(consoleMemberApps.memberId, member.id)} and ${consoleMemberApps.writeEveryApp} is not 1)
    or exists (select 1 from ${consoleMemberProjects} where ${eq(consoleMemberProjects.memberId, member.id)} and ${consoleMemberProjects.projectId} = ${projectId}))`
}

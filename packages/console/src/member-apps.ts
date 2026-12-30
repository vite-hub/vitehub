/*
 * The apps that a member of a team may reach, and whether they may change them. A team member with no row reads every
 * app and every section of the team and changes nothing. A row with `write_every_app` writes every app of the team, also
 * apps linked later. Another row limits the member to the apps in `project_ids`, and an empty list is no app. The row
 * counts only while the roles of the person are exactly `member`: owners and admins always write every app, so a
 * limited person never manages the team. A new app is not in any list, so a limited member does not see it until an
 * owner or admin adds it.
 * `project_sections` limits the Console sections of the member in some apps of the list, by app id. It only takes
 * sections away inside what each app gives, and an app without an entry keeps the app's sections. Only apps in the list
 * keep an entry: removing an app from the list, or the list itself, removes its sections.
 * This module does not check who may change a list; the `members.update` operation does.
 */
import { and, eq, inArray, sql } from "drizzle-orm"
import { integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

import { readOnlySectionSuffix } from "@vite-hub/internal/operations"
import { authSqliteSchema } from "vite-hub/auth/schema"

import type { ConsoleMemberAccess, ConsoleProjectSections } from "@vite-hub/internal/console-operations"
import type { SQL, SQLWrapper } from "drizzle-orm"
import type { ConsoleDatabase } from "./projects.ts"

const { member } = authSqliteSchema

/**
 * One row for each member of a team who reaches only some apps of the team, or who writes every app. A row with
 * `writeEveryApp` keeps an empty `projectIds`, so a Console that does not know the column gives that member no app.
 * `writeEveryApp` counts only while `projectIds` is empty, so an app list that such a Console writes keeps its meaning.
 */
export const consoleMemberApps = sqliteTable("console_member_apps", {
  memberId: text("member_id").notNull().references(() => member.id, { onDelete: "cascade" }),
  projectIds: text("project_ids", { mode: "json" }).$type<string[]>().notNull(),
  projectSections: text("project_sections", { mode: "json" }).$type<ConsoleProjectSections>(),
  writeEveryApp: integer("write_every_app", { mode: "boolean" }),
}, table => [primaryKey({ columns: [table.memberId] })])

/** The stored row of a member, or empty fields when the member has no row. */
export interface MemberAppRow {
  projectIds?: string[] | null
  projectSections?: ConsoleProjectSections | null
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
  if (!isPlainMember(roles) || (row?.writeEveryApp && !row.projectIds?.length)) return { access: "write", projectIds: null, projectSections: null, readOnly: false }
  if (!row?.projectIds) return { access: "read", projectIds: null, projectSections: null, readOnly: true }
  return { access: "apps", projectIds: row.projectIds, projectSections: projectSectionsIn(row.projectSections, row.projectIds), readOnly: false }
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

/** The columns of the member row that {@link memberPolicyFor} reads, for a query that joins `console_member_apps`. */
export const memberAppColumns = { projectIds: consoleMemberApps.projectIds, projectSections: consoleMemberApps.projectSections, writeEveryApp: consoleMemberApps.writeEveryApp }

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
 * Store the access of a person in a team. A list of apps keeps the section limits of its apps. `"read"` removes the row,
 * so the person reads every app. `"write"` writes every app.
 */
export async function setMemberApps(db: ConsoleDatabase, memberId: string, projectIds: readonly string[] | "read" | "write", projectSections?: Readonly<ConsoleProjectSections> | null): Promise<void> {
  if (projectIds === "read") {
    await db.delete(consoleMemberApps).where(eq(consoleMemberApps.memberId, memberId))
    return
  }
  const ids = projectIds === "write" ? [] : [...new Set(projectIds)]
  const values = { memberId, projectIds: ids, projectSections: projectIds === "write" ? null : projectSectionsIn(projectSections, ids), writeEveryApp: projectIds === "write" ? true : null }
  await db.insert(consoleMemberApps).values(values).onConflictDoUpdate({ target: consoleMemberApps.memberId, set: { projectIds: values.projectIds, projectSections: values.projectSections, writeEveryApp: values.writeEveryApp } })
}

/**
 * Take a project and its section limits out of every app list of a team. A list that becomes empty stays, so its
 * member reaches no app.
 */
export async function removeMemberApp(db: ConsoleDatabase, teamId: string, projectId: string): Promise<void> {
  const listed = sql`exists (select 1 from json_each(${consoleMemberApps.projectIds}) where value = ${projectId})`
  const members = db.select({ id: member.id }).from(member).where(eq(member.organizationId, teamId))
  await db.update(consoleMemberApps)
    .set({
      projectIds: sql`(select json_group_array(value) from json_each(${consoleMemberApps.projectIds}) where value <> ${projectId})`,
      projectSections: sql`nullif(json_remove(${consoleMemberApps.projectSections}, '$.' || json_quote(${projectId})), '{}')`,
    })
    .where(and(inArray(consoleMemberApps.memberId, members), listed))
}

/** SQL that is true when the `member` row of the query may reach the project. */
export function memberReaches(projectId: SQLWrapper | string): SQL {
  const owner = eq(consoleMemberApps.memberId, member.id)
  return sql`(trim(${member.role}) <> 'member'
    or not exists (select 1 from ${consoleMemberApps} where ${owner} and (coalesce(${consoleMemberApps.writeEveryApp}, 0) = 0 or json_array_length(${consoleMemberApps.projectIds}) > 0))
    or exists (select 1 from ${consoleMemberApps}, json_each(${consoleMemberApps.projectIds}) where ${owner} and json_each.value = ${projectId}))`
}

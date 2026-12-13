/*
 * The apps that a member of a team may reach. A team member with no row reaches every app of the team. A row limits
 * the member to the apps in `project_ids`, and an empty list is no app. The row counts only while the roles of the
 * person are exactly `member`: owners and admins always reach every app, so a limited person never manages the team.
 * A new app is not in any list, so a limited member does not see it until an owner or admin adds it.
 * `project_sections` limits the Console sections of the member in some apps of the list, by app id. It only takes
 * sections away inside what each app gives, and an app without an entry keeps the app's sections. Only apps in the list
 * keep an entry: removing an app from the list, or the list itself, removes its sections.
 * This module does not check who may change a list; the `members.update` operation does.
 */
import { and, eq, inArray, sql } from "drizzle-orm"
import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"

import { readOnlySectionSuffix } from "@vite-hub/internal/operations"
import { authSqliteSchema } from "vite-hub/auth/schema"

import type { ConsoleProjectSections } from "@vite-hub/internal/console-operations"
import type { SQL, SQLWrapper } from "drizzle-orm"
import type { ConsoleDatabase } from "./projects.ts"

const { member } = authSqliteSchema

/** One row for each member of a team who reaches only some apps of the team. */
export const consoleMemberApps = sqliteTable("console_member_apps", {
  memberId: text("member_id").notNull().references(() => member.id, { onDelete: "cascade" }),
  projectIds: text("project_ids", { mode: "json" }).$type<string[]>().notNull(),
  projectSections: text("project_sections", { mode: "json" }).$type<ConsoleProjectSections>(),
}, table => [primaryKey({ columns: [table.memberId] })])

/** `true` when the roles are exactly `member`, the only roles that an app list limits. */
export function isPlainMember(roles: readonly string[]): boolean {
  return roles.length === 1 && roles[0] === "member"
}

/** The app list that applies to a person with these roles and this stored list. `null` is every app. */
export function memberAppsFor(roles: readonly string[], projectIds: string[] | null | undefined): string[] | null {
  return isPlainMember(roles) ? projectIds ?? null : null
}

/** The section limits of the apps in `projectIds`, each list without repeats. `null` when no app in the list has limits. */
export function projectSectionsIn(sections: Readonly<ConsoleProjectSections> | null | undefined, projectIds: readonly string[] | null): ConsoleProjectSections | null {
  if (!sections || !projectIds) return null
  const kept = Object.entries(sections).filter(([id]) => projectIds.includes(id)).map<[string, string[]]>(([id, list]) => [id, [...new Set(list)]])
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

/** The section limits that apply to a person with these roles and this stored row. `null` is no limit. */
export function memberSectionsFor(roles: readonly string[], projectIds: string[] | null | undefined, sections: ConsoleProjectSections | null | undefined): ConsoleProjectSections | null {
  return projectSectionsIn(sections, memberAppsFor(roles, projectIds))
}

/** The apps that both lists allow. `null` in a list is every app. */
export function bothProjectLists(first: readonly string[] | null, second: readonly string[] | null): string[] | null {
  if (!first || !second) return first ? [...first] : second ? [...second] : null
  return first.filter(id => second.includes(id))
}

/** The app list and section limits of a person in a team: `null` for every app and no limit, also when they are no member. */
export async function memberAppPolicy(db: ConsoleDatabase, teamId: string, userId: string): Promise<{ projectIds: string[] | null, projectSections: ConsoleProjectSections | null }> {
  const [row] = await db.select({ role: member.role, projectIds: consoleMemberApps.projectIds, projectSections: consoleMemberApps.projectSections }).from(member)
    .leftJoin(consoleMemberApps, eq(consoleMemberApps.memberId, member.id))
    .where(and(eq(member.organizationId, teamId), eq(member.userId, userId))).limit(1)
  if (!row) return { projectIds: null, projectSections: null }
  const roles = row.role.split(",").map(role => role.trim())
  return { projectIds: memberAppsFor(roles, row.projectIds), projectSections: memberSectionsFor(roles, row.projectIds, row.projectSections) }
}

/** The app list of a person in a team: `null` for every app, also when they are no member. */
export async function memberAppIds(db: ConsoleDatabase, teamId: string, userId: string): Promise<string[] | null> {
  return (await memberAppPolicy(db, teamId, userId)).projectIds
}

/**
 * Store the app list of a person in a team, with the section limits of its apps. `null` removes the list and its
 * limits, so the person reaches every app again with the sections that each app gives.
 */
export async function setMemberApps(db: ConsoleDatabase, memberId: string, projectIds: readonly string[] | null, projectSections?: Readonly<ConsoleProjectSections> | null): Promise<void> {
  if (!projectIds) {
    await db.delete(consoleMemberApps).where(eq(consoleMemberApps.memberId, memberId))
    return
  }
  const ids = [...new Set(projectIds)]
  const values = { memberId, projectIds: ids, projectSections: projectSectionsIn(projectSections, ids) }
  await db.insert(consoleMemberApps).values(values).onConflictDoUpdate({ target: consoleMemberApps.memberId, set: { projectIds: values.projectIds, projectSections: values.projectSections } })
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
    or not exists (select 1 from ${consoleMemberApps} where ${owner})
    or exists (select 1 from ${consoleMemberApps}, json_each(${consoleMemberApps.projectIds}) where ${owner} and json_each.value = ${projectId}))`
}

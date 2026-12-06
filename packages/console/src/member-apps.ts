/*
 * The apps that a member of a team may reach. A team member with no row reaches every app of the team. A row limits
 * the member to the apps in `project_ids`, and an empty list is no app. The row counts only while the roles of the
 * person are exactly `member`: owners and admins always reach every app, so a limited person never manages the team.
 * A new app is not in any list, so a limited member does not see it until an owner or admin adds it.
 * This module does not check who may change a list; the `members.update` operation does.
 */
import { and, eq, sql } from "drizzle-orm"
import { primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"

import type { SQL, SQLWrapper } from "drizzle-orm"
import type { ConsoleDatabase } from "./projects.ts"

const { member } = authSqliteSchema

/** One row for each member of a team who reaches only some apps of the team. */
export const consoleMemberApps = sqliteTable("console_member_apps", {
  teamId: text("team_id").notNull().references(() => authSqliteSchema.organization.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => authSqliteSchema.user.id, { onDelete: "cascade" }),
  projectIds: text("project_ids", { mode: "json" }).$type<string[]>().notNull(),
}, table => [primaryKey({ columns: [table.teamId, table.userId] })])

/** `true` when the roles are exactly `member`, the only roles that an app list limits. */
export function isPlainMember(roles: readonly string[]): boolean {
  return roles.length === 1 && roles[0] === "member"
}

/** The app list that applies to a person with these roles and this stored list. `null` is every app. */
export function memberAppsFor(roles: readonly string[], projectIds: string[] | null | undefined): string[] | null {
  return isPlainMember(roles) ? projectIds ?? null : null
}

/** The apps that both lists allow. `null` in a list is every app. */
export function bothProjectLists(first: readonly string[] | null, second: readonly string[] | null): string[] | null {
  if (!first || !second) return first ? [...first] : second ? [...second] : null
  return first.filter(id => second.includes(id))
}

/** The app list of a person in a team: `null` for every app, also when they are no member. */
export async function memberAppIds(db: ConsoleDatabase, teamId: string, userId: string): Promise<string[] | null> {
  const [row] = await db.select({ role: member.role, projectIds: consoleMemberApps.projectIds }).from(member)
    .leftJoin(consoleMemberApps, and(eq(consoleMemberApps.teamId, member.organizationId), eq(consoleMemberApps.userId, member.userId)))
    .where(and(eq(member.organizationId, teamId), eq(member.userId, userId))).limit(1)
  return row ? memberAppsFor(row.role.split(",").map(role => role.trim()), row.projectIds) : null
}

/** Store the app list of a person in a team. `null` removes the list, so the person reaches every app again. */
export async function setMemberApps(db: ConsoleDatabase, teamId: string, userId: string, projectIds: readonly string[] | null): Promise<void> {
  const owner = and(eq(consoleMemberApps.teamId, teamId), eq(consoleMemberApps.userId, userId))
  if (!projectIds) {
    await db.delete(consoleMemberApps).where(owner)
    return
  }
  const values = { teamId, userId, projectIds: [...new Set(projectIds)] }
  await db.insert(consoleMemberApps).values(values).onConflictDoUpdate({ target: [consoleMemberApps.teamId, consoleMemberApps.userId], set: { projectIds: values.projectIds } })
}

/** Take a project out of every app list of a team. A list that becomes empty stays, so its member reaches no app. */
export async function removeMemberApp(db: ConsoleDatabase, teamId: string, projectId: string): Promise<void> {
  const listed = sql`exists (select 1 from json_each(${consoleMemberApps.projectIds}) where value = ${projectId})`
  await db.update(consoleMemberApps)
    .set({ projectIds: sql`(select json_group_array(value) from json_each(${consoleMemberApps.projectIds}) where value <> ${projectId})` })
    .where(and(eq(consoleMemberApps.teamId, teamId), listed))
}

/** SQL that is true when the `member` row of the query may reach the project. */
export function memberReaches(projectId: SQLWrapper | string): SQL {
  const owner = sql`${consoleMemberApps.teamId} = ${member.organizationId} and ${consoleMemberApps.userId} = ${member.userId}`
  return sql`(trim(${member.role}) <> 'member'
    or not exists (select 1 from ${consoleMemberApps} where ${owner})
    or exists (select 1 from ${consoleMemberApps}, json_each(${consoleMemberApps.projectIds}) where ${owner} and json_each.value = ${projectId}))`
}

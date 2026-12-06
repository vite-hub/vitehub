/**
 * The team writes of the Console account operations: make, change, delete, and leave a team. A team is a Better Auth
 * organization, and these functions write the same `organization` and `member` rows as its endpoints, with the rules of
 * the Console: any person makes a team and becomes its `owner`, owners and admins change it, only an owner deletes it,
 * and the last owner cannot leave it. A team that still has linked apps is not deleted, because the database deletes
 * the apps of a team with it, and the personal team of a person is neither deleted nor given another slug, because its
 * slug is how the Console finds it. Deleting a team keeps the account-wide keys of its members: each moves to another
 * team of its owner, and only keys made for that team alone go with it. Each function returns a `TeamWriteProblem` instead of throwing for a refused call.
 */
import { and, asc, count, eq, exists, ne, not, notExists, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"

import { personalTeam } from "./accounts.ts"
import { consoleApiKeys } from "./api-keys.ts"
import { consoleMemberApps } from "./member-apps.ts"
import { consoleProjects } from "./projects.ts"

import type { ConsoleDatabase } from "./projects.ts"
import type { SQL, SQLWrapper } from "drizzle-orm"
import type { RuntimeDrizzleDatabase } from "@vite-hub/database"

const { member, organization, session } = authSqliteSchema
const personalPrefix = personalTeam("").slug
type TeamDatabase = ConsoleDatabase & Pick<RuntimeDrizzleDatabase<Record<string, never>>, "batch">

export interface TeamWriteProblem {
  status: number
  code: string
  message: string
  fix?: string
}

export interface TeamRow {
  id: string
  name: string
  slug: string
}

const slugTaken: TeamWriteProblem = { status: 409, code: "CONSOLE_TEAM_SLUG_TAKEN", message: "Another team uses this slug.", fix: "Choose another slug, or leave it out to get one from the name." }

const personalTeamProblem = (message: string): TeamWriteProblem => ({ status: 409, code: "CONSOLE_TEAM_PERSONAL", message, fix: "Make a new team for shared work. A personal team stays with its person." })

async function isPersonalTeam(db: ConsoleDatabase, teamId: string): Promise<boolean> {
  const [found] = await db.select({ slug: organization.slug }).from(organization).where(eq(organization.id, teamId)).limit(1)
  return found?.slug.startsWith(personalPrefix) === true
}

function slugOf(name: string): string {
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32).replace(/-$/, "") || "team"}-${crypto.randomUUID().slice(0, 6)}`
  return slug.startsWith(personalPrefix) ? `team-${slug}` : slug
}

async function slugIsTaken(db: ConsoleDatabase, slug: string, except?: string): Promise<boolean> {
  const [found] = await db.select({ id: organization.id }).from(organization).where(and(eq(organization.slug, slug), except ? ne(organization.id, except) : undefined)).limit(1)
  return found !== undefined
}

export async function createConsoleTeam(db: ConsoleDatabase, userId: string, input: { name: string, slug?: string, logoUrl?: string }): Promise<TeamRow | TeamWriteProblem> {
  const name = input.name.trim()
  if (!name) return { status: 400, code: "CONSOLE_REQUEST_INVALID", message: "Enter a team name." }
  const slug = input.slug ?? slugOf(name)
  if (await slugIsTaken(db, slug)) return slugTaken
  const id = crypto.randomUUID()
  const createdAt = new Date()
  await db.insert(organization).values({ id, name, slug, logo: input.logoUrl ?? null, createdAt })
  await db.insert(member).values({ id: crypto.randomUUID(), organizationId: id, userId, role: "owner", createdAt })
  return { id, name, slug }
}

export async function updateConsoleTeam(db: ConsoleDatabase, teamId: string, input: { name?: string, slug?: string, logoUrl?: string | null }): Promise<TeamRow | TeamWriteProblem> {
  const name = input.name?.trim()
  if (name === "") return { status: 400, code: "CONSOLE_REQUEST_INVALID", message: "Enter a team name." }
  if (name === undefined && input.slug === undefined && input.logoUrl === undefined) return { status: 400, code: "CONSOLE_REQUEST_INVALID", message: "Pass name, slug, or logoUrl." }
  if (input.slug !== undefined && await isPersonalTeam(db, teamId)) return personalTeamProblem("The slug of a personal team cannot change, because the Console finds the team by it.")
  if (input.slug !== undefined && await slugIsTaken(db, input.slug, teamId)) return slugTaken
  const [updated] = await db.update(organization)
    .set({ ...(name === undefined ? {} : { name }), ...(input.slug === undefined ? {} : { slug: input.slug }), ...(input.logoUrl === undefined ? {} : { logo: input.logoUrl }) })
    .where(eq(organization.id, teamId))
    .returning({ id: organization.id, name: organization.name, slug: organization.slug })
  return updated ?? { status: 404, code: "CONSOLE_TEAM_REQUIRED", message: "Choose a team that you are a member of." }
}

function nextTeam(db: ConsoleDatabase, userId: SQLWrapper, teamId: string, personalOnly = false) {
  return db.select({ id: member.organizationId }).from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.userId, userId), ne(member.organizationId, teamId), personalOnly ? eq(organization.slug, sql`${personalPrefix} || lower(${userId})`) : undefined))
    .orderBy(asc(member.createdAt), asc(member.organizationId))
    .limit(1)
}

const teamFields = { id: organization.id, name: organization.name, slug: organization.slug }
const teamMissing: TeamWriteProblem = { status: 404, code: "CONSOLE_TEAM_REQUIRED", message: "Choose a team that you are a member of." }

export async function deleteConsoleTeam(db: TeamDatabase, teamId: string): Promise<TeamRow | TeamWriteProblem> {
  const linkedApps = db.select({ id: consoleProjects.id }).from(consoleProjects).where(eq(consoleProjects.teamId, teamId))
  const canDelete = and(eq(organization.id, teamId), not(sql`${organization.slug} glob ${`${personalPrefix}*`}`), notExists(linkedApps))
  const eligible = exists(db.select({ id: organization.id }).from(organization).where(canDelete))
  const keyTeam = nextTeam(db, consoleApiKeys.userId, teamId)
  const personalKeyTeam = nextTeam(db, consoleApiKeys.userId, teamId, true)
  const [, , [deleted]] = await db.batch([
    db.update(consoleApiKeys).set({ teamId: sql`coalesce((${personalKeyTeam}), (${keyTeam}))` })
      .where(and(eq(consoleApiKeys.teamId, teamId), eq(consoleApiKeys.accountWide, true), eligible, exists(keyTeam))),
    db.update(session).set({ activeOrganizationId: sql`(${nextTeam(db, session.userId, teamId)})` })
      .where(and(eq(session.activeOrganizationId, teamId), eligible)),
    db.delete(organization).where(canDelete).returning(teamFields),
  ])
  if (deleted) return deleted
  const [linked] = await db.select({ total: count() }).from(consoleProjects).where(eq(consoleProjects.teamId, teamId))
  if (linked && linked.total > 0) {
    return { status: 409, code: "CONSOLE_TEAM_HAS_APPS", message: `The team still has ${linked.total} linked ${linked.total === 1 ? "app" : "apps"}. Deleting the team would delete them, with their keys and hosted comments.`, fix: "Unlink each app first, with `vitehub apps unlink` or the unlink_app tool." }
  }
  if (await isPersonalTeam(db, teamId)) return personalTeamProblem("A personal team cannot be deleted.")
  return teamMissing
}

const hasOwnerRole = (role: SQLWrapper): SQL => sql`exists (select 1 from json_each('[' || replace(json_quote(${role}), ',', '","') || ']') where trim(value, char(9, 10, 11, 12, 13, 32)) = 'owner')`

export async function leaveConsoleTeam(db: TeamDatabase, teamId: string, userId: string): Promise<TeamRow | TeamWriteProblem> {
  const other = alias(member, "other_member")
  const otherOwner = db.select({ id: other.id }).from(other)
    .where(and(eq(other.organizationId, teamId), ne(other.userId, userId), hasOwnerRole(other.role)))
  const membership = and(eq(member.organizationId, teamId), eq(member.userId, userId))
  const own = db.select({ id: member.id }).from(member).where(membership)
  const [[left], , [team], [stillMember]] = await db.batch([
    db.delete(member).where(and(membership, or(not(hasOwnerRole(member.role)), exists(otherOwner)))).returning({ id: member.id }),
    db.update(session).set({ activeOrganizationId: sql`(${nextTeam(db, session.userId, teamId)})` })
      .where(and(eq(session.userId, userId), eq(session.activeOrganizationId, teamId), notExists(own))),
    db.select(teamFields).from(organization).where(eq(organization.id, teamId)).limit(1),
    own.limit(1),
    db.delete(consoleMemberApps).where(and(eq(consoleMemberApps.teamId, teamId), eq(consoleMemberApps.userId, userId), notExists(own))),
  ])
  if (stillMember) {
    return { status: 409, code: "CONSOLE_TEAM_LAST_OWNER", message: "You are the last owner of this team, so you cannot leave it.", fix: "Make another member an owner first, or delete the team." }
  }
  return left && team ? team : teamMissing
}

export function isTeamWriteProblem(value: TeamRow | TeamWriteProblem): value is TeamWriteProblem {
  return "code" in value
}

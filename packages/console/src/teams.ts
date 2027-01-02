/**
 * The team writes of the Console account operations: make, change, archive, restore, delete, and leave a team. A team is a Better Auth
 * organization, and these functions write the same `organization` and `member` rows as its endpoints, with the rules of
 * the Console: any person makes a team and becomes its `owner`, owners and admins change it, only an owner archives or
 * deletes it, and the last owner cannot leave it. Archiving moves a team to Trash: it keeps its rows and its slug, and
 * no person sees it until an owner or admin restores it. A team that still has linked apps outside Trash is not
 * archived, and only a team in Trash is deleted, with the apps in its Trash. The personal team of a person is neither
 * archived nor given another slug, because its slug is how the Console finds it. Deleting a team keeps the account-wide keys of its members: each moves to another
 * team of its owner, and only keys made for that team alone go with it. Each function returns a `TeamWriteProblem` instead of throwing for a refused call.
 */
import { and, asc, count, desc, eq, exists, ne, not, notExists, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"

import { personalTeam } from "./accounts.ts"
import { consoleErrorDiagnostics } from "./error-diagnostics.ts"
import { consoleApiKeys } from "./api-keys.ts"
import { consoleArchivedTeams, teamInTrash, teamNotInTrash } from "./archived-teams.ts"
import { consoleProjects, projectNotInTrash } from "./project-table.ts"

import type { ConsoleDatabase } from "./projects.ts"
import type { SQL, SQLWrapper } from "drizzle-orm"
import type { RuntimeDrizzleDatabase } from "@vite-hub/database"

const { member, organization, session, user } = authSqliteSchema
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

const slugInTrash: TeamWriteProblem = { status: 409, code: "CONSOLE_TEAM_SLUG_IN_TRASH", message: consoleErrorDiagnostics.CONSOLE_TEAM_SLUG_IN_TRASH().why, fix: consoleErrorDiagnostics.CONSOLE_TEAM_SLUG_IN_TRASH().fix }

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

async function slugProblem(db: ConsoleDatabase, slug: string, except?: string): Promise<TeamWriteProblem | undefined> {
  const [found] = await db.select({ inTrash: sql<boolean>`${teamInTrash(organization.id)}`.mapWith(Boolean) }).from(organization).where(and(eq(organization.slug, slug), except ? ne(organization.id, except) : undefined)).limit(1)
  if (!found) return undefined
  return found.inTrash ? slugInTrash : slugTaken
}

export async function createConsoleTeam(db: ConsoleDatabase, userId: string, input: { name: string, slug?: string, logoUrl?: string }): Promise<TeamRow | TeamWriteProblem> {
  const name = input.name.trim()
  if (!name) return { status: 400, code: "CONSOLE_REQUEST_INVALID", message: "Enter a team name." }
  const slug = input.slug ?? slugOf(name)
  const taken = await slugProblem(db, slug)
  if (taken) return taken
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
  const taken = input.slug === undefined ? undefined : await slugProblem(db, input.slug, teamId)
  if (taken) return taken
  const [updated] = await db.update(organization)
    .set({ ...(name === undefined ? {} : { name }), ...(input.slug === undefined ? {} : { slug: input.slug }), ...(input.logoUrl === undefined ? {} : { logo: input.logoUrl }) })
    .where(eq(organization.id, teamId))
    .returning({ id: organization.id, name: organization.name, slug: organization.slug })
  return updated ?? { status: 404, code: "CONSOLE_TEAM_REQUIRED", message: "Choose a team that you are a member of." }
}

function nextTeam(db: ConsoleDatabase, userId: SQLWrapper, teamId: string, personalOnly = false) {
  return db.select({ id: member.organizationId }).from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.userId, userId), ne(member.organizationId, teamId), teamNotInTrash(member.organizationId), personalOnly ? eq(organization.slug, sql`${personalPrefix} || lower(${userId})`) : undefined))
    .orderBy(asc(member.createdAt), asc(member.organizationId))
    .limit(1)
}

const teamFields = { id: organization.id, name: organization.name, slug: organization.slug }
const teamMissing: TeamWriteProblem = { status: 404, code: "CONSOLE_TEAM_REQUIRED", message: "Choose a team that you are a member of." }

const isPersonal = sql`${organization.slug} glob ${`${personalPrefix}*`}`

export async function archiveConsoleTeam(db: TeamDatabase, teamId: string, userId: string): Promise<TeamRow | TeamWriteProblem> {
  const linkedApps = db.select({ id: consoleProjects.id }).from(consoleProjects).where(and(eq(consoleProjects.teamId, teamId), projectNotInTrash))
  const canArchive = and(eq(organization.id, teamId), not(isPersonal), notExists(linkedApps), teamNotInTrash(organization.id))
  const eligible = exists(db.select({ id: organization.id }).from(organization).where(canArchive))
  const keyTeam = nextTeam(db, consoleApiKeys.userId, teamId)
  const personalKeyTeam = nextTeam(db, consoleApiKeys.userId, teamId, true)
  const [, , [archived]] = await db.batch([
    db.update(session).set({ activeOrganizationId: sql`(${nextTeam(db, session.userId, teamId)})` })
      .where(and(eq(session.activeOrganizationId, teamId), eligible)),
    db.update(consoleApiKeys).set({ teamId: sql`coalesce((${personalKeyTeam}), (${keyTeam}))` })
      .where(and(eq(consoleApiKeys.teamId, teamId), eq(consoleApiKeys.accountWide, true), eligible, exists(keyTeam))),
    db.insert(consoleArchivedTeams)
      .select(db.select({ teamId: organization.id, archivedAt: sql<number>`${Date.now()}`.as("archived_at"), archivedBy: sql<string>`${userId}`.as("archived_by") }).from(organization).where(canArchive))
      .returning({ id: consoleArchivedTeams.teamId }),
  ])
  const [team] = await db.select(teamFields).from(organization).where(eq(organization.id, teamId)).limit(1)
  if (archived && team) return team
  const [linked] = await db.select({ total: count() }).from(consoleProjects).where(and(eq(consoleProjects.teamId, teamId), projectNotInTrash))
  if (linked && linked.total > 0) {
    return { status: 409, code: "CONSOLE_TEAM_HAS_APPS", message: `The team still has ${linked.total} linked ${linked.total === 1 ? "app" : "apps"}. A team in Trash has no app that people can open.`, fix: "Move each app to Trash first, with `vitehub apps archive` or the archive_app tool." }
  }
  if (await isPersonalTeam(db, teamId)) return personalTeamProblem("A personal team cannot be moved to Trash.")
  return teamMissing
}

/** A team in Trash, with the roles of the person in it and the person who moved it there. */
export interface ArchivedTeam extends TeamRow {
  roles: string[]
  archivedAt: number
  archivedBy: { id: string, name: string | null }
}

/** The teams in Trash that the person is a member of, the newest in Trash first. */
export async function listArchivedTeams(db: ConsoleDatabase, userId: string): Promise<ArchivedTeam[]> {
  const rows = await db.select({ ...teamFields, role: member.role, archivedAt: consoleArchivedTeams.archivedAt, archivedBy: consoleArchivedTeams.archivedBy, archiver: user.name }).from(consoleArchivedTeams)
    .innerJoin(organization, eq(organization.id, consoleArchivedTeams.teamId))
    .innerJoin(member, and(eq(member.organizationId, organization.id), eq(member.userId, userId)))
    .leftJoin(user, eq(user.id, consoleArchivedTeams.archivedBy))
    .orderBy(desc(consoleArchivedTeams.archivedAt), asc(organization.id))
  return rows.map(({ archivedAt, archivedBy, archiver, id, name, role, slug }) => ({ archivedAt, archivedBy: { id: archivedBy, name: archiver }, id, name, roles: String(role).split(",").map(part => part.trim()), slug }))
}

export async function restoreConsoleTeam(db: ConsoleDatabase, teamId: string): Promise<TeamRow | TeamWriteProblem> {
  const [restored] = await db.delete(consoleArchivedTeams).where(eq(consoleArchivedTeams.teamId, teamId)).returning({ id: consoleArchivedTeams.teamId })
  const [team] = restored ? await db.select(teamFields).from(organization).where(eq(organization.id, teamId)).limit(1) : []
  return team ?? teamMissing
}

export async function purgeConsoleTeam(db: TeamDatabase, teamId: string): Promise<TeamRow | TeamWriteProblem> {
  const canDelete = and(eq(organization.id, teamId), teamInTrash(organization.id))
  const eligible = exists(db.select({ id: organization.id }).from(organization).where(canDelete))
  const keyTeam = nextTeam(db, consoleApiKeys.userId, teamId)
  const personalKeyTeam = nextTeam(db, consoleApiKeys.userId, teamId, true)
  const [, [deleted]] = await db.batch([
    db.update(consoleApiKeys).set({ teamId: sql`coalesce((${personalKeyTeam}), (${keyTeam}))` })
      .where(and(eq(consoleApiKeys.teamId, teamId), eq(consoleApiKeys.accountWide, true), eligible, exists(keyTeam))),
    db.delete(organization).where(canDelete).returning(teamFields),
  ])
  return deleted ?? teamMissing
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
  ])
  if (stillMember) {
    return { status: 409, code: "CONSOLE_TEAM_LAST_OWNER", message: "You are the last owner of this team, so you cannot leave it.", fix: "Make another member an owner first, or move the team to Trash." }
  }
  return left && team ? team : teamMissing
}

export function isTeamWriteProblem(value: TeamRow | TeamWriteProblem): value is TeamWriteProblem {
  return "code" in value
}

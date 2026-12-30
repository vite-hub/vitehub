import { and, asc, desc, eq, isNotNull, isNull, ne, not, sql } from "drizzle-orm"
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

import { createConsoleKeyPair } from "@vite-hub/internal/console-signature"
import { authSqliteSchema } from "vite-hub/auth/schema"

import { consoleApiKeys, consoleDeviceCodes } from "./api-keys.ts"
import { consoleArchivedTeams } from "./archived-teams.ts"
import { consoleInvitationApps } from "./invitation-apps.ts"
import { consoleMemberApps, memberReaches, removeMemberApp } from "./member-apps.ts"
import { openProjectKey, sealProjectKey } from "./token-box.ts"

import type { ConsoleSigningKey } from "@vite-hub/internal/console-signature"
import type { RuntimeDrizzleDatabase } from "@vite-hub/database"

import type { AnyRelations } from "drizzle-orm"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"

/**
 * One row for each linked project. A project belongs to one team, the Better Auth organization in `team_id`. Each link
 * has its own Ed25519 key pair: `key_sealed` is the private key, encrypted with `VITEHUB_CONSOLE_SECRET`, and
 * `public_key` is the value that the project keeps, so the Console can show it again. A row with `archived_at` is in
 * Trash: no read returns it and no call reaches it until someone restores it, and it still holds its URL in the team.
 */
export const consoleProjects = sqliteTable("console_projects", {
  id: text("id").primaryKey(),
  teamId: text("team_id").notNull().references(() => authSqliteSchema.organization.id, { onDelete: "cascade" }),
  url: text("url").notNull(),
  label: text("label"),
  keySealed: text("key_sealed").notNull(),
  publicKey: text("public_key").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: integer("created_at").notNull(),
  archivedAt: integer("archived_at"),
  archivedBy: text("archived_by"),
}, table => [
  index("console_projects_team_idx").on(table.teamId),
  uniqueIndex("console_projects_team_url_uidx").on(table.teamId, table.url),
  index("console_projects_public_key_idx").on(table.publicKey),
  index("console_projects_url_idx").on(table.url),
])

/**
 * The MCP connections of a person. They belong to the person, not to a project. `sealed` is the whole connection, with
 * its tokens, encrypted with `VITEHUB_CONSOLE_SECRET`. Deleting the person deletes them.
 */
export const consoleMcpConnections = sqliteTable("console_mcp_connections", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => authSqliteSchema.user.id, { onDelete: "cascade" }),
  sealed: text("sealed").notNull(),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
}, table => [index("console_mcp_connections_owner_idx").on(table.userId)])

/**
 * The OAuth clients that the Console registered with authorization servers, one for each server, callback, and MCP
 * endpoint. `id` is a SHA-256 hash of those three, and `sealed` is the registration, encrypted like a connection.
 */
export const consoleMcpClients = sqliteTable("console_mcp_clients", {
  id: text("id").primaryKey(),
  sealed: text("sealed").notNull(),
  createdAt: integer("created_at").notNull(),
})

/** The tables of the Console, for `defineDatabase({ schema })`. `deviceCode` is the key that Better Auth looks up. */
export const consoleSchema = { consoleProjects, consoleApiKeys, deviceCode: consoleDeviceCodes, consoleMcpConnections, consoleMcpClients, consoleMemberApps, consoleInvitationApps, consoleArchivedTeams }

/** A Drizzle SQLite Database: libSQL, D1, or the Database of a ViteHub app. */
export type ConsoleDatabase = SQLiteAsyncDatabase<"async", unknown, AnyRelations>
type BatchConsoleDatabase = ConsoleDatabase & Pick<RuntimeDrizzleDatabase<Record<string, never>>, "batch">

interface ConsoleProjectDetails {
  id: string
  teamId: string
  url: string
  label: string | null
  createdBy: string
  createdAt: number
}

/** A project as the Console sees it. A site registered for Hosted Comments has no signing key. */
export type ConsoleProject = ConsoleProjectDetails & ({ publicKey: string, keyVariable: string } | { publicKey: null, keyVariable: null })

export type LinkedConsoleProject = ConsoleProjectDetails & { publicKey: string, keyVariable: string }
/** A project in Trash, with the person who moved it there. `name` is `null` when the person has no account now. */
export type ArchivedConsoleProject = ConsoleProject & { archivedAt: number, archivedBy: { id: string, name: string | null } }

type ProjectInput = Pick<ConsoleProjectDetails, "url" | "createdBy"> & { label?: string }

/** The key name of a project: `CONSOLE_` and the first 8 hex digits of its id. The app reads `VITEHUB_CONSOLE_KEY_<name>`. */
export function projectKeyName(id: string): string {
  return `CONSOLE_${id.replace(/[^0-9a-f]/gi, "").slice(0, 8).toUpperCase()}`
}

function toProject(row: typeof consoleProjects.$inferSelect): ConsoleProject {
  return row.publicKey ? linkedProject(row) : { ...projectDetails(row), publicKey: null, keyVariable: null }
}

function linkedProject(row: typeof consoleProjects.$inferSelect): LinkedConsoleProject {
  return { ...projectDetails(row), publicKey: row.publicKey, keyVariable: `VITEHUB_CONSOLE_KEY_${projectKeyName(row.id)}` }
}

function projectDetails({ id, teamId, url, label, createdBy, createdAt }: typeof consoleProjects.$inferSelect): ConsoleProjectDetails {
  return { id, teamId, url, label, createdBy, createdAt }
}

/** True for a project that is not in Trash. */
export const projectNotInTrash = isNull(consoleProjects.archivedAt)

/** The linked projects of a team, the oldest first. Listing needs no secret: it never opens a private key. */
export async function listConsoleProjects(db: ConsoleDatabase, teamId: string): Promise<ConsoleProject[]> {
  return (await db.select().from(consoleProjects).where(and(eq(consoleProjects.teamId, teamId), projectNotInTrash)).orderBy(asc(consoleProjects.createdAt), asc(consoleProjects.id))).map(toProject)
}

function projectMembership(userId: string) {
  const { member } = authSqliteSchema
  return and(eq(member.organizationId, consoleProjects.teamId), eq(member.userId, userId), memberReaches(consoleProjects.id))
}

/** The one team through which the person can open this link. An app id can distinguish links to the same URL. */
export async function consoleProjectTeam(db: ConsoleDatabase, userId: string, url: string, app: string | null, appOnly: boolean): Promise<string | null> {
  const matches = await db.select({ teamId: consoleProjects.teamId }).from(consoleProjects)
    .innerJoin(authSqliteSchema.member, projectMembership(userId))
    .where(and(eq(consoleProjects.url, url), projectNotInTrash, app ? eq(consoleProjects.id, app) : undefined, appOnly ? ne(consoleProjects.publicKey, "") : undefined)).limit(2)
  return matches.length === 1 ? matches[0]!.teamId : null
}

/** A linked project in any team that the person is a member of and may reach, whatever team the session has open. */
export async function memberConsoleProject(db: ConsoleDatabase, userId: string, id: string): Promise<ConsoleProject | undefined> {
  const [row] = await db.select({ project: consoleProjects }).from(consoleProjects)
    .innerJoin(authSqliteSchema.member, projectMembership(userId))
    .where(and(eq(consoleProjects.id, id), projectNotInTrash)).limit(1)
  return row ? toProject(row.project) : undefined
}

/** The linked projects of one team. Each method sees only the projects of that team. */
export interface ConsoleProjectStore {
  list(): Promise<ConsoleProject[]>
  get(id: string): Promise<ConsoleProject | undefined>
  /** Link a project with a new key pair. Returns `undefined` when the team already linked the URL, also for a project in Trash. */
  create(input: ProjectInput): Promise<LinkedConsoleProject | undefined>
  registerSite(input: ProjectInput): Promise<ConsoleProject | undefined>
  /** Change the label of a project. An empty label removes it. Returns `undefined` when the team has no such project. */
  rename(id: string, label: string | null): Promise<ConsoleProject | undefined>
  /** The project and its signing key, or `undefined` when there is no such project or the secret cannot open its key. */
  target(id: string): Promise<{ project: LinkedConsoleProject, key: ConsoleSigningKey } | undefined>
  /** Move a project to Trash. It keeps its key pair, its hosted comments, and its place in app lists and API keys. */
  archive(id: string, by: string): Promise<ConsoleProject | undefined>
  /** The projects of the team in Trash, the newest in Trash first. */
  archived(): Promise<ArchivedConsoleProject[]>
  /** Take a project out of Trash. */
  restore(id: string): Promise<ConsoleProject | undefined>
  /** Delete a project in Trash for good, with its key pair and hosted comments. */
  purge(id: string): Promise<boolean>
}

/**
 * The store of an API key that names projects: it lists and opens only those, and it links no new project. `null` is a
 * key for every project of the team, which gets the store as it is.
 */
export function scopeConsoleProjectStore(store: ConsoleProjectStore, projectIds: readonly string[] | null): ConsoleProjectStore {
  if (!projectIds) return store
  const allowed = new Set(projectIds)
  return {
    list: async () => (await store.list()).filter(project => allowed.has(project.id)),
    get: async id => allowed.has(id) ? store.get(id) : undefined,
    create: async () => undefined,
    registerSite: async () => undefined,
    rename: async (id, label) => allowed.has(id) ? store.rename(id, label) : undefined,
    target: async id => allowed.has(id) ? store.target(id) : undefined,
    archive: async (id, by) => allowed.has(id) ? store.archive(id, by) : undefined,
    archived: async () => (await store.archived()).filter(project => allowed.has(project.id)),
    restore: async id => allowed.has(id) ? store.restore(id) : undefined,
    purge: async id => allowed.has(id) && store.purge(id),
  }
}

export function createConsoleProjectStore(database: ConsoleDatabase | (() => ConsoleDatabase), secret: string, teamId: string): ConsoleProjectStore {
  const db = typeof database === "function" ? database : () => database
  const inTeam = eq(consoleProjects.teamId, teamId)
  const live = (id: string) => and(inTeam, eq(consoleProjects.id, id), projectNotInTrash)
  const inTrash = (id: string) => and(inTeam, eq(consoleProjects.id, id), isNotNull(consoleProjects.archivedAt))
  const row = async (id: string) => (await db().select().from(consoleProjects).where(live(id)).limit(1))[0]
  const details = ({ createdBy, label, url }: ProjectInput): ConsoleProjectDetails => ({
    id: crypto.randomUUID(), teamId, url, label: label?.trim() || null, createdBy, createdAt: Date.now(),
  })
  const insert = async (values: typeof consoleProjects.$inferInsert) =>
    (await db().insert(consoleProjects).values(values).onConflictDoNothing({ target: [consoleProjects.teamId, consoleProjects.url] }).returning())[0]
  return {
    list: () => listConsoleProjects(db(), teamId),
    async get(id) {
      const found = await row(id)
      return found ? toProject(found) : undefined
    },
    async create(input) {
      const project = details(input)
      const pair = await createConsoleKeyPair()
      const created = await insert({
        ...project,
        keySealed: await sealProjectKey(secret, project.id, pair.privateKey),
        publicKey: pair.publicKey,
      })
      return created ? linkedProject(created) : undefined
    },
    async registerSite(input) {
      const created = await insert({ ...details(input), keySealed: "", publicKey: "" })
      return created ? toProject(created) : undefined
    },
    async rename(id, label) {
      const [renamed] = await db().update(consoleProjects).set({ label: label?.trim() || null }).where(live(id)).returning()
      return renamed ? toProject(renamed) : undefined
    },
    async target(id) {
      const found = await row(id)
      if (!found?.publicKey) return undefined
      const privateKey = await openProjectKey(secret, found.id, found.keySealed)
      return privateKey ? { project: linkedProject(found), key: { name: projectKeyName(found.id), privateKey } } : undefined
    },
    async archive(id, by) {
      const [archived] = await db().update(consoleProjects).set({ archivedAt: Date.now(), archivedBy: by }).where(live(id)).returning()
      return archived ? toProject(archived) : undefined
    },
    async archived() {
      const { user } = authSqliteSchema
      const rows = await db().select({ project: consoleProjects, name: user.name }).from(consoleProjects)
        .leftJoin(user, eq(user.id, consoleProjects.archivedBy))
        .where(and(inTeam, isNotNull(consoleProjects.archivedAt)))
        .orderBy(desc(consoleProjects.archivedAt), asc(consoleProjects.id))
      return rows.map(({ name, project }) => ({ ...toProject(project), archivedAt: project.archivedAt ?? 0, archivedBy: { id: project.archivedBy ?? "", name } }))
    },
    async restore(id) {
      const [restored] = await db().update(consoleProjects).set({ archivedAt: null, archivedBy: null }).where(inTrash(id)).returning()
      return restored ? toProject(restored) : undefined
    },
    async purge(id) {
      const removed = await db().delete(consoleProjects).where(inTrash(id)).returning({ id: consoleProjects.id })
      if (removed.length) await removeMemberApp(db(), teamId, id)
      return removed.length > 0
    },
  }
}

/** What `moveConsoleProject()` did to the keys of the old team. */
export interface ConsoleProjectMove {
  project: ConsoleProject
  /** The API keys of the old team that only named this project, which the move deleted. */
  revokedKeys: number
}

/**
 * Move a project to another team. It keeps its id, key pair, and hosted comments. The API keys of the old team lose the
 * project from `project_ids`, and a key left with no project is deleted, because an empty list means every project. The
 * app lists of the old team's members lose the project too, and a list left empty stays, so its member reaches no app.
 * Returns `"exists"` when the new team linked the same URL, `"in-trash"` when that link is in its Trash, and `undefined`
 * when the old team has no such project.
 */
export async function moveConsoleProject(db: BatchConsoleDatabase, id: string, fromTeamId: string, toTeamId: string): Promise<ConsoleProjectMove | "exists" | "in-trash" | undefined> {
  const [found] = await db.select().from(consoleProjects).where(and(eq(consoleProjects.teamId, fromTeamId), eq(consoleProjects.id, id), projectNotInTrash)).limit(1)
  if (!found) return undefined
  const [taken] = await db.select({ archivedAt: consoleProjects.archivedAt }).from(consoleProjects).where(and(eq(consoleProjects.teamId, toTeamId), eq(consoleProjects.url, found.url))).limit(1)
  if (taken) return taken.archivedAt === null ? "exists" : "in-trash"
  const [moved] = await db.update(consoleProjects).set({ teamId: toTeamId }).where(and(eq(consoleProjects.teamId, fromTeamId), eq(consoleProjects.id, id))).returning()
  if (!moved) return undefined
  const scoped = and(eq(consoleApiKeys.teamId, fromTeamId), isNotNull(consoleApiKeys.projectIds))
  const listed = sql`exists (select 1 from json_each(${consoleApiKeys.projectIds}) where value = ${id})`
  const hasOther = sql`exists (select 1 from json_each(${consoleApiKeys.projectIds}) where value <> ${id})`
  const [revoked] = await db.batch([
    db.delete(consoleApiKeys).where(and(scoped, listed, not(hasOther))).returning({ id: consoleApiKeys.id }),
    db.update(consoleApiKeys)
      .set({ projectIds: sql`(select json_group_array(value) from json_each(${consoleApiKeys.projectIds}) where value <> ${id})` })
      .where(and(scoped, listed, hasOther)),
  ])
  await removeMemberApp(db, fromTeamId, id)
  return { project: toProject(moved), revokedKeys: revoked.length }
}

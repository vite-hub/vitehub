/*
 * Stores an invitation's app policy. All acceptance paths create the membership, copy its policy,
 * and consume the invitation in one SQLite batch. No membership is visible without its policy.
 */
import { APIError, createAuthEndpoint, createAuthMiddleware, getOAuthState, sessionMiddleware } from "better-auth/api"
import { organization as organizationPlugin } from "better-auth/plugins"
import { and, eq, exists, gt, notExists, sql } from "drizzle-orm"
import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { z } from "zod"

import { defaultTeamId, defaultTeamInvitation, isPasskeyEmail } from "./accounts.ts"
import { teamNotInTrash } from "./archived-teams.ts"
import { consoleMemberApps, consoleMemberProjects, linkedApps, memberAppColumns, projectLinks } from "./member-apps.ts"
import { consoleProjects } from "./project-table.ts"
import { readConsoleRuntimeEnv } from "./runtime-env.ts"

import type { ConsoleProjectSections } from "@vite-hub/internal/console-operations"
import type { BatchConsoleDatabase } from "./projects.ts"
import type { BetterAuthPlugin } from "better-auth"

const { invitation, member, organization, session, user } = authSqliteSchema
const membershipLimit = 100

/** One row for each invitation that gives only some apps of its team, or write access to every app. See `consoleMemberApps`. */
export const consoleInvitationApps = sqliteTable("console_invitation_apps", {
  invitationId: text("invitation_id").primaryKey().references(() => invitation.id, { onDelete: "cascade" }),
  writeEveryApp: integer("write_every_app", { mode: "boolean" }),
})

/** One row for each app that a limited invitation gives. See `consoleMemberProjects`. */
export const consoleInvitationProjects = sqliteTable("console_invitation_projects", {
  invitationId: text("invitation_id").notNull().references(() => consoleInvitationApps.invitationId, { onDelete: "cascade" }),
  projectId: text("project_id").notNull().references(() => consoleProjects.id, { onDelete: "cascade" }),
  sections: text("sections", { mode: "json" }).$type<string[]>(),
}, table => [
  primaryKey({ columns: [table.invitationId, table.projectId] }),
  index("console_invitation_projects_project_idx").on(table.projectId),
])

/** The stored access of an invitation, for a query that joins `console_invitation_apps`. */
export const invitationAppColumns = { apps: linkedApps(consoleInvitationApps.invitationId, consoleInvitationProjects, consoleInvitationProjects.invitationId), writeEveryApp: consoleInvitationApps.writeEveryApp }

/**
 * Prepare the policy writes for the same batch as the invitation write. Section limits stay only for apps in the list.
 * `"read"` leaves no row, so the new member reads every app, and `"write"` writes every app.
 */
export function writeInvitationApps(db: BatchConsoleDatabase, invitationId: string, projectIds: readonly string[] | "read" | "write", projectSections?: Readonly<ConsoleProjectSections> | null) {
  const pending = and(eq(invitation.id, invitationId), eq(invitation.status, "pending"))
  const remove = db.delete(consoleInvitationApps).where(and(eq(consoleInvitationApps.invitationId, invitationId), exists(db.select({ id: invitation.id }).from(invitation).where(pending))))
  if (projectIds === "read") return [remove]
  const writeEveryApp = projectIds === "write" ? true : null
  return [
    remove,
    db.insert(consoleInvitationApps).select(db.select({ invitationId: invitation.id, writeEveryApp: sql<boolean | null>`${writeEveryApp}`.as("write_every_app") }).from(invitation).where(pending)),
    db.insert(consoleInvitationProjects).select(projectLinks(invitation, pending, projectIds === "write" ? [] : projectIds, projectSections)),
  ]
}

const notFound = { status: 404, code: "CONSOLE_INVITATION_NOT_FOUND", message: "There is no pending invitation with this id, or it expired.", fix: "Ask a team owner or admin to resend it." } as const
const wrongRecipient = { status: 403, code: "CONSOLE_INVITATION_RECIPIENT", message: "This invitation was sent to another email address than the one of your Console account.", fix: "Sign in with the invited email, or ask for a new invitation." } as const

/** Accept a pending invitation and return the policy written to the new membership. */
export async function acceptConsoleInvitation(db: BatchConsoleDatabase, invitationId: string, userId: string, target?: { sessionId: string, defaultTeamId?: string }) {
  const [person] = await db.select({ email: user.email, name: user.name }).from(user).where(eq(user.id, userId))
  const now = new Date()
  const pending = and(eq(invitation.id, invitationId), eq(invitation.status, "pending"), gt(invitation.expiresAt, now), teamNotInTrash(invitation.organizationId),
    target?.defaultTeamId ? eq(invitation.organizationId, target.defaultTeamId) : undefined)
  const [found] = await db.select({ invitation, team: { id: organization.id, name: organization.name } }).from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId)).where(pending)
  if (!found) return { error: notFound }
  if (!person || isPasskeyEmail(person.email) || found.invitation.email.toLowerCase() !== person.email.toLowerCase()) return { error: wrongRecipient }

  const teamId = found.team.id
  const existing = db.select({ id: member.id }).from(member).where(and(eq(member.organizationId, teamId), eq(member.userId, userId))).limit(1)
  const full = db.select({ id: member.id }).from(member).where(eq(member.organizationId, teamId)).limit(1).offset(membershipLimit - 1)
  const recipient = db.select({ id: user.id }).from(user).where(and(
    eq(user.id, userId), eq(user.email, person.email), sql`lower(${user.email}) = lower(${invitation.email})`,
    target?.defaultTeamId ? eq(user.emailVerified, true) : undefined,
  ))
  const memberId = crypto.randomUUID()
  const created = db.select({ id: member.id }).from(member).where(eq(member.id, memberId))
  const join = db.insert(member).select(sql`select ${memberId}, ${invitation.organizationId}, ${userId}, coalesce(${invitation.role}, 'member'), ${now.getTime()}
    from ${invitation} where ${and(pending, eq(invitation.organizationId, teamId), exists(recipient), notExists(existing), notExists(full))}`).returning()
  const policy = db.insert(consoleMemberApps).select(db.select({ memberId: sql<string>`${memberId}`.as("member_id"), writeEveryApp: consoleInvitationApps.writeEveryApp })
    .from(consoleInvitationApps).innerJoin(invitation, eq(invitation.id, consoleInvitationApps.invitationId))
    .where(and(eq(invitation.id, invitationId), sql`trim(coalesce(${invitation.role}, 'member')) = 'member'`, exists(created))))
  const limited = db.select({ id: consoleMemberApps.memberId }).from(consoleMemberApps).where(eq(consoleMemberApps.memberId, memberId))
  const links = db.insert(consoleMemberProjects).select(db.select({ memberId: sql<string>`${memberId}`.as("member_id"), projectId: consoleInvitationProjects.projectId, sections: consoleInvitationProjects.sections })
    .from(consoleInvitationProjects).where(and(eq(consoleInvitationProjects.invitationId, invitationId), exists(limited))))
  const claim = db.update(invitation).set({ status: "accepted" }).where(and(pending, exists(created))).returning()
  const stored = db.select(memberAppColumns).from(consoleMemberApps).where(eq(consoleMemberApps.memberId, memberId))
  const statements = [join, policy, links, claim, stored] as const
  const [[joined], , , [accepted], [apps]] = await (target ? db.batch([...statements,
    db.update(session).set({ activeOrganizationId: teamId, updatedAt: now }).where(and(eq(session.id, target.sessionId), eq(session.userId, userId), exists(created))),
  ]) : db.batch([...statements]))
  if (joined && accepted) return { apps, invitation: accepted, member: joined, person, team: found.team }
  if ((await existing).length) return { error: { status: 409, code: "CONSOLE_INVITATION_MEMBER", message: `You are already a member of ${found.team.name}.` } as const }
  if ((await full).length) return { error: { status: 403, code: "CONSOLE_TEAM_FULL", message: `${found.team.name} has ${membershipLimit} members.` } as const }
  return { error: notFound }
}

/** Keep the standard organization routes, with atomic invitation acceptance on the Console route. */
export function consoleOrganization(options: { database: () => BatchConsoleDatabase }): BetterAuthPlugin {
  const plugin = organizationPlugin({ creatorRole: "owner" })
  return {
    ...plugin,
    hooks: { after: [{
      matcher: ctx => ctx.path?.startsWith("/callback/") || ctx.path === "/passkey/verify-authentication",
      handler: createAuthMiddleware(async (ctx) => {
        const current = ctx.context.newSession
        if (!current || readConsoleRuntimeEnv("VITEHUB_CONSOLE_AUTO_ACCEPT_INVITES") !== "true") return
        const teamId = defaultTeamId()
        if (!teamId || current.session.activeOrganizationId === teamId) return
        if (ctx.headers?.get("x-vitehub-invitation") === "1") return
        const destination = (await getOAuthState())?.callbackURL
        if (destination && URL.parse(destination, ctx.context.baseURL)?.pathname.startsWith("/invite/")) return
        const db = options.database()
        const [invite] = await defaultTeamInvitation(db, teamId, current.user)
        if (invite) await acceptConsoleInvitation(db, invite.id, current.user.id, { sessionId: current.session.id, defaultTeamId: teamId })
      }),
    }] },
    endpoints: {
      ...plugin.endpoints,
      acceptInvitation: createAuthEndpoint("/organization/accept-invitation", {
        method: "POST",
        body: z.object({ invitationId: z.string() }),
        requireHeaders: true,
        use: [sessionMiddleware],
      }, async (ctx) => {
        const { session, user } = ctx.context.session
        const result = await acceptConsoleInvitation(options.database(), ctx.body.invitationId, user.id, { sessionId: session.id })
        if (result.error) {
          const { status, code, message } = result.error
          throw new APIError(status, { code, message })
        }
        return ctx.json({ invitation: result.invitation, member: result.member })
      }),
    },
  }
}

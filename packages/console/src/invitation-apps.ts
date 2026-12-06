/*
 * The apps that an invitation gives. An invitation with a row makes its person a member who reaches only the listed
 * apps, and an empty list is no app. Without a row, the person reaches every app of the team. A person accepts through
 * the `invitations.accept` operation or through Better Auth's `/organization/accept-invitation` endpoint, which the
 * page uses. Both write the app list of the person with `applyInvitationApps` before the membership exists, so the
 * new member never reaches more apps than the invitation gives, and a list from an earlier membership never stays.
 */
import { and, eq, exists, gt, notExists, sql } from "drizzle-orm"
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api"
import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"

import { isRecord } from "@vite-hub/internal/object"

import { isPlainMember, setMemberApps } from "./member-apps.ts"

import type { BetterAuthPlugin } from "better-auth"
import type { ConsoleDatabase } from "./projects.ts"

const { invitation, member, user } = authSqliteSchema

/** One row for each invitation that gives only some apps of its team. */
export const consoleInvitationApps = sqliteTable("console_invitation_apps", {
  invitationId: text("invitation_id").primaryKey().references(() => invitation.id, { onDelete: "cascade" }),
  projectIds: text("project_ids", { mode: "json" }).$type<string[]>().notNull(),
})

/** Store the app list of an invitation. `null` removes the list, so the invitation gives every app. */
export async function setInvitationApps(db: ConsoleDatabase, invitationId: string, projectIds: readonly string[] | null): Promise<void> {
  if (!projectIds) {
    await db.delete(consoleInvitationApps).where(eq(consoleInvitationApps.invitationId, invitationId))
    return
  }
  const values = { invitationId, projectIds: [...new Set(projectIds)] }
  await db.insert(consoleInvitationApps).values(values).onConflictDoUpdate({ target: consoleInvitationApps.invitationId, set: { projectIds: values.projectIds } })
}

/**
 * Write the app list of the invitation as the list of the person in its team. It does this only when the invitation
 * is pending, has not expired, was sent to the email of the person, and the person is not a member of the team yet.
 * Otherwise the accept call fails, and the list of a present member must not change.
 */
export async function applyInvitationApps(db: ConsoleDatabase, invitationId: string, userId: string): Promise<void> {
  const recipient = db.select({ id: user.id }).from(user).where(and(eq(user.id, userId), sql`lower(${user.email}) = lower(${invitation.email})`))
  const joined = db.select({ id: member.id }).from(member).where(and(eq(member.organizationId, invitation.organizationId), eq(member.userId, userId)))
  const [found] = await db.select({ projectIds: consoleInvitationApps.projectIds, role: invitation.role, teamId: invitation.organizationId }).from(invitation)
    .leftJoin(consoleInvitationApps, eq(consoleInvitationApps.invitationId, invitation.id))
    .where(and(eq(invitation.id, invitationId), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()), exists(recipient), notExists(joined)))
    .limit(1)
  if (!found) return
  const plain = isPlainMember((found.role ?? "member").split(",").map(role => role.trim()))
  await setMemberApps(db, found.teamId, userId, plain ? found.projectIds : null)
}

/** Apply the app list of an invitation when the page accepts it through Better Auth's endpoint. */
export function applyInvitationAppsOnAccept(options: { database: () => ConsoleDatabase }): BetterAuthPlugin {
  return {
    id: "console-invitation-apps",
    hooks: { before: [{
      matcher: ctx => ctx.path === "/organization/accept-invitation",
      handler: createAuthMiddleware(async (ctx) => {
        const body: unknown = ctx.body
        if (!isRecord(body) || typeof body.invitationId !== "string") return
        const session = await getSessionFromCtx(ctx, { disableRefresh: true })
        if (session) await applyInvitationApps(options.database(), body.invitationId, session.user.id)
      }),
    }] },
  }
}

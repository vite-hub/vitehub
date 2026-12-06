import { and, count, eq, gt, like, notLike, sql } from "drizzle-orm"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { useDatabase } from "vite-hub/database"

import { isPasskeyEmail } from "../../src/accounts.ts"
import { applyInvitationApps, consoleInvitationApps, setInvitationApps } from "../../src/invitation-apps.ts"
import { invitationLogin } from "../../src/invitation-privacy.ts"
import { consoleMemberApps, isPlainMember, memberAppsFor, setMemberApps } from "../../src/member-apps.ts"
import { listConsoleProjects } from "../../src/projects.ts"
import { ConsoleOperationProblem } from "./context.ts"

import type { ConsoleInvitation, ConsoleMemberEntry, ConsoleMyInvitation } from "@vite-hub/internal/console-operations"
import type { ConsoleMember, ConsoleOperationGroup, ConsoleOperationIdentity } from "./context.ts"

const { account, invitation, member, organization, session, user } = authSqliteSchema

const invitationLifetime = 48 * 3_600_000
const invitationLimit = 100
const membershipLimit = 100
const githubLoginPattern = /^[a-z\d](?:[a-z\d-]{0,38})$/iu
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u

const db = () => useDatabase("default").db

function problem(status: number, code: string, message: string, fix?: string): ConsoleOperationProblem {
  return new ConsoleOperationProblem(status, code, message, fix)
}

function rolesOf(value: string): string[] {
  return value.split(",").map(role => role.trim()).filter(Boolean)
}

function manager(caller: ConsoleMember, what: string): { owner: boolean } {
  const owner = caller.roles.includes("owner")
  if (caller.projectIds || !(owner || caller.roles.includes("admin"))) {
    throw problem(403, "CONSOLE_MEMBER_FORBIDDEN", caller.projectIds ? `An API key for some projects cannot ${what}.` : `Only owners and admins of the team ${what}.`)
  }
  return { owner }
}

function requireAccountAccess(identity: ConsoleOperationIdentity, what: string): void {
  if ("key" in identity && !identity.key.accountWide) {
    throw problem(403, "CONSOLE_MEMBER_FORBIDDEN", `An API key that you made in the Console acts only on its own team and cannot ${what}.`, "Run `vitehub login` to get an account-wide key, or use the MCP.")
  }
}

function writer(caller: ConsoleMember, identity: ConsoleOperationIdentity, what: string): { owner: boolean } {
  requireAccountAccess(identity, what)
  return manager(caller, what)
}

function memberEntry(row: { id: string, userId: string, role: string, createdAt: Date, name: string, email: string, projectIds: string[] | null }): ConsoleMemberEntry {
  const projectIds = memberAppsFor(rolesOf(row.role), row.projectIds)
  return { createdAt: row.createdAt.toISOString(), email: isPasskeyEmail(row.email) ? null : row.email, id: row.id, name: row.name, projectIds, role: row.role, userId: row.userId }
}

const memberColumns = { createdAt: member.createdAt, email: user.email, id: member.id, name: user.name, projectIds: consoleMemberApps.projectIds, role: member.role, userId: member.userId }

function memberRows() {
  return db().select(memberColumns).from(member).innerJoin(user, eq(user.id, member.userId))
    .leftJoin(consoleMemberApps, and(eq(consoleMemberApps.teamId, member.organizationId), eq(consoleMemberApps.userId, member.userId)))
}

async function findMember(teamId: string, id: string): Promise<ConsoleMemberEntry> {
  const [row] = await memberRows()
    .where(and(eq(member.organizationId, teamId), eq(member.id, id))).limit(1)
  if (!row) throw problem(404, "CONSOLE_MEMBER_NOT_FOUND", "The team has no member with this id.", "Use an id from list_members.")
  return memberEntry(row)
}

async function requireTeamApps(teamId: string, role: string, projectIds: readonly string[] | null | undefined): Promise<void> {
  if (!projectIds) return
  if (!isPlainMember(rolesOf(role))) {
    throw problem(400, "CONSOLE_MEMBER_APPS_ROLE_INVALID", "Only a member with the role member can be limited to some apps. Owners and admins reach every app.", "Pass role member with projectIds, or omit projectIds.")
  }
  if (!projectIds.length) return
  const known = new Set((await listConsoleProjects(db(), teamId)).map(project => project.id))
  const unknown = projectIds.filter(projectId => !known.has(projectId))
  if (unknown.length) throw problem(400, "CONSOLE_API_KEY_PROJECT_UNKNOWN", `The team has no project ${unknown.join(", ")}.`, "Use ids from list_apps.")
}

async function ownerCount(teamId: string): Promise<number> {
  const rows = await db().select({ role: member.role }).from(member).where(eq(member.organizationId, teamId))
  return rows.filter(row => rolesOf(row.role).includes("owner")).length
}

function inviteeOf(row: { id: string, email: string }): string {
  const login = invitationLogin(row.id)
  return login ? `@${login}` : row.email
}

function invitationEntry(row: { id: string, organizationId: string, email: string, role: string | null, status: string, expiresAt: Date }, projectIds: string[] | null, origin: string): ConsoleInvitation {
  return { invitee: inviteeOf(row), expiresAt: row.expiresAt.toISOString(), id: row.id, link: `${origin}/invite/${encodeURIComponent(row.id)}`, projectIds, role: row.role ?? "member", status: row.status, teamId: row.organizationId }
}

function invitationRows() {
  return db().select({ invitation, projectIds: consoleInvitationApps.projectIds }).from(invitation)
    .leftJoin(consoleInvitationApps, eq(consoleInvitationApps.invitationId, invitation.id))
}

async function findInvitation(teamId: string, id: string, origin: string): Promise<ConsoleInvitation> {
  const [row] = await invitationRows().where(and(eq(invitation.organizationId, teamId), eq(invitation.id, id), eq(invitation.status, "pending"))).limit(1)
  if (!row) throw problem(404, "CONSOLE_INVITATION_NOT_FOUND", "The team has no pending invitation with this id.", "Use an id from list_invitations.")
  return invitationEntry(row.invitation, row.projectIds, origin)
}

function requireOwnerFor(role: string, owner: boolean, what: string): void {
  if (rolesOf(role).includes("owner") && !owner) throw problem(403, "CONSOLE_MEMBER_FORBIDDEN", `Only an owner of the team can ${what}.`)
}

function personId(identity: ConsoleOperationIdentity): string {
  if ("key" in identity) {
    requireAccountAccess(identity, "read or accept invitations")
    if (identity.key.projectIds) throw problem(403, "CONSOLE_MEMBER_FORBIDDEN", "An API key for some projects cannot read or accept invitations.")
    return identity.key.user.id
  }
  return identity.user.id
}

async function ownEmail(userId: string, verifiedOnly = false): Promise<string | undefined> {
  const [row] = await db().select({ email: user.email, verified: user.emailVerified }).from(user).where(eq(user.id, userId)).limit(1)
  return row && (!verifiedOnly || row.verified) && !isPasskeyEmail(row.email) ? row.email.toLowerCase() : undefined
}

async function githubEmail(login: string): Promise<string> {
  const unknown = (): ConsoleOperationProblem => problem(404, "CONSOLE_GITHUB_USER_UNKNOWN", `Nobody with the GitHub login ${login} has signed in to this Console with GitHub.`, "Pass the email of the person as email instead.")
  if (!githubLoginPattern.test(login)) throw problem(400, "CONSOLE_INVITATION_INVALID", `${login} is not a GitHub login.`, "Pass the GitHub login without @, such as octocat, or pass email.")
  const response = await fetch(`https://api.github.com/users/${encodeURIComponent(login)}`, { headers: { "accept": "application/vnd.github+json", "user-agent": "ViteHub Console" } })
    .catch(() => undefined)
  if (response?.status === 404) throw unknown()
  const body: unknown = response?.ok ? await response.json().catch(() => undefined) : undefined
  const id: unknown = body instanceof Object ? Reflect.get(body, "id") : undefined
  if (typeof id !== "number") throw problem(502, "CONSOLE_GITHUB_UNAVAILABLE", `GitHub did not answer for the login ${login}.`, "Try again, or pass the email of the person as email.")
  const [linked] = await db().select({ email: user.email }).from(account).innerJoin(user, eq(user.id, account.userId))
    .where(and(eq(account.providerId, "github"), eq(account.accountId, String(id)))).limit(1)
  if (!linked) throw unknown()
  if (isPasskeyEmail(linked.email)) throw problem(409, "CONSOLE_GITHUB_EMAIL_MISSING", `The Console account of ${login} has no email address.`, "Pass the email of the person as email instead.")
  return linked.email.toLowerCase()
}

async function invitationEmail(input: { email?: string | undefined, github?: string | undefined }): Promise<{ email: string, invitee: string, id: string }> {
  const email = input.email?.trim().toLowerCase()
  const github = input.github?.trim().replace(/^@/u, "")
  if ((email === undefined || email === "") === (github === undefined || github === "")) throw problem(400, "CONSOLE_INVITATION_INVALID", "Pass the email or the GitHub login of the person to invite, not both and not neither.")
  if (email) {
    if (!emailPattern.test(email) || isPasskeyEmail(email)) throw problem(400, "CONSOLE_INVITATION_INVALID", `${email} is not an email address that can accept an invitation.`)
    return { email, id: crypto.randomUUID(), invitee: email }
  }
  const login = (github ?? "").toLowerCase()
  return { email: await githubEmail(login), id: `gh.${login}.${crypto.randomUUID()}`, invitee: `@${login}` }
}

export const membersHandlers: ConsoleOperationGroup<"invitations" | "members"> = {
  "members.list": async (_input, { member: callerOf }) => {
    const { team, teamId } = await callerOf()
    const rows = await memberRows()
      .where(eq(member.organizationId, teamId)).orderBy(member.createdAt, member.id)
    return { members: rows.map(memberEntry), team }
  },
  "members.update": async ({ id, projectIds, role }, { identity, member: callerOf }) => {
    if (role === undefined && projectIds === undefined) throw problem(400, "CONSOLE_REQUEST_INVALID", "Pass role, projectIds, or both.")
    const caller = await callerOf()
    const { owner } = writer(caller, identity, "change roles or apps")
    const target = await findMember(caller.teamId, id)
    const newRole = role ?? target.role
    requireOwnerFor(target.role, owner, "change an owner")
    requireOwnerFor(newRole, owner, "make an owner")
    if (rolesOf(target.role).includes("owner") && !rolesOf(newRole).includes("owner") && await ownerCount(caller.teamId) <= 1) {
      throw problem(400, "CONSOLE_TEAM_OWNER_REQUIRED", "A team keeps one owner, so its last owner cannot change role.", "Make another member an owner first.")
    }
    await requireTeamApps(caller.teamId, newRole, projectIds)
    if (projectIds !== undefined) await setMemberApps(db(), caller.teamId, target.userId, projectIds)
    if (role !== undefined) await db().update(member).set({ role }).where(and(eq(member.organizationId, caller.teamId), eq(member.id, id)))
    if (!isPlainMember(rolesOf(newRole))) await setMemberApps(db(), caller.teamId, target.userId, null)
    return { member: await findMember(caller.teamId, id) }
  },
  "members.remove": async ({ id }, { identity, member: callerOf }) => {
    const caller = await callerOf()
    const { owner } = writer(caller, identity, "remove members")
    const target = await findMember(caller.teamId, id)
    requireOwnerFor(target.role, owner, "remove an owner")
    if (rolesOf(target.role).includes("owner") && await ownerCount(caller.teamId) <= 1) {
      throw problem(400, "CONSOLE_TEAM_OWNER_REQUIRED", "A team keeps one owner, so its last owner cannot be removed.", "Make another member an owner first.")
    }
    await db().delete(member).where(and(eq(member.organizationId, caller.teamId), eq(member.id, id)))
    await setMemberApps(db(), caller.teamId, target.userId, null)
    await db().update(session).set({ activeOrganizationId: null }).where(and(eq(session.userId, target.userId), eq(session.activeOrganizationId, caller.teamId)))
    return { member: target, removed: id }
  },
  "invitations.list": async (_input, { member: callerOf, origin }) => {
    const caller = await callerOf()
    manager(caller, "see invitations")
    const rows = await invitationRows()
      .where(and(eq(invitation.organizationId, caller.teamId), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date())))
      .orderBy(invitation.createdAt)
    return { invitations: rows.map(row => invitationEntry(row.invitation, row.projectIds, origin)), team: caller.team }
  },
  "invitations.create": async (input, { identity, member: callerOf, origin }) => {
    const caller = await callerOf()
    const { owner } = writer(caller, identity, "invite people")
    requireOwnerFor(input.role, owner, "invite an owner")
    const { email, id: invitationId, invitee } = await invitationEmail(input)
    const [existing] = await db().select({ id: member.id }).from(member).innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, caller.teamId), sql`lower(${user.email}) = ${email}`)).limit(1)
    if (existing) throw problem(409, "CONSOLE_INVITATION_MEMBER", `${invitee} is already a member of the team.`)
    const expiresAt = new Date(Date.now() + invitationLifetime)
    const login = invitationLogin(invitationId)
    const addressType = login ? like(invitation.id, `gh.${login}.%`) : notLike(invitation.id, "gh.%")
    const [pending] = await db().select().from(invitation)
      .where(and(eq(invitation.organizationId, caller.teamId), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()), sql`lower(${invitation.email}) = ${email}`, addressType)).limit(1)
    if (pending) {
      requireOwnerFor(pending.role ?? "member", owner, "renew an invitation for an owner")
      await requireTeamApps(caller.teamId, pending.role ?? "member", input.projectIds)
      await db().update(invitation).set({ expiresAt }).where(eq(invitation.id, pending.id))
      if (input.projectIds !== undefined) await setInvitationApps(db(), pending.id, input.projectIds)
      const renewed = await findInvitation(caller.teamId, pending.id, origin)
      return { created: false, invitation: renewed, next: `${invitee} already had a pending invitation. Send them ${renewed.link}. The Console sends no email.` }
    }
    const [{ total = 0 } = {}] = await db().select({ total: count() }).from(invitation).where(and(eq(invitation.organizationId, caller.teamId), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date())))
    if (total >= invitationLimit) throw problem(403, "CONSOLE_INVITATION_LIMIT", `The team has ${invitationLimit} pending invitations.`, "Cancel an invitation first.")
    await requireTeamApps(caller.teamId, input.role, input.projectIds)
    const row = { createdAt: new Date(), email, expiresAt, id: invitationId, inviterId: caller.user.id, organizationId: caller.teamId, role: input.role, status: "pending" }
    await db().insert(invitation).values(row)
    if (input.projectIds) await setInvitationApps(db(), invitationId, input.projectIds)
    const created = await findInvitation(caller.teamId, invitationId, origin)
    return { created: true, invitation: created, next: `Send ${invitee} the link ${created.link}. They sign in with that email and accept. The Console sends no email.` }
  },
  "invitations.resend": async ({ id }, { identity, member: callerOf, origin }) => {
    const caller = await callerOf()
    const { owner } = writer(caller, identity, "resend invitations")
    const found = await findInvitation(caller.teamId, id, origin)
    requireOwnerFor(found.role, owner, "resend an invitation for an owner")
    const expiresAt = new Date(Date.now() + invitationLifetime)
    await db().update(invitation).set({ expiresAt }).where(eq(invitation.id, id))
    const renewed = { ...found, expiresAt: expiresAt.toISOString() }
    return { invitation: renewed, next: `Send ${found.invitee} the link ${renewed.link}. The Console sends no email.` }
  },
  "invitations.cancel": async ({ id }, { identity, member: callerOf, origin }) => {
    const caller = await callerOf()
    writer(caller, identity, "cancel invitations")
    const found = await findInvitation(caller.teamId, id, origin)
    await db().update(invitation).set({ status: "canceled" }).where(eq(invitation.id, id))
    return { canceled: id, invitation: { ...found, status: "canceled" } }
  },
  "invitations.mine": async (_input, { identity, origin }) => {
    const email = await ownEmail(personId(identity), true)
    if (!email) return { invitations: [] }
    const rows = await db().select({ invitation, projectIds: consoleInvitationApps.projectIds, teamName: organization.name }).from(invitation).innerJoin(organization, eq(organization.id, invitation.organizationId))
      .leftJoin(consoleInvitationApps, eq(consoleInvitationApps.invitationId, invitation.id))
      .where(and(sql`lower(${invitation.email}) = ${email}`, eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()))).orderBy(invitation.createdAt)
    return { invitations: rows.map((row): ConsoleMyInvitation => ({ ...invitationEntry(row.invitation, row.projectIds, origin), teamName: row.teamName })) }
  },
  "invitations.accept": async ({ id }, { identity, origin }) => {
    const userId = personId(identity)
    const [found] = await db().select({ invitation, projectIds: consoleInvitationApps.projectIds, team: { id: organization.id, name: organization.name } }).from(invitation).innerJoin(organization, eq(organization.id, invitation.organizationId))
      .leftJoin(consoleInvitationApps, eq(consoleInvitationApps.invitationId, invitation.id))
      .where(and(eq(invitation.id, id), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()))).limit(1)
    if (!found) throw problem(404, "CONSOLE_INVITATION_NOT_FOUND", "There is no pending invitation with this id, or it expired.", "Ask a team owner or admin to resend it.")
    const email = await ownEmail(userId)
    if (!email || found.invitation.email.toLowerCase() !== email) throw problem(403, "CONSOLE_INVITATION_RECIPIENT", "This invitation was sent to another email address than the one of your Console account.", "Sign in with the invited email, or ask for a new invitation.")
    const teamId = found.team.id
    const [already] = await db().select({ id: member.id }).from(member).where(and(eq(member.organizationId, teamId), eq(member.userId, userId))).limit(1)
    if (already) throw problem(409, "CONSOLE_INVITATION_MEMBER", `You are already a member of ${found.team.name}.`)
    const [{ total = 0 } = {}] = await db().select({ total: count() }).from(member).where(eq(member.organizationId, teamId))
    if (total >= membershipLimit) throw problem(403, "CONSOLE_TEAM_FULL", `${found.team.name} has ${membershipLimit} members.`)
    await applyInvitationApps(db(), id, userId)
    await db().update(invitation).set({ status: "accepted" }).where(and(eq(invitation.id, id), eq(invitation.status, "pending")))
    const joined = { createdAt: new Date(), id: crypto.randomUUID(), organizationId: teamId, role: found.invitation.role ?? "member", userId }
    await db().insert(member).values(joined)
    const [self] = await db().select({ email: user.email, name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
    return {
      invitation: { ...invitationEntry(found.invitation, found.projectIds, origin), status: "accepted" },
      member: memberEntry({ ...joined, email: self?.email ?? email, name: self?.name ?? "", projectIds: found.projectIds }),
      team: found.team,
    }
  },
}

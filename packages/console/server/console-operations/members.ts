import { and, count, eq, gt, like, notLike, sql } from "drizzle-orm"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { useAuth } from "vite-hub/auth/server"
import { useDatabase } from "vite-hub/database"

import { githubInvitationEmail, isGitHubInvitationEmail, isPasskeyEmail } from "../../src/accounts.ts"
import { teamNotInTrash } from "../../src/archived-teams.ts"
import { acceptConsoleInvitation, consoleInvitationApps, writeInvitationApps } from "../../src/invitation-apps.ts"
import { invitationLogin } from "../../src/invitation-privacy.ts"
import { consoleMemberApps, isPlainMember, memberAppColumns, memberPolicyFor, setMemberApps } from "../../src/member-apps.ts"
import { listConsoleProjects } from "../../src/projects.ts"
import { ConsoleOperationProblem } from "./context.ts"

import type { ConsoleInvitation, ConsoleMemberEntry, ConsoleMyInvitation, ConsoleProjectSections } from "@vite-hub/internal/console-operations"
import type { MemberAppRow } from "../../src/member-apps.ts"
import type { ConsoleMember, ConsoleOperationGroup, ConsoleOperationIdentity } from "./context.ts"

const { account, invitation, member, organization, session, user } = authSqliteSchema

const invitationLifetime = 48 * 3_600_000
const invitationLimit = 100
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

type AppGrant = readonly string[] | "read" | "write"

function grantOf(input: { access?: "read" | "write" | undefined, projectIds?: string[] | null | undefined }): AppGrant | undefined {
  if (input.access && input.projectIds) throw problem(400, "CONSOLE_MEMBER_ACCESS_INVALID", "Pass access or a list of apps in projectIds, not both.")
  if (input.access) return input.access
  return input.projectIds === undefined ? undefined : input.projectIds ?? "read"
}

function grantIn(entry: { access: ConsoleMemberEntry["access"], projectIds: string[] | null, role: string }): AppGrant {
  if (!isPlainMember(rolesOf(entry.role))) return "read"
  return entry.access === "apps" ? entry.projectIds ?? [] : entry.access
}

function accessFields(role: string, row: MemberAppRow): Pick<ConsoleMemberEntry, "access" | "projectIds" | "projectSections"> {
  const policy = memberPolicyFor(rolesOf(role), row)
  return { access: policy.access, projectIds: policy.projectIds, ...(policy.projectSections ? { projectSections: policy.projectSections } : {}) }
}

function memberEntry(row: { id: string, userId: string, role: string, createdAt: Date, name: string, email: string, image?: string | null } & MemberAppRow): ConsoleMemberEntry {
  return { createdAt: row.createdAt.toISOString(), email: isPasskeyEmail(row.email) ? null : row.email, id: row.id, image: row.image ?? null, name: row.name, ...accessFields(row.role, row), role: row.role, userId: row.userId }
}

const memberColumns = { createdAt: member.createdAt, email: user.email, id: member.id, image: user.image, name: user.name, ...memberAppColumns, role: member.role, userId: member.userId }
const invitationAppColumns = { projectIds: consoleInvitationApps.projectIds, projectSections: consoleInvitationApps.projectSections, writeEveryApp: consoleInvitationApps.writeEveryApp }

function memberRows() {
  return db().select(memberColumns).from(member).innerJoin(user, eq(user.id, member.userId))
    .leftJoin(consoleMemberApps, eq(consoleMemberApps.memberId, member.id))
}

async function findMember(teamId: string, id: string): Promise<ConsoleMemberEntry> {
  const [row] = await memberRows()
    .where(and(eq(member.organizationId, teamId), eq(member.id, id))).limit(1)
  if (!row) throw problem(404, "CONSOLE_MEMBER_NOT_FOUND", "The team has no member with this id.", "Use an id from list_members.")
  return memberEntry(row)
}

async function requireTeamApps(teamId: string, role: string, grant: AppGrant | undefined): Promise<void> {
  if (!grant || grant === "read") return
  if (!isPlainMember(rolesOf(role))) {
    throw problem(400, "CONSOLE_MEMBER_APPS_ROLE_INVALID", "Only a member with the role member can get access write or a list of apps. Owners and admins write every app.", "Pass role member, or omit access and projectIds.")
  }
  if (grant === "write") return
  const projectIds = grant
  if (!projectIds.length) return
  const known = new Set((await listConsoleProjects(db(), teamId)).map(project => project.id))
  const unknown = projectIds.filter(projectId => !known.has(projectId))
  if (unknown.length) throw problem(400, "CONSOLE_API_KEY_PROJECT_UNKNOWN", `The team has no project ${unknown.join(", ")}.`, "Use ids from list_apps.")
}

function requireProjectSections(role: string, grant: AppGrant, sections: ConsoleProjectSections | undefined): void {
  if (!sections || !Object.keys(sections).length) return
  if (!isPlainMember(rolesOf(role))) {
    throw problem(400, "CONSOLE_MEMBER_SECTIONS_ROLE_INVALID", "Only a member with the role member can have section limits. Owners and admins reach every section that an app gives.", "Pass role member, or omit projectSections.")
  }
  if (Object.values(sections).some(list => list.every(id => id === "mcp-client" || id === "mcp-client:read"))) {
    throw problem(400, "CONSOLE_MEMBER_SECTIONS_INVALID", "The MCP client is an account page, not an app section.", "Include at least one section of the linked app.")
  }
  const outside = Object.keys(sections).filter(projectId => typeof grant === "string" || !grant.includes(projectId))
  if (outside.length) {
    throw problem(400, "CONSOLE_MEMBER_SECTIONS_APP_INVALID", `Section limits need each app in projectIds, and ${outside.join(", ")} is not in it.`, "Add the app to projectIds, or take it out of projectSections.")
  }
}

async function ownerCount(teamId: string): Promise<number> {
  const rows = await db().select({ role: member.role }).from(member).where(eq(member.organizationId, teamId))
  return rows.filter(row => rolesOf(row.role).includes("owner")).length
}

function inviteeOf(row: { id: string, email: string }): string {
  const login = invitationLogin(row.id)
  return login ? `@${login}` : row.email
}

function invitationEntry(row: { id: string, organizationId: string, email: string, role: string | null, status: string, expiresAt: Date }, apps: MemberAppRow | undefined, origin: string): ConsoleInvitation {
  const role = row.role ?? "member"
  return { invitee: inviteeOf(row), expiresAt: row.expiresAt.toISOString(), id: row.id, link: `${origin}/invite/${encodeURIComponent(row.id)}`, ...accessFields(role, apps ?? {}), role, status: row.status, teamId: row.organizationId }
}

function invitationRows() {
  return db().select({ invitation, ...invitationAppColumns }).from(invitation)
    .leftJoin(consoleInvitationApps, eq(consoleInvitationApps.invitationId, invitation.id))
}

async function findInvitation(teamId: string, id: string, origin: string): Promise<ConsoleInvitation> {
  const [row] = await invitationRows().where(and(eq(invitation.organizationId, teamId), eq(invitation.id, id), eq(invitation.status, "pending"))).limit(1)
  if (!row) throw problem(404, "CONSOLE_INVITATION_NOT_FOUND", "The team has no pending invitation with this id.", "Use an id from list_invitations.")
  return invitationEntry(row.invitation, row, origin)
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

async function githubEmail(login: string, request: Request): Promise<string> {
  const unknown = (): ConsoleOperationProblem => problem(404, "CONSOLE_GITHUB_USER_UNKNOWN", `GitHub has no user with the login ${login}.`, "Check the login, or pass the email of the person as email instead.")
  if (!githubLoginPattern.test(login)) throw problem(400, "CONSOLE_INVITATION_INVALID", `${login} is not a GitHub login.`, "Pass the GitHub login without @, such as octocat, or pass email.")
  const response = await fetch(`https://api.github.com/users/${encodeURIComponent(login)}`, { headers: { "accept": "application/vnd.github+json", "user-agent": "ViteHub Console" } })
    .catch(() => undefined)
  if (response?.status === 404) throw unknown()
  const body: unknown = response?.ok ? await response.json().catch(() => undefined) : undefined
  const id: unknown = body instanceof Object ? Reflect.get(body, "id") : undefined
  if (typeof id !== "number") throw problem(502, "CONSOLE_GITHUB_UNAVAILABLE", `GitHub did not answer for the login ${login}.`, "Try again, or pass the email of the person as email.")
  const [linked] = await db().select({ email: user.email }).from(account).innerJoin(user, eq(user.id, account.userId))
    .where(and(eq(account.providerId, "github"), eq(account.accountId, String(id)))).limit(1)
  if (!linked) {
    const auth = await useAuth(request).$context
    if (!auth.socialProviders.some(provider => provider.id === "github")) {
      throw problem(409, "CONSOLE_GITHUB_SIGN_IN_UNAVAILABLE", "The Console cannot invite an unlinked GitHub account without GitHub sign-in.", "Configure GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET, or pass the email of the person instead.")
    }
    return githubInvitationEmail(id)
  }
  if (isPasskeyEmail(linked.email)) throw problem(409, "CONSOLE_GITHUB_EMAIL_MISSING", `The Console account of ${login} has no email address.`, "Pass the email of the person as email instead.")
  return linked.email.toLowerCase()
}

function signInHint(invitee: string, email: string): string {
  return isGitHubInvitationEmail(email) ? `They sign in to the Console with the GitHub account ${invitee}, then open the link.` : "They sign in with that email and accept."
}

async function invitationEmail(input: { email?: string | undefined, github?: string | undefined }, request: Request): Promise<{ email: string, invitee: string, id: string }> {
  const email = input.email?.trim().toLowerCase()
  const github = input.github?.trim().replace(/^@/u, "")
  if ((email === undefined || email === "") === (github === undefined || github === "")) throw problem(400, "CONSOLE_INVITATION_INVALID", "Pass the email or the GitHub login of the person to invite, not both and not neither.")
  if (email) {
    if (!emailPattern.test(email) || isPasskeyEmail(email) || isGitHubInvitationEmail(email)) throw problem(400, "CONSOLE_INVITATION_INVALID", `${email} is not an email address that can accept an invitation.`)
    return { email, id: crypto.randomUUID(), invitee: email }
  }
  const login = (github ?? "").toLowerCase()
  return { email: await githubEmail(login, request), id: `gh.${login}.${crypto.randomUUID()}`, invitee: `@${login}` }
}

export const membersHandlers: ConsoleOperationGroup<"invitations" | "members"> = {
  "members.list": async (_input, { member: callerOf }) => {
    const { team, teamId } = await callerOf()
    const rows = await memberRows()
      .where(eq(member.organizationId, teamId)).orderBy(member.createdAt, member.id)
    return { members: rows.map(memberEntry), team }
  },
  "members.update": async ({ access, id, projectIds, projectSections, role }, { identity, member: callerOf }) => {
    if (role === undefined && access === undefined && projectIds === undefined && projectSections === undefined) throw problem(400, "CONSOLE_REQUEST_INVALID", "Pass role, access, projectIds, projectSections, or more than one.")
    const grant = grantOf({ access, projectIds })
    const caller = await callerOf()
    const { owner } = writer(caller, identity, "change roles or apps")
    const target = await findMember(caller.teamId, id)
    const newRole = role ?? target.role
    requireOwnerFor(target.role, owner, "change an owner")
    requireOwnerFor(newRole, owner, "make an owner")
    if (rolesOf(target.role).includes("owner") && !rolesOf(newRole).includes("owner") && await ownerCount(caller.teamId) <= 1) {
      throw problem(400, "CONSOLE_TEAM_OWNER_REQUIRED", "A team keeps one owner, so its last owner cannot change role.", "Make another member an owner first.")
    }
    await requireTeamApps(caller.teamId, newRole, grant)
    const next = grant ?? grantIn(target)
    requireProjectSections(newRole, next, projectSections)
    if (grant !== undefined || projectSections !== undefined) await setMemberApps(db(), id, next, projectSections ?? target.projectSections)
    if (role !== undefined) await db().update(member).set({ role }).where(and(eq(member.organizationId, caller.teamId), eq(member.id, id)))
    if (!isPlainMember(rolesOf(newRole))) await setMemberApps(db(), id, "read")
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
    await db().update(session).set({ activeOrganizationId: null }).where(and(eq(session.userId, target.userId), eq(session.activeOrganizationId, caller.teamId)))
    return { member: target, removed: id }
  },
  "invitations.list": async ({ includeExpired }, { member: callerOf, origin }) => {
    const caller = await callerOf()
    manager(caller, "see invitations")
    const rows = await invitationRows()
      .where(and(eq(invitation.organizationId, caller.teamId), eq(invitation.status, "pending"), includeExpired ? undefined : gt(invitation.expiresAt, new Date())))
      .orderBy(invitation.createdAt)
    return { invitations: rows.map(row => invitationEntry(row.invitation, row, origin)), team: caller.team }
  },
  "invitations.create": async (input, { identity, member: callerOf, origin, request }) => {
    const caller = await callerOf()
    const { owner } = writer(caller, identity, "invite people")
    const grant = grantOf(input)
    requireOwnerFor(input.role, owner, "invite an owner")
    const { email, id: invitationId, invitee } = await invitationEmail(input, request)
    const [existing] = await db().select({ id: member.id }).from(member).innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, caller.teamId), sql`lower(${user.email}) = ${email}`)).limit(1)
    if (existing) throw problem(409, "CONSOLE_INVITATION_MEMBER", `${invitee} is already a member of the team.`)
    const expiresAt = new Date(Date.now() + invitationLifetime)
    const login = invitationLogin(invitationId)
    const addressType = login ? like(invitation.id, `gh.${login}.%`) : notLike(invitation.id, "gh.%")
    const [pending] = await db().select().from(invitation)
      .where(and(eq(invitation.organizationId, caller.teamId), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()), sql`lower(${invitation.email}) = ${email}`, addressType)).limit(1)
    if (pending) {
      const pendingRole = pending.role ?? "member"
      requireOwnerFor(pendingRole, owner, "renew an invitation for an owner")
      await requireTeamApps(caller.teamId, pendingRole, grant)
      const current = await findInvitation(caller.teamId, pending.id, origin)
      const next = grant ?? grantIn(current)
      requireProjectSections(pendingRole, next, input.projectSections)
      const database = db()
      const renew = database.update(invitation).set({ expiresAt }).where(and(eq(invitation.id, pending.id), eq(invitation.status, "pending"))).returning({ id: invitation.id })
      const [renewedRows] = grant === undefined && input.projectSections === undefined
        ? [await renew]
        : await database.batch([renew, writeInvitationApps(database, pending.id, next, input.projectSections ?? current.projectSections)])
      if (!renewedRows.length) throw problem(409, "CONSOLE_INVITATION_NOT_PENDING", "This invitation is no longer pending.")
      const renewed = await findInvitation(caller.teamId, pending.id, origin)
      return { created: false, invitation: renewed, next: `${invitee} already had a pending invitation. Send them ${renewed.link}. ${signInHint(invitee, email)} The Console sends no email.` }
    }
    const [{ total = 0 } = {}] = await db().select({ total: count() }).from(invitation).where(and(eq(invitation.organizationId, caller.teamId), eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date())))
    if (total >= invitationLimit) throw problem(403, "CONSOLE_INVITATION_LIMIT", `The team has ${invitationLimit} pending invitations.`, "Cancel an invitation first.")
    const next = grant ?? "read"
    await requireTeamApps(caller.teamId, input.role, next)
    requireProjectSections(input.role, next, input.projectSections)
    const row = { createdAt: new Date(), email, expiresAt, id: invitationId, inviterId: caller.user.id, organizationId: caller.teamId, role: input.role, status: "pending" }
    const database = db()
    const insert = database.insert(invitation).values(row)
    if (next !== "read") await database.batch([insert, writeInvitationApps(database, invitationId, next, input.projectSections)])
    else await insert
    const created = await findInvitation(caller.teamId, invitationId, origin)
    return { created: true, invitation: created, next: `Send ${invitee} the link ${created.link}. ${signInHint(invitee, email)} The Console sends no email.` }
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
    const rows = await db().select({ invitation, ...invitationAppColumns, teamName: organization.name }).from(invitation).innerJoin(organization, eq(organization.id, invitation.organizationId))
      .leftJoin(consoleInvitationApps, eq(consoleInvitationApps.invitationId, invitation.id))
      .where(and(sql`lower(${invitation.email}) = ${email}`, eq(invitation.status, "pending"), gt(invitation.expiresAt, new Date()), teamNotInTrash(invitation.organizationId))).orderBy(invitation.createdAt)
    return { invitations: rows.map((row): ConsoleMyInvitation => ({ ...invitationEntry(row.invitation, row, origin), teamName: row.teamName })) }
  },
  "invitations.accept": async ({ id }, { identity, origin }) => {
    const found = await acceptConsoleInvitation(db(), id, personId(identity))
    if (found.error) throw problem(found.error.status, found.error.code, found.error.message, "fix" in found.error ? found.error.fix : undefined)
    return {
      invitation: invitationEntry(found.invitation, found.apps, origin),
      member: memberEntry({ ...found.member, ...found.person, ...found.apps }),
      team: found.team,
    }
  },
}

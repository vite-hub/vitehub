import { hasAuthMembers } from "@vite-hub/auth/server"
import { APIError } from "better-auth"
import { and, asc, desc, eq, gt, ne, notExists, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { authSqliteSchema } from "vite-hub/auth/schema"

import { consoleMemberApps, memberAppsFor, memberSectionsFor } from "./member-apps.ts"
import { consoleProjects, listConsoleProjects } from "./projects.ts"
import { readConsoleRuntimeEnv } from "./runtime-env.ts"

import type { GenericEndpointContext } from "better-auth"
import type { ConsoleDatabase, ConsoleProject } from "./projects.ts"

const { invitation, member, organization, user: authUser } = authSqliteSchema
const personalTeamSlugPrefix = "personal-"

/**
 * People who sign up with only a passkey have no email address. Better Auth needs one, so the Console gives them an
 * address on the reserved `.invalid` domain (RFC 2606). Nothing is sent to it, and no invitation can match it.
 */
export const passkeyEmailDomain = "passkey.invalid"

export function isPasskeyEmail(email: string): boolean {
  return email.toLowerCase().endsWith(`@${passkeyEmailDomain}`)
}

/**
 * An invitation to a GitHub login that has not signed in yet has no email to match. It holds this address on the
 * reserved `.invalid` domain, bound to the numeric GitHub id, until that GitHub account signs in.
 */
export const githubInvitationDomain = "github.invalid"

export function githubInvitationEmail(githubId: number | string): string {
  return `${githubId}@${githubInvitationDomain}`
}

export function isGitHubInvitationEmail(email: string): boolean {
  return email.toLowerCase().endsWith(`@${githubInvitationDomain}`)
}

/** What `GET /api/account` answers: everything the Console page needs before its first view. */
export interface ConsoleAccountAnswer {
  user: { id: string, name: string, email: string, image: string | null }
  /** `false` for an account that signed up with a passkey and has no email address. */
  hasEmail: boolean
  defaultTeamInvitation?: { id: string, teamName: string }
  /**
   * The teams of the person, the oldest membership first. Every personal team is called "Personal", so a personal team
   * of another person has `owner`, the name of that person.
   */
  teams: { id: string, name: string, slug: string, logo?: string, owner?: string }[]
  /** The team that the session opens. Not set when the session has no team, or the person left it. */
  teamId?: string
  /** Open this empty personal team from the account menu instead of the team switcher. */
  hiddenPersonalTeamId?: string
  /** The roles of the person in that team, such as `owner`. */
  roles: string[]
  /**
   * The linked projects of that team that the person may reach. `memberSections` is the section list that an owner or
   * admin gave a member in the project, such as `["kv", "logs:read"]`. Not set: the sections that the app gives.
   */
  projects: (ConsoleProject & { memberSections?: string[] })[]
}

function teamFields(db: ConsoleDatabase, userId: string) {
  const linked = db.select({ id: consoleProjects.id }).from(consoleProjects).where(eq(consoleProjects.teamId, organization.id))
  const own = eq(organization.slug, personalTeam(userId).slug)
  return { id: organization.id, emptyPersonal: sql<boolean>`${own} and ${notExists(linked)}`.mapWith(Boolean) }
}

function emptyPersonalTeam(teams: { id: string, emptyPersonal: boolean }[]) {
  return teams.length === 2 ? teams.find(team => team.emptyPersonal)?.id : undefined
}

export function defaultTeamInvitation(db: ConsoleDatabase, teamId: string, user: { email?: unknown, emailVerified?: unknown }) {
  const email = String(user.email ?? "").toLowerCase()
  if (!email || user.emailVerified !== true || isPasskeyEmail(email) || isGitHubInvitationEmail(email)) return []
  return db.select({ id: invitation.id, teamName: organization.name }).from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .where(and(
      eq(invitation.organizationId, teamId),
      sql`lower(${invitation.email}) = ${email}`,
      eq(invitation.status, "pending"),
      gt(invitation.expiresAt, new Date()),
    ))
    .orderBy(asc(invitation.createdAt), asc(invitation.id)).limit(1)
}

/**
 * The account of a signed-in person: their teams, their roles in the session's team, and its projects. The caller
 * checked the session once and passes its user. The reads run in parallel.
 */
export async function readConsoleAccount(
  db: ConsoleDatabase,
  user: { id: string, name?: unknown, email?: unknown, emailVerified?: unknown, image?: unknown },
  sessionTeam: string | undefined,
): Promise<ConsoleAccountAnswer> {
  const personalMember = alias(member, "personal_member")
  const ownerName = db.select({ name: authUser.name })
    .from(personalMember)
    .innerJoin(authUser, eq(authUser.id, personalMember.userId))
    .where(and(
      eq(personalMember.organizationId, organization.id),
      eq(organization.slug, sql`${personalTeamSlugPrefix} || lower(${authUser.id})`),
      ne(organization.slug, personalTeam(user.id).slug),
    ))
    .limit(1)
  const email = String(user.email ?? "")
  const preferred = defaultTeamId()
  const [memberships, projects, [invite]] = await Promise.all([
    db.select({ ...teamFields(db, user.id), name: organization.name, slug: organization.slug, logo: organization.logo, role: member.role, owner: sql<string | null>`(${ownerName})`, projectIds: consoleMemberApps.projectIds, projectSections: consoleMemberApps.projectSections })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .leftJoin(consoleMemberApps, eq(consoleMemberApps.memberId, member.id))
      .where(eq(member.userId, user.id))
      .orderBy(asc(member.createdAt), asc(organization.id)),
    sessionTeam ? listConsoleProjects(db, sessionTeam) : [],
    preferred && preferred !== sessionTeam ? defaultTeamInvitation(db, preferred, user) : [],
  ])
  const active = memberships.find(team => team.id === sessionTeam)
  const personal = emptyPersonalTeam(memberships)
  const roles = active ? active.role.split(",").map(role => role.trim()).filter(Boolean) : []
  const reached = active ? memberAppsFor(roles, active.projectIds) : null
  const sections = active ? memberSectionsFor(roles, active.projectIds, active.projectSections) : null
  return {
    user: { id: user.id, name: String(user.name ?? ""), email, image: typeof user.image === "string" ? user.image : null },
    hasEmail: !isPasskeyEmail(email),
    ...(invite && !memberships.some(team => team.id === preferred) ? { defaultTeamInvitation: invite } : {}),
    teams: memberships.map(({ id, name, slug, logo, owner }) => ({ id, name, slug, ...(logo ? { logo } : {}), ...(owner !== null ? { owner } : {}) })),
    ...(active ? { teamId: active.id } : {}),
    ...(active && personal && active.id !== personal ? { hiddenPersonalTeamId: personal } : {}),
    roles,
    projects: active
      ? projects.filter(project => !reached || reached.includes(project.id)).map((project) => {
        const memberSections = sections?.[project.id]
        return memberSections ? { ...project, memberSections } : project
      })
      : [],
  }
}

/** The name of a new account, from the `context` that the sign-up page sends. Empty names get a default. */
export function accountName(context: string | null | undefined): string {
  const name = (context ?? "").replace(/\s+/g, " ").trim().slice(0, 80)
  return name || "ViteHub user"
}

/** Every account has a personal team, like Executor. The slug is the user id, so it cannot collide. */
export function personalTeam(userId: string): { name: string, slug: string } {
  return { name: "Personal", slug: `${personalTeamSlugPrefix}${userId.toLowerCase()}` }
}

export function defaultTeamId() {
  return readConsoleRuntimeEnv("VITEHUB_CONSOLE_DEFAULT_TEAM")?.trim()
}

/** Prefer the configured team for members. Otherwise skip an empty personal team when there is one alternative. */
export async function sessionTeam(userId: string, context: GenericEndpointContext | null, db: ConsoleDatabase): Promise<string | undefined> {
  if (!context) return undefined
  const preferred = defaultTeamId()
  const order = [asc(member.createdAt), asc(organization.id)]
  if (preferred) order.unshift(desc(eq(organization.id, preferred)))
  const teams = await db.select(teamFields(db, userId)).from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(...order)
    .limit(3)
  const personal = emptyPersonalTeam(teams)
  const first = teams.find(team => team.id === preferred || team.id !== personal)
  if (first) return first.id
  const adapter = context.context.adapter
  const now = new Date()
  const team = await adapter.create<Record<string, unknown>, { id: string }>({ model: "organization", data: { ...personalTeam(userId), createdAt: now } })
  await adapter.create({ model: "member", data: { organizationId: team.id, userId, role: "owner", createdAt: now } })
  return team.id
}

function passkeySignUpClosed(): APIError {
  return new APIError("FORBIDDEN", {
    code: "AUTH_NOT_MEMBER",
    message: "This Console accepts new accounts only through GitHub. Sign in with GitHub, then add a passkey in Account settings.",
  })
}

/**
 * Passkey sign-up: the first passkey makes the account. `resolveUser` gives the browser a provisional id and the name
 * that the person typed. After the browser proves the new passkey, `afterVerification` creates the user, and the
 * passkey and the session belong to it. With `VITEHUB_MEMBERS` set, both steps refuse a new account. A signed-in person
 * still adds passkeys, because Better Auth then uses the session and calls neither step for a new user.
 */
export const passkeySignUp = {
  requireSession: false,
  resolveUser({ ctx, context }: { ctx: GenericEndpointContext, context?: string | null }) {
    if (hasAuthMembers(ctx.context)) throw passkeySignUpClosed()
    return { id: crypto.randomUUID(), name: accountName(context) }
  },
  async afterVerification({ ctx, user }: { ctx: Pick<GenericEndpointContext, "context">, user: { id: string, name: string } }) {
    if (await ctx.context.internalAdapter.findUserById(user.id)) return {}
    if (hasAuthMembers(ctx.context)) throw passkeySignUpClosed()
    const created = await ctx.context.internalAdapter.createUser({ email: `${user.id}@${passkeyEmailDomain}`, emailVerified: false, name: user.name }, { method: "passkey" })
    return { userId: created.id }
  },
}

interface LinkedAccount { userId: string, providerId: string, accountId?: string, accessToken?: string | null }

/**
 * A passkey account that links GitHub takes the verified primary email of that GitHub account, so invitations sent to
 * it can match. Better Auth keeps the local email on a link on purpose, so the Console replaces only its own
 * `passkey.invalid` placeholder, and only with an email that no other account has.
 */
export async function adoptGitHubEmail(account: LinkedAccount, context: GenericEndpointContext | null, fetcher: typeof fetch = fetch): Promise<void> {
  if (!context || account.providerId !== "github" || !account.accessToken) return
  try {
    const internal = context.context.internalAdapter
    const user = await internal.findUserById(account.userId)
    if (!user || !isPasskeyEmail(user.email)) return
    const response = await fetcher("https://api.github.com/user/emails", {
      headers: { "accept": "application/vnd.github+json", "authorization": `Bearer ${account.accessToken}`, "user-agent": "ViteHub Console" },
    })
    if (!response.ok) return
    const emails: unknown = await response.json()
    const primary = Array.isArray(emails) ? emails.find(entry => entry instanceof Object && Reflect.get(entry, "primary") === true && Reflect.get(entry, "verified") === true) : undefined
    const address: unknown = primary instanceof Object ? Reflect.get(primary, "email") : undefined
    if (String(address) !== address || !address.includes("@")) return
    const email = address.toLowerCase()
    if (await internal.findUserByEmail(email)) return
    await internal.updateUser(account.userId, { email, emailVerified: true })
  }
  catch (error) {
    context.context.logger.warn("The Console could not copy the GitHub email to a passkey account.", error)
  }
}

/**
 * Gives the invitations that wait for this GitHub id the email of the person who linked it. Run it after
 * `adoptGitHubEmail`. The id, not the login, selects the invitations, so a renamed or reused login takes nothing.
 */
export async function bindGitHubInvitations(account: LinkedAccount, context: GenericEndpointContext | null): Promise<void> {
  if (!context || account.providerId !== "github" || !account.accountId) return
  try {
    const user = await context.context.internalAdapter.findUserById(account.userId)
    if (!user || isPasskeyEmail(user.email) || isGitHubInvitationEmail(user.email)) return
    await context.context.adapter.updateMany({
      model: "invitation",
      where: [{ field: "email", value: githubInvitationEmail(account.accountId) }, { field: "status", value: "pending" }],
      update: { email: user.email.toLowerCase() },
    })
  }
  catch (error) {
    context.context.logger.warn("The Console could not bind GitHub invitations to the account.", error)
  }
}

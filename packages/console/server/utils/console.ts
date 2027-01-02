import { and, desc, eq, isNotNull } from "drizzle-orm"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { checkAuthMember, withAuthorization } from "vite-hub/auth/server"
import { useDatabase } from "vite-hub/database"

import { operationRpcPath } from "@vite-hub/internal/operation-rpc"
import { consoleTeamHeader } from "@vite-hub/internal/operations"

import { consoleErrorDiagnostics } from "../../src/error-diagnostics.ts"
import { forwardProjectRequest } from "../../src/forward.ts"
import { runHostedCommentsOperation } from "../../src/hosted-comments.ts"
import { consumeForwardBudget, forwardBudget } from "../../src/forward-budget.ts"
import { consoleCallerOf, consoleCallerUser, type ConsoleCallOptions } from "../../src/caller.ts"
import { teamNotInTrash } from "../../src/archived-teams.ts"
import { consoleApiKeyOf, createConsoleApiKey, defaultApiKeyDays, maxApiKeyDays, verifyConsoleApiKey } from "../../src/api-keys.ts"
import { bothProjectLists, consoleMemberApps, memberAppColumns, memberAppIds, memberAppPolicy, memberPolicyFor, projectSectionsIn } from "../../src/member-apps.ts"
import { createConsoleProjectStore, listConsoleProjects, moveConsoleProject, scopeConsoleProjectStore } from "../../src/projects.ts"
import { allowPrivateVariable, parseProjectUrl } from "../../src/project-url.ts"
import { readConsoleRuntimeEnv } from "../../src/runtime-env.ts"
import { consoleSecretProblem, consoleSecretVariable } from "../../src/token-box.ts"

import type { ConsoleProjectSections } from "@vite-hub/internal/console-operations"
import type { ConsoleCallerUser } from "@vite-hub/internal/console-signature"
import type { Diagnostic } from "nostics"
import type { ConsoleApiKeyCaller } from "../../src/api-keys.ts"
import type { ConsoleProjectStore } from "../../src/projects.ts"

export { consoleCallerOf, consoleCallerUser, type ConsoleCallOptions } from "../../src/caller.ts"

const { member, organization, session, user: authUser } = authSqliteSchema

export function consoleProblem(status: number, code: string, message: string): Response {
  return Response.json({ code, message, ok: false, status }, { headers: { "cache-control": "no-store" }, status })
}

export function consoleDiagnosticProblem(status: number, diagnostic: Diagnostic<unknown>, headers: Record<string, string> = {}): Response {
  const { code, docs, fix, why } = diagnostic
  return Response.json({ code, docs, fix, message: why, ok: false, status }, { headers: { "cache-control": "no-store", ...headers }, status })
}

export async function spendForwardBudget(caller: Pick<ConsoleTeamCaller, "user">, id: string): Promise<{ diagnostic: Diagnostic<unknown>, retryAfter: number } | undefined> {
  const retryAfter = await consumeForwardBudget(useDatabase("default").db, caller.user.id, id)
  if (retryAfter === undefined) return undefined
  return { diagnostic: consoleErrorDiagnostics.CONSOLE_FORWARD_RATE_LIMITED({ limit: forwardBudget.limit, retryAfter }), retryAfter }
}

export function consoleJson(value: unknown, status = 200): Response {
  return Response.json(value, { headers: { "cache-control": "no-store" }, status })
}

export interface ConsoleTeamCaller {
  user: ConsoleCallerUser
  teamId: string
  roles: string[]
  projects: ConsoleProjectStore
  projectIds?: string[] | null
  memberProjectIds?: string[] | null
  projectSections?: ConsoleProjectSections | null
  readOnly?: boolean
}

export function effectiveProjectIds(caller: Pick<ConsoleTeamCaller, "memberProjectIds" | "projectIds">): string[] | null {
  return bothProjectLists(caller.projectIds ?? null, caller.memberProjectIds ?? null)
}

export function effectiveProjectSections(caller: Pick<ConsoleTeamCaller, "memberProjectIds" | "projectIds" | "projectSections">): { projectSections?: ConsoleProjectSections } {
  const sections = projectSectionsIn(caller.projectSections, effectiveProjectIds(caller))
  return sections ? { projectSections: sections } : {}
}

export function canManageProjects(caller: ConsoleTeamCaller): boolean {
  return !caller.projectIds && (caller.roles.includes("owner") || caller.roles.includes("admin"))
}

export async function consoleTeamCaller(user: ConsoleCallerUser, teamId: string): Promise<ConsoleTeamCaller | Response> {
  const userId = user.id
  const { db } = useDatabase("default")
  const [membership] = teamId
    ? await db.select({ role: member.role, email: authUser.email, emailVerified: authUser.emailVerified, ...memberAppColumns }).from(member)
      .innerJoin(authUser, eq(authUser.id, member.userId))
      .leftJoin(consoleMemberApps, eq(consoleMemberApps.memberId, member.id)).where(and(eq(member.organizationId, teamId), eq(member.userId, userId), teamNotInTrash(member.organizationId))).limit(1)
    : []
  if (!membership) return consoleProblem(403, "CONSOLE_TEAM_REQUIRED", "Choose a team that you are a member of.")
  const projects = useConsoleProjects(teamId)
  if (projects instanceof Response) return projects
  const roles = String(membership.role).split(",").map(role => role.trim())
  const { projectIds: memberProjectIds, projectSections, readOnly } = memberPolicyFor(roles, membership)
  return { memberProjectIds, projectSections, projects: scopeConsoleProjectStore(projects, memberProjectIds), readOnly, roles, teamId, user: consoleCallerUser({ ...user, email: membership.email, emailVerified: membership.emailVerified }) }
}

export interface ConsoleKeyCaller extends ConsoleTeamCaller {
  key: { id: string, expiresAt: number, accountWide: boolean }
  team: { id: string, name: string }
}

export async function verifyConsoleKey(request: Request) {
  const key = consoleApiKeyOf(request)
  if (!key) return undefined
  const found = await verifyConsoleApiKey(useDatabase("default").db, key)
  return found ?? consoleProblem(401, "CONSOLE_API_KEY_INVALID", "The API key is unknown, revoked, or expired. Run `vitehub login` again.")
}

export async function consoleKeyHolder(request: Request): Promise<ConsoleApiKeyCaller | Response | undefined> {
  const found = await verifyConsoleKey(request)
  if (!found || found instanceof Response) return found
  const [refused] = await checkAuthMember(found.user.id, request)
  if (refused) return consoleDiagnosticProblem(refused.code === "AUTH_GITHUB_UNAVAILABLE" ? 503 : 403, refused)
  return found
}

export async function consoleKeyCallerOn(found: ConsoleApiKeyCaller, asked?: string): Promise<ConsoleKeyCaller | Response> {
  let team = { id: found.teamId, name: found.teamName }
  let roles = found.roles
  if (asked || !roles.length) {
    const teams = await consoleTeams(found.user.id)
    const chosen = asked ? consoleTeamOf(teams, asked) : teams.find(item => item.id === found.teamId)
    if (!chosen || (!found.accountWide && chosen.id !== found.teamId)) {
      return consoleProblem(403, "CONSOLE_TEAM_REQUIRED", found.accountWide ? "Choose a team that you are a member of." : "Choose a team that you are a member of. A key that you made in the Console acts only on its own team.")
    }
    team = { id: chosen.id, name: chosen.name }
    roles = chosen.roles
  }
  const projects = useConsoleProjects(team.id)
  if (projects instanceof Response) return projects
  const policy = team.id === found.teamId && found.memberPolicy
    ? found.memberPolicy
    : await memberAppPolicy(useDatabase("default").db, team.id, found.user.id)
  if (!policy) return consoleProblem(403, "CONSOLE_TEAM_REQUIRED", "Choose a team that you are a member of.")
  const { projectIds: memberProjectIds, projectSections, readOnly } = policy
  return {
    key: { accountWide: found.accountWide, expiresAt: found.expiresAt, id: found.keyId },
    memberProjectIds,
    projectSections,
    projectIds: found.projectIds,
    projects: scopeConsoleProjectStore(scopeConsoleProjectStore(projects, memberProjectIds), found.projectIds),
    readOnly,
    roles,
    team,
    teamId: team.id,
    user: consoleCallerUser(found.user),
  }
}

export async function consoleKeyCaller(request: Request): Promise<ConsoleKeyCaller | Response | undefined> {
  const found = await consoleKeyHolder(request)
  if (!found || found instanceof Response) return found
  return consoleKeyCallerOn(found, request.headers.get(consoleTeamHeader)?.trim())
}

export async function createApiKeyFor(userId: string, sessionTeam: unknown, body: unknown): Promise<Response> {
  const field = (name: string): unknown => body instanceof Object ? Reflect.get(body, name) : undefined
  const name = field("name")
  const teamId = field("teamId") ?? sessionTeam
  const projectIds = field("projectIds") ?? null
  const days = field("days") ?? defaultApiKeyDays
  const valid = typeof name === "string" && name.trim().length > 0 && name.length <= 100
    && typeof teamId === "string" && teamId.length > 0
    && (projectIds === null || (Array.isArray(projectIds) && projectIds.length > 0 && projectIds.every(id => typeof id === "string")))
    && typeof days === "number" && Number.isInteger(days) && days >= 1 && days <= maxApiKeyDays
  if (!valid) return consoleProblem(400, "CONSOLE_API_KEY_INVALID_INPUT", `Send { "name": "CI" }, with an optional "teamId", one or more "projectIds" of that team, and "days" from 1 to ${maxApiKeyDays}.`)
  const { db } = useDatabase("default")
  const ids: string[] | null = Array.isArray(projectIds) ? projectIds.map(String) : null
  if (ids) {
    const reached = await memberAppIds(db, teamId, userId)
    const known = new Set((await listConsoleProjects(db, teamId)).map(project => project.id).filter(id => !reached || reached.includes(id)))
    const unknown = ids.filter(id => !known.has(id))
    if (unknown.length) return consoleProblem(400, "CONSOLE_API_KEY_PROJECT_UNKNOWN", `The team has no project ${unknown.join(", ")}.`)
  }
  const created = await createConsoleApiKey(db, { days, name, projectIds: ids, teamId, userId })
  if (!created) return consoleProblem(403, "CONSOLE_TEAM_REQUIRED", "Choose a team that you are a member of.")
  return consoleJson({ apiKey: created.apiKey, key: created.key }, 201)
}

export function consoleActiveTeamOf(session: object): string {
  const active: unknown = Reflect.get(session, "activeOrganizationId")
  return typeof active === "string" ? active : ""
}

export function consoleTeamRoute(
  handler: (request: Request, caller: ConsoleTeamCaller) => Promise<Response>,
  refuse: (request: Request, refusal: Response) => Response | Promise<Response> = (_request, refusal) => refusal,
): { fetch(request: Request): Promise<Response> } {
  const withSession = withAuthorization(true, async (request: Request, authorization) => {
    const caller = await consoleTeamCaller(consoleCallerUser(authorization.user), consoleActiveTeamOf(authorization.session))
    return caller instanceof Response ? refuse(request, caller) : handler(request, caller)
  })
  return {
    async fetch(request) {
      const caller = await consoleKeyCaller(request)
      if (caller === undefined) return withSession(request)
      return caller instanceof Response ? refuse(request, caller) : handler(request, caller)
    },
  }
}

export async function consoleActiveTeam(userId: string): Promise<{ id: string, name: string } | undefined> {
  const { db } = useDatabase("default")
  const [opened] = await db.select({ id: organization.id, name: organization.name }).from(session)
    .innerJoin(member, and(eq(member.organizationId, session.activeOrganizationId), eq(member.userId, userId)))
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(session.userId, userId), isNotNull(session.activeOrganizationId), teamNotInTrash(organization.id)))
    .orderBy(desc(session.updatedAt))
    .limit(1)
  const [team] = opened ? [opened] : await db.select({ id: organization.id, name: organization.name }).from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.userId, userId), teamNotInTrash(organization.id)))
    .orderBy(member.createdAt)
    .limit(1)
  return team ? { id: String(team.id), name: String(team.name) } : undefined
}

export interface ConsoleTeam {
  id: string
  name: string
  slug: string
  logo: string | null
  roles: string[]
  default: boolean
}

export function consoleTeamOf(teams: readonly ConsoleTeam[], ref: string): ConsoleTeam | undefined {
  return teams.find(team => team.id === ref) ?? teams.find(team => team.slug === ref)
}

export function consoleKeyTeams(key: { accountWide: boolean, teamId: string, user: { id: string } }): Promise<ConsoleTeam[]> {
  return consoleTeams(key.user.id, key.accountWide ? { defaultId: key.teamId } : { teamId: key.teamId })
}

export async function consoleTeams(userId: string, scope: { defaultId?: string } | { teamId: string } = {}): Promise<ConsoleTeam[]> {
  const { db } = useDatabase("default")
  const defaultId = "teamId" in scope ? scope.teamId : scope.defaultId
  const rows = await db.select({ id: organization.id, logo: organization.logo, name: organization.name, role: member.role, slug: organization.slug }).from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.userId, userId), teamNotInTrash(organization.id), "teamId" in scope ? eq(member.organizationId, scope.teamId) : undefined))
    .orderBy(member.createdAt, member.id)
  return rows.map(row => ({ default: row.id === defaultId, id: row.id, logo: row.logo ?? null, name: row.name, roles: String(row.role).split(",").map(role => role.trim()), slug: row.slug }))
}

export function projectIdOf(request: Request, prefix: "/api/projects/" | "/p/"): string {
  const path = new URL(request.url).pathname
  const start = path.indexOf(prefix)
  return start === -1 ? "" : decodeURIComponent(path.slice(start + prefix.length).split("/")[0] ?? "")
}

export function useConsoleProjects(teamId: string): ConsoleProjectStore | Response {
  const secret = readConsoleRuntimeEnv(consoleSecretVariable)
  const problem = consoleSecretProblem(secret)
  if (problem || !secret) return consoleProblem(500, "CONSOLE_SECRET_NOT_CONFIGURED", problem ?? "")
  return createConsoleProjectStore(() => useDatabase("default").db, secret, teamId)
}

export function allowPrivateProjects(): boolean {
  return readConsoleRuntimeEnv(allowPrivateVariable) === "true"
}

export const projectNotFound = (): Response => consoleProblem(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project, or VITEHUB_CONSOLE_SECRET changed since it was linked.")

export async function linkProject(caller: ConsoleTeamCaller, body: unknown): Promise<Response> {
  if (!canManageProjects(caller)) return consoleProblem(403, "CONSOLE_PROJECT_FORBIDDEN", caller.projectIds ? "An API key for some projects cannot link projects." : "Only owners and admins of the team link projects.")
  const url: unknown = body instanceof Object ? Reflect.get(body, "url") : undefined
  const label: unknown = body instanceof Object ? Reflect.get(body, "label") : undefined
  const kind: unknown = body instanceof Object ? Reflect.get(body, "kind") : undefined
  if (String(url) !== url || (label !== undefined && String(label) !== label) || (kind !== undefined && kind !== "site")) {
    return consoleProblem(400, "CONSOLE_PROJECT_INVALID", "Send { \"url\": \"https://app.example.com\" }, with an optional \"label\". Use \"kind\": \"site\" to register a site for Hosted Comments.")
  }
  const parsed = parseProjectUrl(url, { allowPrivate: allowPrivateProjects() })
  if ("error" in parsed) return consoleDiagnosticProblem(400, parsed.error)
  const input = { url: parsed.url, label, createdBy: caller.user.id }
  const project = kind === "site" ? await caller.projects.registerSite(input) : await caller.projects.create(input)
  if (project) return consoleJson({ project }, 201)
  const linked = (await caller.projects.list()).find(found => found.url === parsed.url)
  if (!linked && (await caller.projects.archived()).some(found => found.url === parsed.url)) return consoleDiagnosticProblem(409, consoleErrorDiagnostics.CONSOLE_PROJECT_IN_TRASH({ url: parsed.url }))
  if (!linked) return consoleProblem(409, "CONSOLE_PROJECT_EXISTS", `This team already linked ${parsed.url}.`)
  if ((linked.keyVariable === null) === (kind === "site")) {
    if (kind === "site") return consoleJson({ project: linked })
    const target = await caller.projects.target(linked.id)
    if (target) return consoleJson({ project: target.project })
    return consoleProblem(409, "CONSOLE_PROJECT_EXISTS", `The Console cannot open the signing key for project ${linked.id}. Restore the VITEHUB_CONSOLE_SECRET used to link it, or move the project to Trash, delete it forever there, and link it again.`)
  }
  return consoleProblem(409, "CONSOLE_PROJECT_EXISTS", linked.keyVariable === null
    ? `This team registered ${parsed.url} as a site for Hosted Comments. Move project ${linked.id} to Trash and delete it forever there to link it as a ViteHub app.`
    : `This team linked ${parsed.url} as a ViteHub app. Move project ${linked.id} to Trash and delete it forever there to register it as a site.`)
}

export async function renameProject(caller: ConsoleTeamCaller, id: string, body: unknown): Promise<Response> {
  if (!canManageProjects(caller)) return consoleProblem(403, "CONSOLE_PROJECT_FORBIDDEN", "Only owners and admins of the team rename projects.")
  const label: unknown = body instanceof Object && "label" in body ? Reflect.get(body, "label") : undefined
  if (label !== null && String(label) !== label) return consoleProblem(400, "CONSOLE_PROJECT_INVALID", "Send { \"label\": \"Docs\" }, or { \"label\": null } to remove the label.")
  const project = await caller.projects.rename(id, label)
  return project ? consoleJson({ project }) : consoleProblem(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project.")
}

export async function moveProject(caller: ConsoleTeamCaller, id: string, target: Pick<ConsoleTeam, "id" | "name" | "roles">): Promise<Response> {
  if (!canManageProjects(caller)) return consoleProblem(403, "CONSOLE_PROJECT_FORBIDDEN", caller.projectIds ? "An API key for some projects cannot move projects." : "Only owners and admins of the team move projects.")
  if (!target.roles.some(role => role === "owner" || role === "admin")) return consoleProblem(403, "CONSOLE_PROJECT_FORBIDDEN", `Only owners and admins of ${target.name} receive projects. Ask one of them to move it, or to make you an admin.`)
  if (target.id === caller.teamId) return consoleProblem(400, "CONSOLE_PROJECT_INVALID", "The project is already in this team. Choose another team.")
  const moved = await moveConsoleProject(useDatabase("default").db, id, caller.teamId, target.id)
  if (moved === "exists" || moved === "in-trash") {
    const url = (await caller.projects.get(id))?.url ?? ""
    return consoleProblem(409, "CONSOLE_PROJECT_EXISTS", moved === "exists"
      ? `${target.name} already linked ${url}. Move one of the two apps to Trash and delete it forever there, then try again.`
      : `${url} is in the Trash of ${target.name}. Restore it there, or delete it forever there, then try again.`)
  }
  return moved ? consoleJson({ project: moved.project, revokedKeys: moved.revokedKeys }) : consoleProblem(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project.")
}

export async function archiveProject(caller: ConsoleTeamCaller, id: string): Promise<Response> {
  if (!canManageProjects(caller)) return consoleProblem(403, "CONSOLE_PROJECT_FORBIDDEN", "Only owners and admins of the team move projects to Trash.")
  const project = await caller.projects.archive(id, caller.user.id)
  return project ? consoleJson({ project }) : consoleProblem(404, "CONSOLE_PROJECT_NOT_FOUND", "There is no such project.")
}

export type ProjectOperationResult =
  | { ok: true, status: number, value: unknown }
  | { ok: false, status: number, error: ProjectOperationFailure }

export interface ProjectOperationFailure {
  code?: string
  message: string
  fix?: string
}

function failureOf(value: unknown, status: number): ProjectOperationFailure {
  const field = (name: string) => {
    const found: unknown = value instanceof Object ? Reflect.get(value, name) : undefined
    return typeof found === "string" && found ? found : undefined
  }
  const code = field("code")
  const fix = field("fix")
  return { ...(code ? { code } : {}), message: field("why") ?? field("message") ?? `The app answered ${status}.`, ...(fix ? { fix } : {}) }
}

export type ConsoleProjectTarget = NonNullable<Awaited<ReturnType<ConsoleProjectStore["target"]>>>

export async function callProjectOperation(caller: ConsoleTeamCaller, id: string, operation: string, input: unknown, options: ConsoleCallOptions & { target?: ConsoleProjectTarget } = {}): Promise<ProjectOperationResult | undefined> {
  return await signedProjectCall(caller, id, operation, input, options)
}

async function spentBudgetResult(caller: ConsoleTeamCaller, id: string): Promise<ProjectOperationResult | undefined> {
  const spent = await spendForwardBudget(caller, id)
  if (!spent) return undefined
  const { code, fix, why } = spent.diagnostic
  return { error: { code, fix, message: why }, ok: false, status: 429 }
}

async function siteProjectCall(caller: ConsoleTeamCaller, id: string, operation: string, input: unknown, options: ConsoleCallOptions): Promise<ProjectOperationResult | undefined> {
  const project = await caller.projects.get(id)
  if (!project || project.publicKey !== null) return undefined
  const spent = await spentBudgetResult(caller, id)
  if (spent) return spent
  return runHostedCommentsOperation(useDatabase("default").db, project, { userId: caller.user.id, operation, input, readOnly: options.readOnly === true || caller.readOnly === true, reference: options.surface === "mcp", sections: caller.projectSections?.[id] })
}

async function signedProjectCall(caller: ConsoleTeamCaller, id: string, operation: string, input: unknown, options: ConsoleCallOptions & { target?: ConsoleProjectTarget }): Promise<ProjectOperationResult | undefined> {
  const target = options.target ?? await caller.projects.target(id)
  if (!target) return siteProjectCall(caller, id, operation, input, options)
  const spent = await spentBudgetResult(caller, id)
  if (spent) return spent
  const call = new Request("https://console.invalid/", { body: JSON.stringify(input ?? {}), headers: { "content-type": "application/json", "x-vitehub-console": "1" }, method: "POST" })
  const response = await forwardProjectRequest(call, { caller: consoleCallerOf(caller, options, target.project.id), key: target.key, url: target.project.url }, `${operationRpcPath}/${operation}`)
  const body: unknown = await response.json().catch(() => undefined)
  const failure: unknown = body instanceof Object ? Reflect.get(body, "failure") : undefined
  if (response.ok && body instanceof Object && Reflect.get(body, "ok") === true) return { ok: true, status: response.status, value: Reflect.get(body, "output") }
  return { error: failureOf(failure ?? body, response.status), ok: false, status: response.status }
}

export async function checkProject(caller: ConsoleTeamCaller, id: string, options: ConsoleCallOptions = {}): Promise<Response> {
  const result = await signedProjectCall(caller, id, "project.get", {}, options)
  if (!result) return projectNotFound()
  return consoleJson({ answer: result.ok ? result.value : result.error, linked: result.ok, status: result.status })
}

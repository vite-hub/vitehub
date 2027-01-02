import { and, eq, inArray, sql } from "drizzle-orm"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { withAnonymousAuthorization } from "vite-hub/auth/server"
import { useDatabase } from "vite-hub/database"

import { isRuntimeDiagnostic } from "@vite-hub/runtime"
import { normalizeConsoleProjectUrl } from "@vite-hub/runtime/internal/console"
import { isSecureOrigin } from "@vite-hub/internal/runtime/request-origin"
import {
  createSiteIntent,
  isSiteIntent,
  isSitePath,
  isSiteStateHash,
  limitSiteComments,
  readSiteAccessPolicy,
  readSiteTokenTarget,
  readSiteVisitPreview,
  signSiteHandoff,
  siteAccessOperation,
  siteAccessRoles,
  siteActionOperation,
  siteRoute,
} from "@vite-hub/internal/site-token"

import { isPasskeyEmail } from "../../src/accounts.ts"
import { teamNotInTrash } from "../../src/archived-teams.ts"
import { consoleMemberApps, memberAppColumns, memberPolicyFor, memberReaches, memberSectionMode } from "../../src/member-apps.ts"
import { privateHttpProjectUrl } from "../../src/project-url.ts"
import { consoleProjects, projectNotInTrash } from "../../src/project-table.ts"
import { scopeConsoleProjectStore } from "../../src/projects.ts"
import { hostedCommentGuestRoles } from "../../src/hosted-comments.ts"
import {
  createConsoleSiteStore,
  openConsoleSiteLink,
  readGuestRoles,
  readSiteIntent,
  siteConsoleRole,
  siteGuestNameLength,
  siteIntentCookie,
  siteIntentLifetime,
  siteIntentSetCookie,
  siteInviteDays,
  siteMember,
  siteMemberRoles,
  sitePassCookie,
  sitePassSetCookie,
  siteTokenLocation,
} from "../../src/site-access.ts"
import { allowPrivateProjects, callProjectOperation, canManageProjects, consoleCallerUser, consoleJson, consoleProblem, projectNotFound, useConsoleProjects } from "./console.ts"

import type { SiteAccessPolicy, SiteCommentsAgent, SiteTokenTarget } from "@vite-hub/internal/site-token"
import type { MemberAppRow } from "../../src/member-apps.ts"
import type { ConsoleDatabase } from "../../src/projects.ts"
import type { ConsoleSiteGrantRow, ConsoleSiteIntent, ConsoleSitePerson } from "../../src/site-access.ts"
import type { ConsoleCallOptions, ConsoleProjectTarget, ConsoleTeamCaller } from "./console.ts"

const { member: authMember, user: authUser } = authSqliteSchema

const noStore = { "cache-control": "no-store", "referrer-policy": "no-referrer" }
const insecureSiteOriginMessage = "Site access needs HTTPS or a localhost name. To open this app from another device, serve it over HTTPS."

function isSecure(request: Request): boolean {
  return new URL(request.url).protocol === "https:"
}

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const separator = part.indexOf("=")
    if (separator !== -1 && part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim()
  }
  return undefined
}

function readPassCookies(request: Request, secure: boolean): Map<string, string> {
  const prefix = sitePassCookie("", secure)
  const seen = new Set<string>()
  const passes = new Map<string, string>()
  const header = request.headers.get("cookie")
  if (!header) return passes
  for (const part of header.split(";")) {
    const separator = part.indexOf("=")
    if (separator === -1) continue
    const name = part.slice(0, separator).trim()
    if (!name.startsWith(prefix)) continue
    const projectId = name.slice(prefix.length)
    if (!projectId || seen.has(projectId)) continue
    seen.add(projectId)
    const value = part.slice(separator + 1).trim()
    if (value) passes.set(projectId, value)
  }
  return passes
}

function seeOther(location: string, headers = new Headers()): Response {
  headers.set("location", location)
  for (const [name, value] of Object.entries(noStore)) headers.set(name, value)
  return new Response(null, { headers, status: 303 })
}

function linkProblem(status: number, message: string, headers = new Headers()): Response {
  for (const [name, value] of Object.entries({ ...noStore, "content-type": "text/plain; charset=utf-8" })) headers.set(name, value)
  return new Response(`${message}\n`, { headers, status })
}

function field(body: unknown, name: string): unknown {
  return body instanceof Object ? Reflect.get(body, name) : undefined
}

async function sitePolicy(caller: ConsoleTeamCaller, projectId: string, action: "visit" | "manage" | "list", surface?: ConsoleCallOptions["surface"], target?: ConsoleProjectTarget): Promise<SiteAccessPolicy | Response> {
  const visitor = action === "visit" ? { ...caller, projectSections: null } : caller
  const result = await callProjectOperation(visitor, projectId, siteAccessOperation, {}, { ...(surface ? { surface } : {}), ...(target ? { target } : {}) })
  if (!result) return projectNotFound()
  if (!result.ok) {
    const status = result.status === 429 ? 429 : result.status >= 500 ? 502 : 403
    return consoleProblem(status, result.error.code ?? "CONSOLE_SITE_FORBIDDEN", `The app refused Site access: ${result.error.message}`)
  }
  const policy = readSiteAccessPolicy(result.value)
  if (!policy) return consoleProblem(502, "CONSOLE_SITE_POLICY_INVALID", `The app answered ${siteAccessOperation} without { "write": boolean, "roles": [...] }.`)
  if (action !== "list" && (!policy.write || caller.readOnly)) return consoleProblem(403, "CONSOLE_SITE_FORBIDDEN", "The app gives you read-only Site access.")
  const comments = memberSectionMode(caller, projectId, "comments")
  if (comments === "write") return policy
  if (action === "visit" && !policy.signedRoles) return consoleProblem(403, "CONSOLE_SITE_FORBIDDEN", "Update vite-hub in this app before opening it with limited Comments access.")
  return { ...policy, roles: limitSiteComments(policy.roles, comments) }
}

async function signedLocation(input: Parameters<typeof siteTokenLocation>[0]): Promise<string | Response> {
  try {
    return await siteTokenLocation(input)
  }
  catch (error) {
    if (isRuntimeDiagnostic(error) && error.code === "INTERNAL_SITE_TOKEN_TOO_LONG") return consoleProblem(400, "CONSOLE_SITE_TOKEN_INVALID", error.message)
    throw error
  }
}

const siteMemberColumns = {
  email: authUser.email,
  emailVerified: authUser.emailVerified,
  image: authUser.image,
  name: authUser.name,
  role: authMember.role,
  ...memberAppColumns,
}

type SiteMemberRow = Pick<typeof authUser.$inferSelect, "email" | "emailVerified" | "image" | "name">
  & Pick<typeof authMember.$inferSelect, "role">
  & MemberAppRow

function siteMemberCallerFromRow(teamId: string, userId: string, row: SiteMemberRow): { caller: ConsoleTeamCaller, person: ConsoleSitePerson } | undefined {
  const projects = useConsoleProjects(teamId)
  if (projects instanceof Response) return undefined
  const roles = String(row.role).split(",").map(role => role.trim())
  const { projectIds: memberProjectIds, projectSections, readOnly } = memberPolicyFor(roles, row)
  const email = isPasskeyEmail(row.email) ? undefined : row.email
  const person: ConsoleSitePerson = { id: userId, name: row.name || email || "Member", ...(email ? { email } : {}), ...(row.image ? { image: row.image } : {}) }
  const caller: ConsoleTeamCaller = {
    memberProjectIds,
    projectSections,
    projects: scopeConsoleProjectStore(projects, memberProjectIds),
    readOnly,
    roles,
    teamId,
    user: consoleCallerUser({ email: row.email, emailVerified: row.emailVerified, id: userId, name: person.name }),
  }
  return { caller, person }
}

async function reachableUrlProjects(db: ConsoleDatabase, app: string, userId: string, only: string | null) {
  return await db.select({
    id: consoleProjects.id,
    teamId: consoleProjects.teamId,
    ...siteMemberColumns,
  }).from(consoleProjects)
    .innerJoin(authMember, and(eq(authMember.organizationId, consoleProjects.teamId), eq(authMember.userId, userId)))
    .innerJoin(authUser, eq(authUser.id, authMember.userId))
    .leftJoin(consoleMemberApps, eq(consoleMemberApps.memberId, authMember.id))
    .where(and(
      eq(consoleProjects.url, app),
      projectNotInTrash,
      only ? eq(consoleProjects.id, only) : undefined,
      teamNotInTrash(authMember.organizationId),
      memberReaches(consoleProjects.id),
    ))
    .orderBy(consoleProjects.createdAt, consoleProjects.id)
}

async function siteMemberCaller(project: { id: string, teamId: string }, userId: string): Promise<{ caller: ConsoleTeamCaller, person: ConsoleSitePerson } | undefined> {
  const { db } = useDatabase("default")
  const [row] = await db.select(siteMemberColumns).from(authMember)
    .innerJoin(authUser, eq(authUser.id, authMember.userId))
    .leftJoin(consoleMemberApps, eq(consoleMemberApps.memberId, authMember.id))
    .where(and(eq(authMember.organizationId, project.teamId), eq(authMember.userId, userId), teamNotInTrash(authMember.organizationId), memberReaches(project.id)))
    .limit(1)
  return row ? siteMemberCallerFromRow(project.teamId, userId, row) : undefined
}

async function memberPolicy(project: { id: string, teamId: string }, userId: string, purpose: "visit" | "manage", target?: ConsoleProjectTarget) {
  const resolved = await siteMemberCaller(project, userId)
  if (!resolved) return undefined
  const resolvedTarget = target ?? await resolved.caller.projects.target(project.id)
  const policy = await sitePolicy(resolved.caller, project.id, purpose, undefined, resolvedTarget)
  return policy instanceof Response ? undefined : { ...resolved, policy, target: resolvedTarget }
}

async function memberAccess(project: { id: string, teamId: string }, userId: string, resolved?: { caller: ConsoleTeamCaller, person: ConsoleSitePerson }) {
  const member = resolved ?? await siteMemberCaller(project, userId)
  if (!member) return undefined
  const target = await member.caller.projects.target(project.id)
  if (!target) {
    const policy = await sitePolicy(member.caller, project.id, "visit", undefined, target)
    return policy instanceof Response ? undefined : { caller: member.caller, person: member.person, roles: siteMemberRoles(policy), target }
  }
  const [policy, commentsAgent] = await Promise.all([
    sitePolicy(member.caller, project.id, "visit", undefined, target),
    memberCommentsAgent(member.caller, target.project, target),
  ])
  return policy instanceof Response ? undefined : { caller: member.caller, commentsAgent, person: member.person, roles: siteMemberRoles(policy), target }
}

async function memberCommentsAgent(caller: ConsoleTeamCaller, project: { id: string, label: string | null }, target?: ConsoleProjectTarget): Promise<SiteCommentsAgent | undefined> {
  const result = await callProjectOperation(caller, project.id, "project.get", {}, { surface: "mcp", ...(target ? { target } : {}) })
  const reference = result?.ok ? field(result.value, "reference") : undefined
  if (!Array.isArray(reference) || !reference.some(operation => field(operation, "name") === "comments.get")) return undefined
  const reported = result?.ok ? field(result.value, "name") : undefined
  const name = project.label || (typeof reported === "string" && reported ? reported : undefined)
  return { projectId: project.id, teamId: caller.teamId, resolve: reference.some(operation => field(operation, "name") === "comments.resolve"), ...(name ? { name } : {}) }
}

async function guestRoles(project: { id: string, teamId: string }, inviter: string, roles: readonly string[], target?: ConsoleProjectTarget): Promise<string[]> {
  const policy = (await memberPolicy(project, inviter, "manage", target))?.policy
  const allowed = new Set(policy?.roles.filter(role => !role.membersOnly).map(role => role.id))
  return roles.filter(role => allowed.has(role))
}

async function guestAccess(project: { id: string, teamId: string }, grant: ConsoleSiteGrantRow): Promise<{ person: ConsoleSitePerson, roles: string[], target?: ConsoleProjectTarget } | undefined> {
  const projects = useConsoleProjects(project.teamId)
  const target = projects instanceof Response ? undefined : await projects.target(project.id)
  const roles = await guestRoles(project, grant.createdBy, grant.roles, target)
  return roles.length ? { person: { id: `site-guest:${grant.id}`, name: grant.name }, roles, target } : undefined
}

async function visitLocation(project: { id: string, teamId: string }, access: { caller?: ConsoleTeamCaller, commentsAgent?: SiteCommentsAgent, person: ConsoleSitePerson, roles: string[], target?: ConsoleProjectTarget }, state: string, path: string, headers = new Headers()): Promise<Response | undefined> {
  let target = access.target
  if (!target) {
    const projects = useConsoleProjects(project.teamId)
    target = projects instanceof Response ? undefined : await projects.target(project.id)
  }
  if (!target) return undefined
  const commentsAgent = "commentsAgent" in access ? access.commentsAgent : access.caller && await memberCommentsAgent(access.caller, target.project, target)
  const location = await signedLocation({ project: target.project, key: target.key, person: access.person, roles: access.roles, state, path, commentsAgent })
  return location instanceof Response ? location : seeOther(location, headers)
}

interface SiteActionRefusal {
  status: number
  code: string
  message: string
  retryProject?: boolean
}

const siteActionShapes = "Send { \"kind\": \"impersonate\", \"target\": { \"action\": \"start\", \"userId\": \"…\" } }, { \"kind\": \"impersonate\", \"target\": { \"action\": \"stop\" } }, or { \"kind\": \"preview\", \"target\": { \"section\": \"…\", \"collection\": \"…\", \"id\": \"…\" } }."

async function siteActionPath(caller: ConsoleTeamCaller, projectId: string, kind: ConsoleSiteIntent["kind"], target: SiteTokenTarget, projectTarget?: ConsoleProjectTarget): Promise<{ path: string } | SiteActionRefusal> {
  const action = siteActionOperation(kind, target)
  if (!action) return { status: 400, code: "CONSOLE_SITE_ACTION_INVALID", message: siteActionShapes }
  const result = await callProjectOperation(caller, projectId, action.operation, action.input, projectTarget ? { target: projectTarget } : undefined)
  if (!result) return { status: 404, code: "CONSOLE_PROJECT_NOT_FOUND", message: "There is no such project, or VITEHUB_CONSOLE_SECRET changed since it was linked." }
  if (!result.ok) return {
    status: result.status >= 500 ? 502 : result.status,
    code: result.error.code ?? "CONSOLE_SITE_FORBIDDEN",
    message: `The app refused it: ${result.error.message}`,
    retryProject: result.status === 401 && (result.error.code === "CONSOLE_KEY_UNKNOWN" || result.error.code === "CONSOLE_SIGNATURE_INVALID"),
  }
  const path = field(result.value, "path")
  if (typeof path !== "string" || !isSitePath(path)) return { status: 502, code: "CONSOLE_SITE_ACTION_INVALID", message: `The app answered ${action.operation} without { "path": "/…" }.` }
  return { path }
}

async function openSiteIntent(request: Request, caller: ConsoleTeamCaller, project: { id: string, teamId: string, url: string }): Promise<Response> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return consoleProblem(415, "CONSOLE_SITE_ACTION_INVALID", siteActionShapes)
  const fetchSite = request.headers.get("sec-fetch-site")
  if (fetchSite !== null && fetchSite !== "same-origin") return consoleProblem(403, "CONSOLE_SITE_FORBIDDEN", "Open the site from a page of the Console.")
  const body: unknown = await request.json().catch(() => undefined)
  const kind = field(body, "kind")
  const target = readSiteTokenTarget(field(body, "target"))
  if ((kind !== "impersonate" && kind !== "preview") || !target) return consoleProblem(400, "CONSOLE_SITE_ACTION_INVALID", siteActionShapes)
  if (!await siteMember(useDatabase("default").db, project, caller.user.id)) return consoleProblem(403, "CONSOLE_SITE_FORBIDDEN", "Only members of the team open the site from the Console.")
  const allowed = await siteActionPath(caller, project.id, kind, target)
  if (!("path" in allowed)) return consoleProblem(allowed.status, allowed.code, allowed.message)
  const id = createSiteIntent()
  const intent: ConsoleSiteIntent = { user: caller.user.id, project: project.id, kind, target, expiresAt: Date.now() + siteIntentLifetime }
  const headers = new Headers({ "cache-control": "no-store" })
  headers.append("set-cookie", siteIntentSetCookie(id, intent, isSecure(request)))
  const url = `${project.url}${siteRoute}?${new URLSearchParams({ return: allowed.path, project: project.id, intent: id })}`
  return Response.json({ url, expiresAt: new Date(intent.expiresAt).toISOString() }, { headers, status: 201 })
}

async function intentVisit(request: Request, user: { id: string, name?: unknown, email?: unknown, emailVerified?: unknown } | null, visit: { app: string, state: string, only: string | null, id: string }): Promise<Response> {
  const secure = isSecure(request)
  const headers = new Headers({ "set-cookie": siteIntentSetCookie(visit.id, undefined, secure) })
  const intent = readSiteIntent(readCookie(request, siteIntentCookie(visit.id, secure)))
  if (!intent) return linkProblem(410, "This link from the Console expired, or another browser opened it. Start again from the Console.", headers)
  if (!user || intent.user !== user.id) return linkProblem(403, "Sign in to the Console as the member who started this, then start again from the Console.", headers)
  const db = useDatabase("default").db
  const [project] = visit.only === null || visit.only === intent.project
    ? await db.select({ id: consoleProjects.id, teamId: consoleProjects.teamId, url: consoleProjects.url }).from(consoleProjects).where(and(eq(consoleProjects.id, intent.project), projectNotInTrash)).limit(1)
    : []
  if (!project || project.url !== visit.app) return linkProblem(400, "This link from the Console is for another app. Start again from the Console.", headers)
  const resolved = await siteMemberCaller(project, user.id)
  if (!resolved) return linkProblem(403, "Only members of the team open the site from the Console.", headers)
  return (await signedActionVisit(resolved.caller, project, resolved.person, intent, visit, headers)).response
}

async function signedActionVisit(caller: ConsoleTeamCaller, project: { id: string, teamId: string }, person: ConsoleSitePerson, action: { kind: ConsoleSiteIntent["kind"], target: SiteTokenTarget }, visit: { state: string, id: string }, headers = new Headers()): Promise<{ response: Response, retryProject?: boolean }> {
  const target = await caller.projects.target(project.id)
  if (!target) return { response: linkProblem(404, "There is no such project, or VITEHUB_CONSOLE_SECRET changed since it was linked.", headers), retryProject: true }
  const allowed = await siteActionPath(caller, project.id, action.kind, action.target, target)
  if (!("path" in allowed)) return {
    response: linkProblem(allowed.status, `${allowed.message} (${allowed.code})`, headers),
    retryProject: allowed.retryProject === true,
  }
  const location = await signedLocation({ project: target.project, key: target.key, person, roles: [], state: visit.state, path: allowed.path, kind: action.kind, target: action.target, intent: visit.id })
  return { response: location instanceof Response ? location : seeOther(location, headers) }
}

function previewConsolePath(target: SiteTokenTarget): string {
  return `/content/${[target.collection!, ...target.id!.split("/")].map(encodeURIComponent).join("/")}?draft`
}

async function previewVisit(user: { id: string, name?: unknown, email?: unknown, emailVerified?: unknown } | null, visit: { app: string, state: string, only: string | null, id: string, target: SiteTokenTarget }): Promise<Response> {
  if (!user) return seeOther(`/open?${new URLSearchParams({ project: visit.app, path: previewConsolePath(visit.target), ...(visit.only ? { app: visit.only } : {}) })}`)
  const db = useDatabase("default").db
  const projects = await reachableUrlProjects(db, visit.app, user.id, visit.only)
  let unavailable: Response | undefined
  for (const project of projects) {
    const resolved = siteMemberCallerFromRow(project.teamId, user.id, project)
    if (!resolved) continue
    const { response, retryProject } = await signedActionVisit(resolved.caller, project, resolved.person, { kind: "preview", target: visit.target }, visit)
    if (visit.only || !retryProject) return response
    unavailable ??= response
  }
  return unavailable ?? linkProblem(403, "Only members of the team open the site from the Console.")
}

export const siteVisitRoute = withAnonymousAuthorization(() => true, async (request: Request, authorization) => {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { headers: { allow: "GET, HEAD" }, status: 405 })
  const query = new URL(request.url).searchParams
  const app = normalizeConsoleProjectUrl(query.get("app") ?? "") ?? (allowPrivateProjects() ? privateHttpProjectUrl(query.get("app") ?? "") : undefined)
  const state = query.get("state") ?? ""
  const path = query.get("return") || "/"
  const only = query.get("project")
  const intent = query.get("intent")
  if (!app || !isSiteStateHash(state) || !isSitePath(path) || (intent !== null && !isSiteIntent(intent))) return linkProblem(400, "This Site access link is malformed. Open the site again.")
  if (intent !== null && request.method !== "GET") return new Response(null, { headers: { allow: "GET" }, status: 405 })
  if (!isSecureOrigin(app)) return linkProblem(403, insecureSiteOriginMessage)
  const preview = readSiteVisitPreview(query)
  if (intent !== null && preview) return previewVisit(authorization.user, { app, state, only, id: intent, target: preview })
  if (intent !== null) return intentVisit(request, authorization.user, { app, state, only, id: intent })
  const db = useDatabase("default").db
  const secure = isSecure(request)
  const passes = readPassCookies(request, secure)
  const passFilter = only
    ? (passes.has(only) ? eq(consoleProjects.id, only) : undefined)
    : passes.size === 1
      ? eq(consoleProjects.id, passes.keys().next().value!)
      : passes.size > 1
        ? inArray(consoleProjects.id, sql`(select value from json_each(${JSON.stringify([...passes.keys()])}))`)
        : undefined
  if (passFilter) {
    const passProjects = await db.select({ id: consoleProjects.id, teamId: consoleProjects.teamId }).from(consoleProjects)
      .where(and(eq(consoleProjects.url, app), projectNotInTrash, passFilter))
      .orderBy(consoleProjects.createdAt, consoleProjects.id)
    for (const project of passProjects) {
      const pass = passes.get(project.id)
      const grant = pass ? await createConsoleSiteStore(db, project.id).pass(pass) : undefined
      if (!grant || !pass) continue
      const access = grant.kind === "guest" ? await guestAccess(project, grant) : grant.userId ? await memberAccess(project, grant.userId) : undefined
      if (!access) continue
      const visited = await visitLocation(project, access, state, path, new Headers({ "set-cookie": sitePassSetCookie(project.id, pass, secure) }))
      if (visited?.status === 303) await createConsoleSiteStore(db, project.id).issued(grant.id, access.roles)
      if (visited) return visited
    }
  }
  const userId = authorization.user?.id
  if (userId) {
    for (const project of await reachableUrlProjects(db, app, userId, only)) {
      const resolved = siteMemberCallerFromRow(project.teamId, userId, project)
      const access = resolved ? await memberAccess(project, userId, resolved) : undefined
      const visited = access ? await visitLocation(project, access, state, path) : undefined
      if (visited && access) {
        if (visited.status === 303) {
          const pass = await createConsoleSiteStore(db, project.id).rememberMember(access.person, access.roles, request.headers.get("user-agent") ?? "")
          visited.headers.append("set-cookie", sitePassSetCookie(project.id, pass, secure))
        }
        return visited
      }
    }
  }
  return seeOther(`/open?${new URLSearchParams({ project: app, site: path, visit: state, ...(only ? { app: only } : {}) })}`)
})

export async function openSiteLink(request: Request, kind: "invite" | "code" | "comments"): Promise<Response> {
  if (request.method !== "GET") return new Response(null, { headers: { allow: "GET" }, status: 405 })
  const url = new URL(request.url)
  const secret = url.pathname.split("/")[kind === "comments" ? 3 : 2] ?? ""
  const db = useDatabase("default").db
  const what = kind === "code" ? "code" : "invite"
  if (!/^[\w-]{43}$/.test(secret)) return linkProblem(404, `There is no such ${what}.`)
  let handoff: string | undefined
  let refusal: Response | undefined
  const opened = await openConsoleSiteLink(db, {
    kind,
    secret,
    userAgent: request.headers.get("user-agent") ?? "",
    allow: async (link) => {
      const project = { id: link.projectId, teamId: link.teamId }
      if (link.kind === "comments") return Boolean(await siteMember(db, project, link.createdBy))
      const projects = useConsoleProjects(project.teamId)
      const target = projects instanceof Response ? undefined : await projects.target(project.id)
      if (target && !isSecureOrigin(target.project.url)) {
        refusal = linkProblem(403, insecureSiteOriginMessage)
        return false
      }
      const allowed = link.kind === "invite"
        ? (await guestRoles(project, link.createdBy, link.roles ?? [], target)).length > 0
        : link.userId !== null && Boolean(await memberPolicy(project, link.userId, "visit", target))
      if (!allowed) return false
      handoff = target && await signSiteHandoff({ app: target.project.url, issuer: url.origin, project: project.id, path: link.path, key: target.key })
      if (!handoff) refusal = linkProblem(503, "The Console cannot start this Site access visit. Ask the Console operator to check the project link and Console origin.")
      return handoff !== undefined
    },
  })
  if (refusal) return refusal
  if (opened === "forbidden") return linkProblem(403, `The person of this ${what} can no longer give access to this site from the Console.`)
  if (opened && handoff) {
    return seeOther(handoff, new Headers({ "set-cookie": sitePassSetCookie(opened.projectId, opened.pass, isSecure(request)) }))
  }
  const [project] = opened ? await db.select().from(consoleProjects).where(and(eq(consoleProjects.id, opened.projectId), projectNotInTrash)).limit(1) : []
  if (opened && project) {
    const destination = new URL(project.url)
    destination.searchParams.set("comment", "")
    return seeOther(destination.href, new Headers({ "set-cookie": sitePassSetCookie(project.id, opened.pass, isSecure(request), "comments", opened.expiresAt) }))
  }
  return linkProblem(410, `This ${what} was already opened, revoked, or it expired. Ask for a new one.`)
}

const siteRoutes = new Set(["GET ", "POST invites", "DELETE invites/:item", "POST codes", "DELETE sessions/:item", "POST token", "POST open"])

function pathOf(value: unknown): string | undefined {
  if (value === undefined) return "/"
  return typeof value === "string" && isSitePath(value) ? value : undefined
}

function nameOf(caller: ConsoleTeamCaller): string {
  return caller.user.name ?? caller.user.email ?? "Console member"
}

export async function consoleSiteRoute(request: Request, caller: ConsoleTeamCaller, operationSurface?: ConsoleCallOptions["surface"]): Promise<Response> {
  const url = new URL(request.url)
  const match = /^\/api\/projects\/([^/]+)\/(site|comments-access)(?:\/([^/]+)(?:\/([^/]+))?)?\/?$/.exec(url.pathname)
  if (!match) return consoleProblem(404, "NOT_FOUND", "Not found.")
  const [, rawId, surface, section = "", rawItem] = match
  const hosted = surface === "comments-access"
  const item = rawItem ? decodeURIComponent(rawItem) : undefined
  const route = `${request.method} ${section}${item ? "/:item" : ""}`
  if (!siteRoutes.has(route)) return consoleProblem(404, "NOT_FOUND", "Not found.")
  if (hosted && (route === "POST codes" || route === "POST token" || route === "POST open")) return consoleProblem(404, "NOT_FOUND", "Not found.")
  const project = await caller.projects.get(decodeURIComponent(rawId!))
  if (!project) return projectNotFound()
  if (!hosted && request.method === "POST" && !isSecureOrigin(project.url)) return consoleProblem(403, "CONSOLE_SITE_ORIGIN_INSECURE", insecureSiteOriginMessage)
  if (hosted && !memberSectionMode(caller, project.id, "comments")) return consoleProblem(403, "CONSOLE_SITE_FORBIDDEN", "Your access to this app does not include Comments.")
  if (hosted && route !== "GET " && !canManageProjects(caller)) return consoleProblem(403, "CONSOLE_SITE_FORBIDDEN", "Only owners and admins of the team invite and remove Comments guests.")
  if (route === "POST open") return openSiteIntent(request, caller, project)
  const db = useDatabase("default").db
  const store = createConsoleSiteStore(db, project.id, hosted ? "comments" : "site")
  const body: unknown = request.method === "POST" ? await request.json().catch(() => undefined) : undefined
  const origin = url.origin
  if (route === "POST token") {
    const target = await caller.projects.target(project.id)
    if (!target) return projectNotFound()
    const [policy, person, commentsAgent] = await Promise.all([
      sitePolicy(caller, project.id, "visit", operationSurface, target),
      siteMember(db, project, caller.user.id),
      memberCommentsAgent(caller, target.project, target),
    ])
    if (policy instanceof Response) return policy
    const path = pathOf(field(body, "path"))
    const state = field(body, "state")
    if (!path || typeof state !== "string" || !isSiteStateHash(state)) return consoleProblem(400, "CONSOLE_SITE_TOKEN_INVALID", "Send { \"path\": \"/docs\", \"state\": \"<the state hash of the app>\" }.")
    if (!person) return consoleProblem(403, "CONSOLE_SITE_FORBIDDEN", "Only members of the team open the site from the Console.")
    const roles = siteMemberRoles(policy)
    const location = await signedLocation({ project: target.project, key: target.key, person, roles, state, path, commentsAgent })
    if (location instanceof Response) return location
    const secure = isSecure(request)
    const existing = readCookie(request, sitePassCookie(project.id, secure))
    const grant = existing ? await store.pass(existing, person.id) : undefined
    if (grant) await store.issued(grant.id, roles)
    const pass = grant && existing ? existing : await store.rememberMember(person, roles, request.headers.get("user-agent") ?? "")
    const response = consoleJson({ url: location })
    response.headers.append("set-cookie", sitePassSetCookie(project.id, pass, secure))
    return response
  }
  const policy: SiteAccessPolicy | Response = hosted
    ? { write: true, roles: hostedCommentGuestRoles }
    : await sitePolicy(caller, project.id, route === "GET " ? "list" : "manage", operationSurface)
  if (policy instanceof Response) return policy
  switch (route) {
    case "GET ": {
      const consoleRole = hosted ? [] : siteAccessRoles.filter(role => role.id === siteConsoleRole)
      const [sessions, invites] = await Promise.all([store.sessions(), store.invites()])
      return consoleJson({ sessions, invites, grants: [...consoleRole, ...policy.roles.filter(role => role.id !== siteConsoleRole)] })
    }
    case "POST invites": {
      const name = field(body, "name")
      const grants = field(body, "grants")
      const days = field(body, "expiresInDays") ?? 7
      const path = hosted ? "/" : pathOf(field(body, "path"))
      if (typeof name !== "string" || !name.trim() || name.trim().length > siteGuestNameLength) return consoleProblem(400, "CONSOLE_SITE_INVITE_INVALID", `Give the guest a name of 1 to ${siteGuestNameLength} characters. It is the author of their comments.`)
      if (!Array.isArray(grants) || !grants.every(grant => typeof grant === "string")) return consoleProblem(400, "CONSOLE_SITE_INVITE_INVALID", "Send the roles of the guest as \"grants\", such as [\"comments-write\"].")
      if (!siteInviteDays.some(allowed => allowed === days)) return consoleProblem(400, "CONSOLE_SITE_INVITE_INVALID", `An invite lasts ${siteInviteDays.join(", ")} days.`)
      if (!path) return consoleProblem(400, "CONSOLE_SITE_INVITE_INVALID", "Use a path of the app, such as /runs/42.")
      const roles = readGuestRoles(grants.filter(grant => typeof grant === "string"), policy)
      if ("error" in roles) return consoleProblem(400, "CONSOLE_SITE_INVITE_INVALID", roles.error)
      const { secret, invite } = await store.invite({ name: name.trim(), roles, days: Number(days), path, createdBy: { id: caller.user.id, name: nameOf(caller) } })
      return consoleJson({ url: `${origin}${hosted ? "/comments/invite" : "/i"}/${secret}`, expiresAt: invite.expiresAt, invite }, 201)
    }
    case "DELETE invites/:item":
      return await store.revokeInvite(item!) ? consoleJson({ revoked: true }) : consoleProblem(404, "CONSOLE_SITE_INVITE_NOT_FOUND", "No open invite has this id. It was opened, revoked, or it expired.")
    case "POST codes": {
      const path = pathOf(field(body, "path"))
      if (!path) return consoleProblem(400, "CONSOLE_SITE_CODE_INVALID", "Use a path of the app, such as /runs/42.")
      const code = await store.code({ userId: caller.user.id, path, createdBy: { id: caller.user.id, name: nameOf(caller) } })
      return consoleJson({ url: `${origin}/go/${code.secret}`, expiresAt: code.expiresAt }, 201)
    }
    case "DELETE sessions/:item": {
      const revoked = await store.revoke(item!)
      return revoked ? consoleJson({ revoked: true, ...(!hosted ? { removedUser: revoked.kind === "guest" } : {}) }) : consoleProblem(404, "CONSOLE_SITE_SESSION_NOT_FOUND", "No browser has this pass. It was revoked, or it expired.")
    }
    default:
      return consoleProblem(404, "NOT_FOUND", "Not found.")
  }
}

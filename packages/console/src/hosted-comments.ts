import { and, eq, gt, isNotNull, isNull, sql } from "drizzle-orm"

import { encodeConsoleBase64url } from "@vite-hub/internal/console-signature"
import { readBoundedHttpBody } from "@vite-hub/internal/http-request"
import { failureStatus, operationErrorOf, operationInputJsonSchema } from "@vite-hub/internal/operations"
import { getCloudflareEnv, runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { siteAccessRoles } from "@vite-hub/internal/site-token"
import { authSqliteSchema } from "vite-hub/auth/schema"
import { commentsRoleAllows, defineComments } from "vite-hub/comments"
import { createCommentsHandler } from "vite-hub/comments/runtime"
import { commentActions, commentsOperations, hostedCommentNoticeRoom, hostedCommentsChangeNotice, hostedCommentsEndedNotice, hostedCommentsNoticeDefinition, installComments } from "vite-hub/comments/server"
import { isRealtimeAvailable, useRealtime } from "vite-hub/realtime/server"
import { createRegistry } from "whocalls"

import { isPasskeyEmail } from "./accounts.ts"
import { consoleErrorDiagnostics } from "./error-diagnostics.ts"
import { renderHostedCommentsSignIn } from "./hosted-comments-page.ts"
import { consoleHostedCommentTables } from "./hosted-comments-schema.ts"
import {
  consoleCommentSessions,
  endHostedCommentsSession,
  endHostedCommentsSessions,
  hostedCommentsTokenSession,
  isHostedCommentsSecret,
  isHostedCommentsVerifier,
  issueHostedCommentsCode,
  redeemHostedCommentsCode,
} from "./hosted-comments-session.ts"
import { consoleMemberApps, memberAppColumns, memberPolicyFor, memberReaches, memberSectionMode, sectionModeIn } from "./member-apps.ts"
import { consoleHandledOperation } from "./operation-registry.ts"
import { consoleProjects, projectNotInTrash } from "./projects.ts"
import { consoleSiteGrants, createConsoleSiteStore, siteMemberAccess, sitePassCookie, sitePassSetCookie } from "./site-access.ts"

import type { Diagnostic } from "nostics"
import type { CommentAction, CommentsUser, CommentSubject, CommentThread } from "vite-hub/comments"
import type { CommentsCaller, CommentsDatabase } from "vite-hub/comments/server"
import type { RealtimeAuthorizeContext, RealtimePresenceDefinition, RealtimeUser } from "vite-hub/realtime"
import type { HostedCommentsHolder, HostedCommentsSessionRow } from "./hosted-comments-session.ts"
import type { MemberAppRow } from "./member-apps.ts"
import type { ConsoleDatabase, ConsoleProject } from "./projects.ts"
import type { ConsoleSiteGrantRow } from "./site-access.ts"

interface HostedCommentsPerson {
  id: string
  name: string
  email?: string
  image?: string
  guest?: true
  roles: readonly string[]
}

type HostedProject = Pick<ConsoleProject, "id" | "url" | "teamId">

export const hostedCommentGuestRoles = siteAccessRoles.filter(role => ["comments-read", "comments-write", "comments-resolve"].includes(role.id))
const hostedCommentsRoles = hostedCommentGuestRoles.map(role => role.id)

const commentsRoute = "/_vitehub/comments"
const maximumRequestBytes = 1024 * 1024
const maximumRedeemBytes = 4 * 1024
const noStore = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" }
const people = new WeakMap<Request, CommentsUser>()
interface HostedComments {
  handler: ReturnType<typeof createCommentsHandler>
  runtime: CommentsCaller["runtime"]
}
const installed = new WeakMap<ConsoleDatabase, Map<string, HostedComments>>()
const apiRoutes: readonly [string, RegExp][] = [
  ["GET", /^\/session$/],
  ["GET", /^\/threads$/],
  ["POST", /^\/threads$/],
  ["GET", /^\/scopes\/[^/]+\/threads\/\d+$/],
  ["GET", /^\/threads\/[^/]+$/],
  ["POST", /^\/threads\/[^/]+\/comments$/],
  ["POST", /^\/threads\/[^/]+\/(?:resolve|reopen)$/],
]

function mountOf(url: string): string {
  return new URL(url).pathname.replace(/\/+$/, "")
}

function onMount(mount: string, subject: CommentSubject | undefined, action: CommentAction): boolean {
  if (!subject) return action === "read"
  return subject.kind === "page" && (subject.id === mount || subject.id.startsWith(`${mount}/`))
}

function userOf(person: HostedCommentsPerson): CommentsUser {
  const { roles, ...user } = person
  return { ...user, role: roles.join(",") }
}

function hostedComments(db: ConsoleDatabase, project: Pick<ConsoleProject, "id" | "url">): HostedComments {
  const projects = installed.get(db) ?? new Map<string, HostedComments>()
  installed.set(db, projects)
  const cacheKey = `${project.id} ${project.url}`
  const cached = projects.get(cacheKey)
  if (cached) return cached
  const mount = mountOf(project.url)
  const comments = defineComments({
    identify: ({ event }) => event instanceof Request ? people.get(event) ?? null : null,
    authorize: ({ user, action, thread, subject }) => commentsRoleAllows(user, action) && onMount(mount, thread?.subject ?? subject, action),
  })
  // SAFETY: the Console Database is a Drizzle SQLite Database: libSQL, D1, or the Database of a ViteHub app.
  const database = db as unknown as CommentsDatabase
  const runtime = installComments(comments, {
    database,
    tables: consoleHostedCommentTables,
    tenant: { tenant: project.id },
    realtime: async () => ({ notifyCommentsChange: thread => notifyHostedSessions(db, project.id, thread) }),
  })
  const hosted = { handler: createCommentsHandler({ comments, realtime: isRealtimeAvailable(), attachments: false }), runtime }
  projects.set(cacheKey, hosted)
  return hosted
}

function problem(status: number, diagnostic: Diagnostic<unknown>): Response {
  const { code, docs, fix, why } = diagnostic
  return Response.json({ error: { code, why, fix, docs } }, { status, headers: noStore })
}

function pageProblem(status: number, diagnostic: Diagnostic<unknown>): Response {
  const headers = { ...noStore, "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "x-frame-options": "DENY" }
  return new Response(`${diagnostic.why}\n\n${diagnostic.fix ?? ""}\n`, { status, headers })
}

const refused = (reason: string) => consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_REQUEST_REFUSED({ reason })
const notFound = () => problem(404, consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_NOT_FOUND())

async function projectOf(db: ConsoleDatabase, id: string): Promise<HostedProject | undefined> {
  const [project] = await db.select({ id: consoleProjects.id, url: consoleProjects.url, teamId: consoleProjects.teamId })
    .from(consoleProjects).where(and(eq(consoleProjects.id, id), projectNotInTrash)).limit(1)
  return project
}

function projectIdOf(pathname: string, route: "authorize" | "redeem" | "api"): { id: string, rest: string } | undefined {
  const match = /^\/comments\/([^/]+)\/([^/]+)(\/.*)?$/.exec(pathname)
  if (!match || match[2] !== route || (route !== "api" && match[3])) return undefined
  try {
    return { id: decodeURIComponent(match[1]!), rest: match[3] ?? "/" }
  }
  catch {
    return undefined
  }
}

function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const separator = part.indexOf("=")
    if (separator !== -1 && part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim()
  }
  return undefined
}

async function grantPerson(db: ConsoleDatabase, project: HostedProject, grant: ConsoleSiteGrantRow, now: number): Promise<HostedCommentsPerson | undefined> {
  if (grant.kind !== "comments" || grant.projectId !== project.id || grant.revokedAt !== null || grant.expiresAt <= now) return undefined
  const inviter = await siteMemberAccess(db, project, grant.createdBy)
  if (!inviter || memberSectionMode(inviter.policy, project.id, "comments") !== "write") return undefined
  const roles = hostedRolesOfGrant(grant.roles)
  return roles.length ? { id: `guest:${grant.id}`, name: grant.name, roles, guest: true } : undefined
}

function hostedRolesOfGrant(roles: readonly string[]): string[] {
  return hostedCommentsRoles.filter(role => roles.includes(role))
}

function hostedMode(member: { role: string | null } & MemberAppRow, projectId: string) {
  return member.role === null ? undefined : memberSectionMode(memberPolicyFor(member.role.split(",").map(role => role.trim()), member), projectId, "comments")
}

async function hostedMember(db: ConsoleDatabase, project: HostedProject, userId: string): Promise<HostedCommentsPerson | undefined> {
  const member = await siteMemberAccess(db, project, userId)
  if (!member) return undefined
  const mode = memberSectionMode(member.policy, project.id, "comments")
  if (!mode) return undefined
  return { ...member.person, roles: mode === "read" ? ["comments-read"] : hostedCommentsRoles }
}

async function holderPerson(db: ConsoleDatabase, project: HostedProject, holder: HostedCommentsHolder, now: number): Promise<HostedCommentsPerson | undefined> {
  if (holder.grantId) {
    const [grant] = await db.select().from(consoleSiteGrants).where(eq(consoleSiteGrants.id, holder.grantId)).limit(1)
    return grant && await grantPerson(db, project, grant, now)
  }
  return holder.userId ? hostedMember(db, project, holder.userId) : undefined
}

function fixedCodeDestination(project: HostedProject, value: string | null): URL | undefined {
  const site = new URL(project.url)
  site.search = ""
  site.hash = ""
  if (value === null) return site
  let target: URL
  try {
    target = new URL(value)
  }
  catch {
    return undefined
  }
  if (/[?#]/.test(value) || target.username || target.password) return undefined
  const path = target.pathname.replace(/\/+$/, "")
  return target.origin === site.origin && path === mountOf(project.url) ? site : undefined
}

/**
 * `GET /comments/<project>/authorize?challenge=<S256 challenge>[&return=<URL>]`: the top-level Console page that
 * signs the embed in. It finds the person: a signed-in member of the project's team (`userId`), or the Site access
 * pass cookie of the browser for the project. Then it writes a one-time code for the PKCE challenge and sends the
 * browser to `<project URL>#vhc=<code>`. A person who is not signed in gets the sign-in page.
 */
export async function authorizeHostedComments(request: Request, options: { db: ConsoleDatabase, userId?: string | null, now?: number }): Promise<Response> {
  const { db } = options
  const now = options.now ?? Date.now()
  if (request.method !== "GET") return new Response(null, { headers: { allow: "GET" }, status: 405 })
  const mode = request.headers.get("sec-fetch-mode")
  if (mode && mode !== "navigate") return pageProblem(403, refused("open the sign-in as a page of the browser, not with fetch()."))
  const url = new URL(request.url)
  const route = projectIdOf(url.pathname, "authorize")
  const project = route && await projectOf(db, route.id)
  if (!project) return pageProblem(404, consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_NOT_FOUND())
  const challenge = url.searchParams.get("challenge")
  if (!isHostedCommentsSecret(challenge)) return pageProblem(400, refused("`challenge` is not a PKCE S256 challenge: 43 base64url characters."))
  const target = fixedCodeDestination(project, url.searchParams.get("return"))
  if (!target) return pageProblem(400, consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_RETURN_INVALID({ site: project.url }))
  const headers = new Headers(noStore)
  let holder: HostedCommentsHolder | undefined
  if (options.userId && await hostedMember(db, project, options.userId)) holder = { userId: options.userId, grantId: null }
  else {
    const secure = url.protocol === "https:"
    const pass = readCookie(request, sitePassCookie(project.id, secure, "comments"))
    const grant = pass ? await createConsoleSiteStore(db, project.id, "comments").pass(pass) : undefined
    if (pass && grant && await grantPerson(db, project, grant, now)) {
      holder = { userId: grant.userId, grantId: grant.id }
      headers.set("set-cookie", sitePassSetCookie(project.id, pass, secure, "comments", grant.expiresAt))
    }
  }
  if (!holder) return renderHostedCommentsSignIn({ site: new URL(project.url).host, state: options.userId ? "forbidden" : "sign-in" })
  const code = await issueHostedCommentsCode(db, { projectId: project.id, holder, challenge, now })
  if (url.searchParams.has("linked")) target.searchParams.set("vhp", project.id)
  target.hash = `vhc=${code}`
  headers.set("location", target.href)
  return new Response(null, { headers, status: 303 })
}

function refusedCall(request: Request, consoleOrigin: string): Response | undefined {
  if (request.headers.has("cookie")) return problem(403, refused("it carries cookies. Call the Console with `credentials: \"omit\"`."))
  const site = request.headers.get("sec-fetch-site")
  if (site && site !== "same-origin") return problem(403, refused(`it came from another origin (Sec-Fetch-Site: ${site}).`))
  const origin = request.headers.get("origin")
  if (origin !== null && origin !== consoleOrigin) return problem(403, refused(`its Origin ${origin} is not the Console.`))
  const type = request.headers.get("content-type")
  if (type !== null && !/^application\/json(?:;|$)/i.test(type)) return problem(415, refused("its body is not JSON."))
  return undefined
}

/**
 * `POST /comments/<project>/redeem` with `{ "code": "<code>", "verifier": "<PKCE verifier>" }`: the embed of the
 * Console origin uses the code of `#vhc=` once and gets `{ "token": "<bearer token>" }` for the Comments API. It needs
 * the verifier of the challenge, so only the embed that started the sign-in gets the token.
 */
export async function redeemHostedComments(request: Request, options: { db: ConsoleDatabase, now?: number }): Promise<Response> {
  const { db } = options
  const now = options.now ?? Date.now()
  if (request.method !== "POST") return new Response(null, { headers: { allow: "POST" }, status: 405 })
  const url = new URL(request.url)
  const route = projectIdOf(url.pathname, "redeem")
  if (!route) return notFound()
  const blocked = refusedCall(request, url.origin)
  if (blocked) return blocked
  if (request.headers.get("content-type") === null) return problem(415, refused("its body is not JSON."))
  const body = await readBoundedHttpBody(request, maximumRedeemBytes)
  if (!body) return problem(413, refused("its body exceeds 4 KiB."))
  let input: unknown
  try {
    input = JSON.parse(new TextDecoder().decode(body))
  }
  catch {
    input = undefined
  }
  const code: unknown = input instanceof Object ? Reflect.get(input, "code") : undefined
  const verifier: unknown = input instanceof Object ? Reflect.get(input, "verifier") : undefined
  if (!isHostedCommentsSecret(code) || !isHostedCommentsVerifier(verifier)) return problem(400, refused("send { \"code\": \"<code of #vhc>\", \"verifier\": \"<PKCE verifier>\" }."))
  const project = await projectOf(db, route.id)
  if (!project) return notFound()
  const redeemed = await redeemHostedCommentsCode(db, { projectId: project.id, code, verifier, now })
  if (!redeemed) return problem(400, consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_CODE_INVALID())
  if (!await holderPerson(db, project, redeemed.session, now)) {
    await endHostedCommentsSession(db, redeemed.session.id)
    return problem(403, consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_ACCESS_ENDED())
  }
  return Response.json({ token: redeemed.token }, { headers: noStore })
}

async function sha256Base64url(value: string): Promise<string> {
  return encodeConsoleBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))))
}

async function resolveHostedCommentsApiContext(db: ConsoleDatabase, projectId: string, request: Request, now: number): Promise<{ person: HostedCommentsPerson, project: HostedProject } | Response> {
  const token = /^Bearer ([\w-]+)$/.exec(request.headers.get("authorization") ?? "")?.[1]
  const tokenHash = isHostedCommentsSecret(token) ? await sha256Base64url(token) : undefined
  const { member, user } = authSqliteSchema
  const session = consoleCommentSessions
  const grant = consoleSiteGrants
  const accessUser = sql`case when ${session.grantId} is null then ${session.userId} else ${grant.createdBy} end`
  const sessionJoin = tokenHash
    ? and(eq(session.projectId, consoleProjects.id), eq(session.tokenHash, tokenHash), gt(session.expiresAt, now))
    : sql`0`
  const [row] = await db.select({
    projectId: consoleProjects.id,
    projectUrl: consoleProjects.url,
    projectTeamId: consoleProjects.teamId,
    sessionId: session.id,
    sessionUserId: session.userId,
    sessionGrantId: session.grantId,
    grantId: grant.id,
    grantProjectId: grant.projectId,
    grantKind: grant.kind,
    grantName: grant.name,
    grantRoles: grant.roles,
    grantExpiresAt: grant.expiresAt,
    grantRevokedAt: grant.revokedAt,
    memberRole: member.role,
    userId: user.id,
    userEmail: user.email,
    userImage: user.image,
    userName: user.name,
    ...memberAppColumns,
  }).from(consoleProjects)
    .leftJoin(session, sessionJoin)
    .leftJoin(grant, eq(grant.id, session.grantId))
    .leftJoin(member, and(eq(member.organizationId, consoleProjects.teamId), eq(member.userId, accessUser), memberReaches(consoleProjects.id)))
    .leftJoin(user, eq(user.id, member.userId))
    .leftJoin(consoleMemberApps, eq(consoleMemberApps.memberId, member.id))
    .where(and(eq(consoleProjects.id, projectId), projectNotInTrash))
    .limit(1)
  if (!row) return notFound()
  if (!tokenHash || !row.sessionId) return problem(401, consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_TOKEN_INVALID())
  const project: HostedProject = { id: row.projectId, teamId: row.projectTeamId, url: row.projectUrl }
  const mode = row.userId ? hostedMode({ projectIds: row.projectIds, projectSections: row.projectSections, role: row.memberRole, writeEveryApp: row.writeEveryApp }, project.id) : undefined
  let person: HostedCommentsPerson | undefined
  if (row.sessionGrantId) {
    if (row.grantId && row.grantKind === "comments" && row.grantProjectId === project.id && row.grantRevokedAt === null && row.grantExpiresAt !== null && row.grantExpiresAt > now && mode === "write") {
      const roles = hostedRolesOfGrant(row.grantRoles ?? [])
      if (roles.length) person = { guest: true, id: `guest:${row.grantId}`, name: row.grantName ?? "", roles }
    }
  }
  else if (row.sessionUserId && mode) {
    const email = row.userEmail && !isPasskeyEmail(row.userEmail) ? row.userEmail : undefined
    person = {
      id: row.sessionUserId,
      name: row.userName || email || "Member",
      ...(email ? { email } : {}),
      ...(row.userImage ? { image: row.userImage } : {}),
      roles: mode === "read" ? ["comments-read"] : hostedCommentsRoles,
    }
  }
  if (person) return { person, project }
  await endHostedCommentsSession(db, row.sessionId)
  return problem(403, consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_ACCESS_ENDED())
}

/**
 * `/comments/<project>/api/<route>`: the Comments API of the project for the embed, such as `GET …/api/session` and
 * `POST …/api/threads`. Each call is a same-origin call of the Console with `Authorization: Bearer <token>` from
 * `redeem`, without cookies, and with a JSON body. Each call checks the token, the project, and the membership or the
 * pass again. Only the routes of the overlay answer, and threads stay on pages under the URL of the project.
 */
export async function handleHostedCommentsApi(request: Request, options: { db: ConsoleDatabase, now?: number }): Promise<Response> {
  const { db } = options
  const now = options.now ?? Date.now()
  const url = new URL(request.url)
  const route = projectIdOf(url.pathname, "api")
  if (!route) return notFound()
  const path = route.rest.replace(/\/+$/, "") || "/"
  if (!apiRoutes.some(([method, pattern]) => method === request.method && pattern.test(path))) {
    return problem(404, consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_NOT_FOUND())
  }
  const blocked = refusedCall(request, url.origin)
  if (blocked) return blocked
  const resolved = await resolveHostedCommentsApiContext(db, route.id, request, now)
  if (resolved instanceof Response) return resolved
  const { person, project } = resolved
  const user = userOf(person)
  const body = await readBoundedHttpBody(request, maximumRequestBytes)
  if (!body) return problem(413, refused("its body exceeds 1 MiB."))
  const site = new URL(project.url)
  const forwarded = new Request(`${site.origin}${mountOf(project.url)}${commentsRoute}${path === "/" ? "" : path}${url.search}`, {
    method: request.method,
    ...(body.byteLength ? { body, headers: { "content-type": "application/json" } } : {}),
  })
  people.set(forwarded, user)
  const response = await hostedComments(db, project).handler.fetch(forwarded)
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(noStore)) headers.set(name, value)
  return new Response(response.body, { headers, status: response.status, statusText: response.statusText })
}

const siteOperations = new Map(commentsOperations
  .filter(operation => ["comments.threads", "comments.get", "comments.reply", "comments.resolve", "comments.reopen"].includes(operation.name))
  .map(operation => [operation.name, operation]))

type ResolveEntry = Parameters<typeof commentActions.resolveThreads>[0][number]

/** The answer of one operation on a site, in the shape of the answer of a linked app. */
export type HostedCommentsOperationResult =
  | { ok: true, status: number, value: unknown }
  | { ok: false, status: number, error: { code?: string, message: string, fix?: string } }

function failure(status: number, diagnostic: Diagnostic<unknown>): HostedCommentsOperationResult {
  const { code, fix, why } = diagnostic
  return { error: { code, message: why, ...(fix ? { fix } : {}) }, ok: false, status }
}

function siteOperationsFor(readsOnly: boolean) {
  return [...siteOperations.values()].filter(operation => !readsOnly || operation.kind === "read")
}

function siteProject(project: Pick<ConsoleProject, "label" | "url">, readsOnly: boolean): Record<string, unknown> {
  return { protocol: 1, name: project.label ?? new URL(project.url).host, sections: ["comments"], operations: siteOperationsFor(readsOnly).map(operation => operation.name) }
}

function siteReference(readsOnly: boolean): Record<string, unknown>[] {
  return siteOperationsFor(readsOnly).map((operation) => {
    const { $schema: _schema, ...input } = operationInputJsonSchema(operation)
    return { name: operation.name, kind: operation.kind, description: operation.description, input }
  })
}

async function runSiteOperation(name: string, input: unknown, who: CommentsCaller): Promise<unknown> {
  if (name === "comments.get") {
    return commentActions.get(input as Parameters<typeof commentActions.get>[0], who)
  }
  if (name === "comments.threads") {
    // SAFETY: The registry checked the input with the schema of comments.threads.
    return commentActions.threads(input as Parameters<typeof commentActions.threads>[0], who)
  }
  if (name === "comments.reply") {
    // SAFETY: The registry checked the input with the schema of comments.reply.
    return (await commentActions.reply(input as Parameters<typeof commentActions.reply>[0], who, { allowResolved: true })).thread
  }
  if (name === "comments.resolve") {
    // SAFETY: The registry checked the input with the schema of comments.resolve.
    const resolve = input as ResolveEntry | { threads: ResolveEntry[] }
    if ("threads" in resolve) return commentActions.resolveThreads(resolve.threads, who)
    return (await commentActions.resolveThreads([resolve], who))[0]
  }
  // SAFETY: The registry checked the input with the schema of comments.reopen.
  return commentActions.setStatus(input as Parameters<typeof commentActions.setStatus>[0], who, "open")
}

const siteRegistry = createRegistry([...siteOperations.values()].map(operation => consoleHandledOperation<CommentsCaller>(operation, async (input, who) => {
  try {
    return await runSiteOperation(operation.name, input, who)
  }
  catch (error) {
    throw operationErrorOf(error)
  }
})), { callers: ["mcp", "ui"], name: "vitehub-console", version: "0.0.0" })

/**
 * Run an operation of a site project for a member of its team, on the comments that the Console keeps for the site.
 * A site has `project.get` and the comment operations that an Agent uses: `comments.threads`, `comments.get`, `comments.reply`,
 * `comments.resolve`, and `comments.reopen`. They take the input and give the answer of the same operations of a
 * linked app. With `readOnly`, only the operations that read run. `sections` are the member's section limits for the
 * site: without `comments` no operation runs, and with `comments:read` only the operations that read run and appear.
 */
export async function runHostedCommentsOperation(db: ConsoleDatabase, project: HostedProject & Pick<ConsoleProject, "label">, input: { userId: string, operation: string, input: unknown, readOnly?: boolean, reference?: boolean, sections?: readonly string[] | null }): Promise<HostedCommentsOperationResult> {
  const mode = sectionModeIn(input.sections, "comments")
  if (!mode) return { error: { code: "CONSOLE_ACCESS_DENIED", message: "Your access to this site does not include Comments.", fix: "Ask an owner or admin of the team to give you Comments for this app in Members." }, ok: false, status: 403 }
  const readsOnly = mode === "read" || input.readOnly === true
  if (input.operation === "project.get") {
    return { ok: true, status: 200, value: { ...siteProject(project, readsOnly), ...(input.reference ? { reference: siteReference(readsOnly) } : {}) } }
  }
  const operation = siteOperations.get(input.operation)
  if (!operation) {
    return failure(404, consoleErrorDiagnostics.CONSOLE_SITE_OPERATION_UNSUPPORTED({ operation: input.operation, operations: ["project.get", ...siteOperations.keys()].join(", ") }))
  }
  if (readsOnly && operation.kind !== "read") {
    return { error: { code: "WHOCALLS_READ_ONLY", message: `${operation.name} is a ${operation.kind} operation and this call is read-only.` }, ok: false, status: 403 }
  }
  const member = await hostedMember(db, project, input.userId)
  if (!member) return failure(403, consoleErrorDiagnostics.CONSOLE_HOSTED_COMMENTS_ACCESS_ENDED())
  const who: CommentsCaller = { runtime: hostedComments(db, project).runtime, user: userOf(member), gate: {}, console: true }
  const result = await siteRegistry.call(operation.name, input.input ?? {}, { app: who, caller: input.reference ? "mcp" : "ui" })
  if (result.ok) return { ok: true, status: 200, value: result.output ?? null }
  const { code, fix, status, why } = result.failure
  return { error: { code, message: why, ...(fix ? { fix } : {}) }, ok: false, status: status ?? failureStatus(code) }
}

function roomProjectId(documentId: string | null): string | undefined {
  const match = documentId === null ? null : /^projects\/([^/]+)$/.exec(documentId)
  if (!match) return undefined
  try {
    return decodeURIComponent(match[1]!)
  }
  catch {
    return undefined
  }
}

async function mayRead(db: ConsoleDatabase, project: HostedProject, session: HostedCommentsSessionRow, now: number): Promise<boolean | undefined> {
  const person = await holderPerson(db, project, session, now)
  return person && commentsRoleAllows(userOf(person), "read")
}

function hostedNoticeSessions(db: ConsoleDatabase, projectId: string) {
  const { member, user } = authSqliteSchema
  const session = consoleCommentSessions
  const grant = consoleSiteGrants
  const accessUser = sql`case when ${session.grantId} is null then ${session.userId} else ${grant.createdBy} end`
  return db.select({
    id: session.id,
    expiresAt: session.expiresAt,
    hasGrant: isNotNull(session.grantId).mapWith(Boolean),
    grantExpiresAt: grant.expiresAt,
    grantRoles: grant.roles,
    member: user.id,
    role: member.role,
    ...memberAppColumns,
  }).from(session)
    .innerJoin(consoleProjects, and(eq(consoleProjects.id, session.projectId), projectNotInTrash))
    .leftJoin(grant, and(eq(grant.id, session.grantId), eq(grant.projectId, session.projectId), eq(grant.kind, "comments"), isNull(grant.revokedAt)))
    .leftJoin(member, and(eq(member.organizationId, consoleProjects.teamId), eq(member.userId, accessUser), memberReaches(consoleProjects.id)))
    .leftJoin(user, eq(user.id, member.userId))
    .leftJoin(consoleMemberApps, eq(consoleMemberApps.memberId, member.id))
    .where(and(eq(session.projectId, projectId), isNotNull(session.tokenHash)))
}

async function notifyHostedSessions(db: ConsoleDatabase, projectId: string, thread: Pick<CommentThread, "subject">): Promise<void> {
  const room = hostedCommentNoticeRoom(projectId)
  const ended: string[] = []
  const readers: string[] = []
  for (const session of await hostedNoticeSessions(db, projectId)) {
    const expiresAt = Math.min(session.expiresAt, session.hasGrant ? session.grantExpiresAt ?? 0 : Infinity)
    const mode = hostedMode(session, projectId)
    const readable = session.hasGrant ? mode === "write" && hostedRolesOfGrant(session.grantRoles ?? []).length : mode
    if (!session.member || expiresAt <= Date.now() || !readable) {
      ended.push(session.id)
    }
    else {
      readers.push(session.id)
    }
  }
  await Promise.all([
    readers.length && useRealtime(hostedCommentsNoticeDefinition).room(room).notify(hostedCommentsChangeNotice(thread.subject), { users: readers }),
    ended.length && endHostedCommentsSessions(db, ended).then(() => useRealtime(hostedCommentsNoticeDefinition).room(room).notify(hostedCommentsEndedNotice, { users: ended })),
  ])
}

const joiningSessions = new WeakMap<Request, HostedCommentsSessionRow>()

/**
 * The Realtime Definition of the notice rooms of Hosted Comments sites. Each project has one room, named by
 * `hostedCommentNoticeRoom()`, and each session of the project has its own copy of it. The embed frame joins with its
 * token in `?token=`. Only a live token of the project of the room, whose holder may read comments, joins it. The rooms
 * hold no document and no presence: only the server sends to them, after each change of a thread. Before each notice it
 * checks the expiry and the pass or the membership of each session again. It ends a session that expired or lost
 * access and sends it `{ type: "ended" }` instead, so its page closes the socket and drops the token.
 */
export function hostedCommentsRealtime(database: () => ConsoleDatabase, options: { now?: () => number } = {}): RealtimePresenceDefinition {
  const now = () => options.now?.() ?? Date.now()
  return {
    document: false,
    awareness: false,
    scope: "user",
    async identify({ event, request }) {
      const token = new URL(request.url).searchParams.get("token")
      if (!isHostedCommentsSecret(token)) return null
      const session = await runWithActiveCloudflareEnv(getCloudflareEnv(event), () => hostedCommentsTokenSession(database(), { token, now: now() }))
      if (!session) return null
      joiningSessions.set(request, session)
      return { id: session.id }
    },
    async authorize({ documentId, event, mode, request, user }: RealtimeAuthorizeContext<RealtimeUser>) {
      const session = joiningSessions.get(request)
      if (mode !== "read" || !session || user?.id !== session.id || roomProjectId(documentId) !== session.projectId) return false
      return await runWithActiveCloudflareEnv(getCloudflareEnv(event), async () => {
        const db = database()
        const project = await projectOf(db, session.projectId)
        return project !== undefined && await mayRead(db, project, session, now()) === true
      })
    },
  }
}

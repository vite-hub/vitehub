import { renderSVG } from "uqr"

import { isRecord } from "@vite-hub/internal/object"
import { siteAccessOperation } from "@vite-hub/internal/site-token"

import { consoleOperation } from "./operations"
import { consoleSiteAccessUrl } from "./project-link"
import { useConsoleProjects } from "./project-session"
import { ConsoleRequestError, consoleResponseError, requestConsoleOperation } from "./request"
import { openConsoleLink } from "./site-link"

import type { ConsoleLink } from "./site-link"

export const hostedCommentsInstallInstructions = "Add the Comments script to the page at the app's URL and to each page you want to review. The page at the URL completes sign-in."

export const siteAccessOperations = {
  link: "site.link",
  sessions: "site.sessions",
  revokeSession: "site.revoke-session",
  invite: "site.invite",
  invites: "site.invites",
  revokeInvite: "site.revoke-invite",
  grants: "site.grants",
} as const

export interface SiteSession {
  id: string
  kind: "member" | "guest"
  person: { id: string, name: string, email?: string, image?: string }
  grants: string[]
  device: string
  createdAt: string
  lastSeenAt: string
  expiresAt: string
}

export interface SiteInvite {
  id: string
  name: string
  grants: string[]
  path: string
  expiresAt: string
  createdBy: { id: string, name: string }
}

export interface SiteGrant {
  id: string
  label: string
  description?: string
  membersOnly?: true
}

/**
 * Whether the Console keeps the Site access of the open project: an app that answers
 * `site.access`. Else the app keeps it, and the Console calls its `site.*` operations.
 */
export function usesConsoleSiteAccess(): boolean {
  return consoleSiteAccessProject() !== undefined
}

/** The current linked app when it advertises Console Site access. */
export function consoleSiteAccessProject(): { id: string, url: string } | undefined {
  const projects = useConsoleProjects()
  return projects.info.value?.operations.includes(siteAccessOperation) ? projects.current.value ?? undefined : undefined
}

/**
 * Whether a Site access request was refused with a reason to show: any refusal of the Console, such as a missing role or
 * a bad invite, or the Auth setup guidance of an app that keeps Site access itself.
 */
export function isSiteAccessProblem(error: unknown): error is ConsoleRequestError {
  return error instanceof ConsoleRequestError && (usesConsoleSiteAccess() || error.code === "AUTH_CONSOLE_UNAVAILABLE")
}

async function appOperation(operation: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const body = await requestConsoleOperation(operation, input, signal ? { signal } : {})
  if (!isRecord(body)) throw new ConsoleRequestError(502, `The app answered ${operation} with no JSON object.`)
  return body
}

function currentProject(): { id: string, url: string } {
  const project = useConsoleProjects().current.value
  if (!project) throw new ConsoleRequestError(409, "Open a project to manage its Site access.")
  return project
}

function hostedConsole(): boolean {
  return useConsoleProjects().mode === "account"
}

function shownTeam(): string | undefined {
  return useConsoleProjects().account.value?.teamId
}

async function siteApi(method: "GET" | "POST" | "DELETE", path: string, input: { body?: unknown, signal?: AbortSignal, commentsProject?: string } = {}): Promise<Record<string, unknown>> {
  const project = input.commentsProject ?? currentProject().id
  const surface = input.commentsProject === undefined ? "site" : "comments-access"
  const response = await fetch(`/api/projects/${encodeURIComponent(project)}/${surface}${path}`, {
    credentials: "same-origin",
    headers: { accept: "application/json", ...(input.body === undefined ? {} : { "content-type": "application/json" }) },
    method,
    ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
    ...(input.signal ? { signal: input.signal } : {}),
  })
  if (!response.ok) throw await consoleResponseError(response)
  const body: unknown = await response.json().catch(() => undefined)
  if (!isRecord(body)) throw new ConsoleRequestError(502, "The Console answered Site access with no JSON object.")
  return body
}

function linkOf(body: Record<string, unknown>): ConsoleLink {
  const { url, expiresAt } = body
  if (typeof url !== "string" || typeof expiresAt !== "string") throw new ConsoleRequestError(502, "The Console answered without a link.")
  return { url, expiresAt }
}

function listOf<T>(body: Record<string, unknown>, name: string, isItem: (value: unknown) => value is T): T[] {
  const value = body[name]
  if (!Array.isArray(value) || !value.every(isItem)) throw new ConsoleRequestError(502, `The Console answered Site access without a list of ${name}.`)
  return value
}

function hasId(value: unknown): value is Record<string, unknown> & { id: string } {
  return isRecord(value) && typeof value.id === "string"
}

function isSession(value: unknown): value is SiteSession {
  return hasId(value) && (value.kind === "member" || value.kind === "guest") && isRecord(value.person) && Array.isArray(value.grants)
}

function isInvite(value: unknown): value is SiteInvite {
  return hasId(value) && typeof value.name === "string" && Array.isArray(value.grants) && typeof value.expiresAt === "string"
}

function isGrant(value: unknown): value is SiteGrant {
  return hasId(value) && typeof value.label === "string"
}

async function readAppSiteAccess(signal?: AbortSignal): Promise<{ sessions: SiteSession[], invites: SiteInvite[], grants: SiteGrant[], sessionsError?: ConsoleRequestError }> {
  const [sessions, invites, grants] = await Promise.all([
    appOperation(siteAccessOperations.sessions, {}, signal).catch((error: unknown) => {
      if (error instanceof ConsoleRequestError && error.code === "AUTH_CONSOLE_UNAVAILABLE") return error
      throw error
    }),
    appOperation(siteAccessOperations.invites, {}, signal),
    appOperation(siteAccessOperations.grants, {}, signal),
  ])
  return {
    ...(sessions instanceof ConsoleRequestError ? { sessions: [], sessionsError: sessions } : { sessions: listOf(sessions, "sessions", isSession) }),
    invites: listOf(invites, "invites", isInvite),
    grants: listOf(grants, "grants", isGrant),
  }
}

/**
 * Everything the Site access section shows, read in one go: from the Console, or from the app when the app keeps Site
 * access. `sessionsError` is the Auth setup guidance of an app that cannot list its site browsers.
 */
export async function readSiteAccess(signal?: AbortSignal): Promise<{ sessions: SiteSession[], invites: SiteInvite[], grants: SiteGrant[], sessionsError?: ConsoleRequestError }> {
  if (!usesConsoleSiteAccess()) return await readAppSiteAccess(signal)
  if (hostedConsole()) return await consoleOperation("access.site-list", { team: shownTeam(), id: currentProject().id }, signal ? { signal } : {})
  const body = await siteApi("GET", "", signal ? { signal } : {})
  return { sessions: listOf(body, "sessions", isSession), invites: listOf(body, "invites", isInvite), grants: listOf(body, "grants", isGrant) }
}

/**
 * Opens the app in a new tab, signed in as you. With Site access in the Console, the tab opens
 * `<app>/_vitehub/site?project=<id>`, which goes through the Console, with the pass and the policy of this project, and
 * back to the page. Else the app signs the tab in with a link of its own.
 */
export async function openSite(path?: string): Promise<void> {
  const project = consoleSiteAccessProject()
  if (!project) {
    await openConsoleLink(() => appOperation(siteAccessOperations.link, path ? { path } : {}))
    return
  }
  await openConsoleLink(async () => ({ url: consoleSiteAccessUrl(project, path) }))
}

/** A one-time link for a phone, such as `/go/<code>` of the Console: it lasts 10 minutes, so there is time to scan it. */
export async function phoneLink(): Promise<ConsoleLink> {
  if (usesConsoleSiteAccess() && hostedConsole()) return await consoleOperation("access.site-phone-link", { team: shownTeam(), id: currentProject().id })
  return linkOf(usesConsoleSiteAccess() ? await siteApi("POST", "/codes", { body: {} }) : await appOperation(siteAccessOperations.link, { qr: true }))
}

/** Invites a guest. The answer has the link, which the Console shows once: the Console or the app keeps only its hash. */
export async function inviteGuest(input: { name: string, grants: string[], expiresInDays: 1 | 7 | 30 }): Promise<ConsoleLink & { invite: SiteInvite }> {
  if (usesConsoleSiteAccess() && hostedConsole()) return await consoleOperation("access.site-invite", { team: shownTeam(), id: currentProject().id, ...input })
  const body = usesConsoleSiteAccess() ? await siteApi("POST", "/invites", { body: input }) : await appOperation(siteAccessOperations.invite, input)
  if (!isInvite(body.invite)) throw new ConsoleRequestError(502, "The answer has no invite.")
  return { ...linkOf(body), invite: body.invite }
}

/** Revokes the pass of a browser, or its app session when the app keeps Site access. */
export async function revokeSession(id: string): Promise<void> {
  if (usesConsoleSiteAccess() && hostedConsole()) await consoleOperation("access.site-revoke-session", { team: shownTeam(), id: currentProject().id, session: id, confirm: true })
  else if (usesConsoleSiteAccess()) await siteApi("DELETE", `/sessions/${encodeURIComponent(id)}`)
  else await appOperation(siteAccessOperations.revokeSession, { id })
}

export async function revokeInvite(id: string): Promise<void> {
  if (usesConsoleSiteAccess() && hostedConsole()) await consoleOperation("access.site-revoke-invite", { team: shownTeam(), id: currentProject().id, invite: id, confirm: true })
  else if (usesConsoleSiteAccess()) await siteApi("DELETE", `/invites/${encodeURIComponent(id)}`)
  else await appOperation(siteAccessOperations.revokeInvite, { id })
}

export async function readHostedCommentsAccess(commentsProject: string): Promise<{ sessions: SiteSession[], invites: SiteInvite[], grants: SiteGrant[] }> {
  if (hostedConsole()) return await consoleOperation("access.comments-list", { team: shownTeam(), id: commentsProject })
  const body = await siteApi("GET", "", { commentsProject })
  return { sessions: listOf(body, "sessions", isSession), invites: listOf(body, "invites", isInvite), grants: listOf(body, "grants", isGrant) }
}

export async function inviteHostedCommentsGuest(commentsProject: string, input: { name: string, grants: string[], expiresInDays: number }): Promise<ConsoleLink & { invite: SiteInvite }> {
  if (hostedConsole()) return await consoleOperation("access.comments-invite", { team: shownTeam(), id: commentsProject, ...input })
  const body = await siteApi("POST", "/invites", { body: input, commentsProject })
  if (!isInvite(body.invite)) throw new ConsoleRequestError(502, "The answer has no invite.")
  return { ...linkOf(body), invite: body.invite }
}

export async function revokeHostedCommentsAccess(commentsProject: string, type: "invites" | "sessions", id: string): Promise<void> {
  if (hostedConsole()) {
    if (type === "invites") await consoleOperation("access.comments-revoke-invite", { team: shownTeam(), id: commentsProject, invite: id, confirm: true })
    else await consoleOperation("access.comments-revoke-access", { team: shownTeam(), id: commentsProject, session: id, confirm: true })
    return
  }
  await siteApi("DELETE", `/${type}/${encodeURIComponent(id)}`, { commentsProject })
}

/** The QR code of a link as SVG markup. It draws with `currentColor`, so it follows the theme. */
export function qrCode(url: string): string {
  return renderSVG(url, { border: 1, blackColor: "currentColor", whiteColor: "transparent" })
}

/**
 * What a browser may do, in words: the labels of its grants, such as `Read comments, Write comments`, or for a member of
 * an app that keeps Site access itself, `Console and every page tool`. Grants the catalogue does not know keep their id.
 */
export function grantSummary(kind: "member" | "guest", grants: readonly string[], catalogue: readonly SiteGrant[]): string {
  if (kind === "member" && !usesConsoleSiteAccess()) return "Console and every page tool"
  const labels = grants.map(id => catalogue.find(grant => grant.id === id)?.label ?? id)
  return labels.length ? labels.join(", ") : "Nothing"
}

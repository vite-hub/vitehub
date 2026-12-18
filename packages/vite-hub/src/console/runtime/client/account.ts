/**
 * The account of a Console that runs as its own app, such as console.vitehub.dev. People sign in to the Console with
 * GitHub or a passkey. Projects belong to teams, and every account has a personal team. The Console server keeps a
 * private key for each project, and signs the calls of the page that it forwards to `/p/<project>/_vitehub/...`.
 */
import { passkeyClient } from "@better-auth/passkey/client"
import { createAuthClient } from "better-auth/client"
import { organizationClient } from "better-auth/client/plugins"

import { siteAccessOperation } from "@vite-hub/internal/site-token"

import { consoleDiagnostic, consoleStatusDiagnosticCode } from "../diagnostics.ts"
import { consoleProjectBuildOf, consoleProjectCommentsOf, consoleProjectFailure, consoleProjectNeedsKey } from "./project-link.ts"
import { accessInput, memberAccessOf } from "./member-access.ts"
import { consoleOperation } from "./operations.ts"
import { useConsoleProjects } from "./project-session.ts"
import { ConsoleRequestError, consoleErrorFields } from "./request.ts"

import type { ConsoleTrashItem } from "@vite-hub/internal/console-operations"
import type { ConsoleProjectBuild, ConsoleProjectProbe } from "./project-link.ts"
import type { ConsoleMemberAccess } from "./member-access.ts"

/** A project of the active team, as `GET /api/projects` returns it. The page never sees the private key. */
export interface ConsoleAccountProject {
  id: string
  url: string
  label: string | null
  /** The Ed25519 public key of the link, base64url. */
  publicKey: string | null
  /** The variable of the app that keeps `publicKey`, such as `VITEHUB_CONSOLE_KEY_CONSOLE_3F9A12BC`. */
  keyVariable: string | null
  /**
   * The sections that an owner or admin gave the member in this project, such as `["kv", "logs:read"]`. Not set:
   * the sections that the app gives.
   */
  memberSections?: string[]
}

export interface ConsoleAccountTeam {
  id: string
  name: string
  slug: string
  /** The https address of the team logo, when the team has one. */
  logo?: string
  /** The name of the person whose personal team this is, for a personal team of another person. */
  owner?: string
}

export interface ConsoleAccount {
  user: { id: string, name: string, email: string, image?: string | null }
  /** `false` for an account that signed up with a passkey and has no email address. */
  hasEmail: boolean
  defaultTeamInvitation?: { id: string, teamName: string }
  teams: ConsoleAccountTeam[]
  hiddenPersonalTeamId?: string
  /** The team that the session opens. Projects belong to it. */
  teamId?: string
  /** The roles of the person in the active team, such as `owner`. */
  roles: string[]
  projects: ConsoleAccountProject[]
}

/** What the sign-in page offers. GitHub needs an OAuth app on the Console server. */
export interface ConsoleSignInMethods {
  github: boolean
  passkeySignUp?: boolean
}

function pageOrigin(): string {
  const location: unknown = Reflect.get(globalThis, "location")
  const origin: unknown = location instanceof Object ? Reflect.get(location, "origin") : undefined
  return String(origin) === origin ? origin : ""
}

let client: ReturnType<typeof createClient> | undefined

function createClient() {
  return createAuthClient({ baseURL: `${pageOrigin()}/api/auth`, plugins: [organizationClient(), passkeyClient()] })
}

function auth() {
  client ??= createClient()
  return client
}

function failure(error: { message?: string, status?: number } | null | undefined, fallback: string) {
  return consoleDiagnostic(consoleStatusDiagnosticCode(error?.status ?? 500), error?.message || fallback)
}

async function json<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { ...init, credentials: "same-origin", headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) } })
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const message: unknown = body instanceof Object ? Reflect.get(body, "message") : undefined
    const fix: unknown = body instanceof Object ? Reflect.get(body, "fix") : undefined
    const why = String(message) === message && message ? message : `The Console answered ${response.status}.`
    throw failure({ status: response.status }, String(fix) === fix && fix ? `${why} ${fix}` : why)
  }
  // SAFETY: The Console server owns these routes and their answers.
  return body as T
}

function shownTeam(): string | undefined {
  return useConsoleProjects().account.value?.teamId
}

function ignoreMissing(error: unknown): void {
  if (!(error instanceof ConsoleRequestError && error.status === 404)) throw error
}

let signInMethods: Promise<ConsoleSignInMethods> | undefined

/** The sign-in methods of this Console. They do not change while the page is open, so the page asks once. */
export function loadConsoleSignInMethods(): Promise<ConsoleSignInMethods> {
  signInMethods ??= json<ConsoleSignInMethods>("/api/sign-in-methods").catch(() => ({ github: false }))
  return signInMethods
}

/** Leave for GitHub. GitHub sends the browser back to `callbackURL`. */
export async function signInWithGitHub(callbackURL: string): Promise<void> {
  const { error } = await auth().signIn.social({ provider: "github", callbackURL })
  if (error) throw failure(error, "GitHub sign-in did not start.")
}

export async function signInWithPasskey(): Promise<void> {
  const gate = useConsoleProjects().gate.value
  const directInvite = gate.kind === "account" && gate.invitation
  const result = await auth().signIn.passkey(directInvite ? { fetchOptions: { headers: { "x-vitehub-invitation": "1" } } } : undefined)
  if (result.error) throw failure(result.error, "The passkey did not sign you in.")
}

/** Make an account with a new passkey. `name` is the name that the Console shows. */
export async function signUpWithPasskey(name: string): Promise<void> {
  const result = await auth().passkey.addPasskey({ context: name, createSession: true, name: "ViteHub Console" })
  if (result.error) throw failure(result.error, "The passkey was not saved.")
}

/** Add a passkey to the signed-in account. */
export async function addConsolePasskey(): Promise<void> {
  const result = await auth().passkey.addPasskey({ name: "ViteHub Console" })
  if (result.error) throw failure(result.error, "The passkey was not saved.")
}

/** Add GitHub sign-in to the signed-in account. */
export async function linkConsoleGitHub(callbackURL: string): Promise<void> {
  const { error } = await auth().linkSocial({ provider: "github", callbackURL })
  if (error) throw failure(error, "GitHub did not start.")
}

/** End the session of the Console server. `signOutConsole()` also deletes the stored answers and loads the page again. */
export async function endConsoleSession(): Promise<void> {
  const { error } = await auth().signOut()
  if (error) throw failure(error, "Sign out failed.")
}

export async function switchConsoleTeam(teamId: string): Promise<void> {
  const { error } = await auth().organization.setActive({ organizationId: teamId })
  if (error) throw failure(error, "The team did not open.")
}

/** Switch only when one team of the person can open this project. */
export async function switchToConsoleProjectTeam(project: string, app: string | null, appOnly: boolean): Promise<boolean> {
  const query = new URLSearchParams({ project })
  if (app) query.set("app", app)
  if (appOnly) query.set("kind", "app")
  const { teamId } = await json<{ teamId: string | null }>(`/api/project-team?${query}`)
  if (!teamId) return false
  await switchConsoleTeam(teamId)
  return true
}

/** Make a team, with the person as its owner, and open it. */
export async function createConsoleTeam(name: string, logoUrl?: string): Promise<void> {
  const trimmed = name.replace(/\s+/g, " ").trim()
  if (!trimmed) throw consoleDiagnostic("CONSOLE_REQUEST_INVALID", "Enter a team name.")
  const { team } = await consoleOperation("teams.create", { name: trimmed, ...(logoUrl && { logoUrl }) })
  await switchConsoleTeam(team.id)
}

/**
 * Invite a person by the email address of their GitHub account. They accept on `/invite/<id>`. Without `access`, a
 * renewed invitation keeps its apps, so the answer says which access the invitation has.
 */
export async function inviteConsoleMember(email: string, role: "admin" | "member", access?: ConsoleMemberAccess): Promise<{ link: string, created: boolean, access: ConsoleMemberAccess }> {
  const { created, invitation } = await consoleOperation("invitations.create", { team: shownTeam(), email: email.trim(), role, ...(access && role === "member" ? accessInput(access) : {}) })
  return { access: memberAccessOf(invitation), created, link: invitation.link }
}

export async function acceptConsoleInvitation(invitationId: string): Promise<void> {
  const { team } = await consoleOperation("invitations.accept", { id: invitationId })
  await switchConsoleTeam(team.id)
}

/** A person in the active team. `access` only limits a person with the role `member`. */
export interface ConsoleTeamMember {
  id: string
  role: string
  createdAt: string
  user: { id: string, name: string, email: string, image?: string | null }
  access: ConsoleMemberAccess
}

/** An invitation of the active team that nobody accepted yet. */
export interface ConsoleTeamInvitation {
  id: string
  email: string
  role: string
  expiresAt: string
  link: string
  access: ConsoleMemberAccess
}

export interface ConsoleTeamDetails {
  members: ConsoleTeamMember[]
  invitations: ConsoleTeamInvitation[]
}

/** The members and the pending invitations of the active team. */
export async function loadConsoleTeam(): Promise<ConsoleTeamDetails> {
  const team = shownTeam()
  const [{ members }, invitations] = await Promise.all([
    consoleOperation("members.list", { team }),
    consoleOperation("invitations.list", { team, includeExpired: true }).then(
      ({ invitations }) => invitations,
      (error: unknown) => {
        if (error instanceof ConsoleRequestError && error.status === 403) return []
        throw error
      },
    ),
  ])
  return {
    members: members.map(member => ({
      id: member.id,
      role: member.role,
      createdAt: member.createdAt,
      user: { id: member.userId, name: member.name, email: member.email ?? "", image: member.image },
      access: memberAccessOf(member),
    })),
    invitations: invitations
      .filter(invitation => invitation.status === "pending")
      .map(invitation => ({ id: invitation.id, email: invitation.invitee, role: invitation.role, expiresAt: invitation.expiresAt, link: invitation.link, access: memberAccessOf(invitation) })),
  }
}

export async function removeConsoleMember(memberId: string): Promise<void> {
  await consoleOperation("members.remove", { team: shownTeam(), id: memberId, confirm: true })
}

export async function cancelConsoleInvitation(invitationId: string): Promise<void> {
  await consoleOperation("invitations.cancel", { team: shownTeam(), id: invitationId, confirm: true })
}

/** Change the name and the logo of a team in one request. A `null` logo removes it. */
export async function updateConsoleTeam(team: string, change: { name?: string, logoUrl?: string | null }): Promise<void> {
  await consoleOperation("teams.update", { team, ...change })
}

/** A team of the person, with the logo and the roles that `teams.list` returns. */
export interface ConsoleTeamEntry {
  id: string
  name: string
  slug: string
  logo: string | null
  roles: string[]
}

export async function listConsoleTeams(): Promise<ConsoleTeamEntry[]> {
  return (await consoleOperation("teams.list", {})).teams
}

/** Move the active team to Trash. The Console refuses a team with apps and a personal team. The session then opens `next`. */
export async function archiveConsoleTeam(teamId: string, next?: string): Promise<void> {
  await consoleOperation("teams.archive", { team: teamId })
  if (next) await switchConsoleTeam(next)
}

export async function updateConsoleMemberRole(memberId: string, role: "owner" | "admin" | "member"): Promise<void> {
  await consoleOperation("members.update", { team: shownTeam(), id: memberId, role })
}

/** Replace the apps and the section limits of a member with the role `member`. Returns the access that the Console stored. */
export async function updateConsoleMemberAccess(memberId: string, access: ConsoleMemberAccess): Promise<ConsoleMemberAccess> {
  const { member } = await consoleOperation("members.update", { team: shownTeam(), id: memberId, ...accessInput(access) })
  return memberAccessOf(member)
}

/** Give a pending invitation a new expiry. The answer has the link to send again. */
export async function resendConsoleInvitation(invitationId: string): ReturnType<typeof inviteConsoleMember> {
  const { invitation } = await consoleOperation("invitations.resend", { team: shownTeam(), id: invitationId })
  return { access: memberAccessOf(invitation), created: false, link: invitation.link }
}

/** Move an app of the active team to another team of the person. */
export async function moveConsoleAccountProject(id: string, to: string): Promise<{ to: { id: string, name: string } }> {
  return await consoleOperation("apps.move", { team: shownTeam(), id, to, confirm: true })
}

/**
 * Leave a team. The session then opens `next`, another team of the person. The last owner of a team cannot leave it,
 * and the Console server refuses that.
 */
export async function leaveConsoleTeam(teamId: string, next?: string): Promise<void> {
  await consoleOperation("teams.leave", { team: teamId, confirm: true })
  if (next) await switchConsoleTeam(next)
}

/** A passkey of the signed-in account. */
export interface ConsolePasskey {
  id: string
  name?: string | null
  createdAt?: string
}

export async function listConsolePasskeys(): Promise<ConsolePasskey[]> {
  const { data, error } = await auth().passkey.listUserPasskeys()
  if (error) throw failure(error, "The passkeys did not load.")
  return (data ?? []).map(passkey => ({ id: passkey.id, name: passkey.name, ...(passkey.createdAt ? { createdAt: new Date(passkey.createdAt).toISOString() } : {}) }))
}

export async function deleteConsolePasskey(id: string): Promise<void> {
  const { error } = await auth().passkey.deletePasskey({ id })
  if (error) throw failure(error, "The passkey was not removed.")
}

/** The sign-in providers of the signed-in account, such as `github`. Passkeys are not in the list. */
export async function listConsoleSignInProviders(): Promise<string[]> {
  const { data, error } = await auth().listAccounts()
  if (error) throw failure(error, "The sign-in methods did not load.")
  return (data ?? []).map(account => account.providerId)
}

/** Rename the signed-in person. Returns the name the Console keeps: the answer with single spaces and no padding. */
export async function renameConsoleAccount(name: string): Promise<string> {
  const trimmed = name.replace(/\s+/g, " ").trim()
  if (!trimmed) throw consoleDiagnostic("CONSOLE_REQUEST_INVALID", "Enter a name.")
  await consoleOperation("account.update", { name: trimmed })
  return trimmed
}

/** An API key of the signed-in person, as `GET /api/api-keys` lists it. It never holds the key. */
export interface ConsoleApiKey {
  id: string
  name: string
  /** The prefix and the first characters of the key, such as `vhk_Ab3x`. */
  start: string
  team: { id: string, name: string }
  /** The projects that the key may open, or `null` for every project of the team. */
  projectIds: string[] | null
  /** `true` for a key from `vitehub login`, which acts in every team of the person. Then `team` is its default team. */
  accountWide: boolean
  createdAt: number
  expiresAt: number
  lastUsedAt: number | null
}

export async function listConsoleApiKeys(): Promise<ConsoleApiKey[]> {
  return (await consoleOperation("keys.list", {})).apiKeys
}

/** Make an API key in the active team. The answer holds the key once: show it, then forget it. */
export async function createConsoleApiKey(input: { name: string, projectIds?: string[], days: number }): Promise<{ apiKey: ConsoleApiKey, key: string }> {
  return await consoleOperation("keys.create", { ...input, team: shownTeam(), confirm: true })
}

export async function revokeConsoleApiKey(id: string): Promise<void> {
  await consoleOperation("keys.revoke", { id, confirm: true }).catch(ignoreMissing)
}

/** An MCP client that the signed-in person connected to the ViteHub MCP, as `GET /api/mcp-connections` lists it. */
export interface ConsoleMcpConnection {
  clientId: string
  name: string | null
  connectedAt: number | null
  lastUsedAt: number | null
}

export function consoleAgentPrompt(mcpUrl: string, firstApp = false): string {
  const prompt = `Add the vitehub HTTP MCP server at ${mcpUrl}. Let me sign in with OAuth, then run whoami.`
  return firstApp ? `${prompt} Confirm my team with me before helping me link my first app.` : prompt
}

export async function listConsoleMcpConnections(): Promise<ConsoleMcpConnection[]> {
  return (await consoleOperation("mcp-connections.list", {})).connections
}

export async function revokeConsoleMcpConnection(clientId: string): Promise<void> {
  await consoleOperation("mcp-connections.revoke", { clientId, confirm: true }).catch(ignoreMissing)
}

/**
 * What the Console knows about a linked app: it accepts its token, it refuses the token (`setup`: the variable is missing
 * or old), it answers but not as a Console app (`unconfigured`: no `console: true`, or another error), or
 * the Console cannot reach it.
 */
export type ConsoleAccountAppStatus = "checking" | "connected" | "setup" | "unconfigured" | "unreachable" | "site"

/** What each status says, in the sidebar and on Home. */
export const accountAppStatusLabels: Record<ConsoleAccountAppStatus, string> = {
  checking: "Checking",
  connected: "Connected",
  setup: "Variable not set",
  unconfigured: "Not connected",
  unreachable: "Not reachable",
  site: "Hosted Comments",
}

/** What a check of a linked app found. `setup` means the app refuses the signature, so its variable is missing or old. */
export interface ConsoleAccountCheck {
  status: ConsoleAccountAppStatus
  /** The HTTP status of the app's answer. */
  code: number
  probe?: Exclude<ConsoleProjectProbe, { kind: "ready" }>
  /** The name that a connected app reports in `project.get`. */
  name?: string
  /** The build that the connected app runs, from its `project.get` answer. */
  build?: ConsoleProjectBuild
  /** Whether the connected app allows Comments, with its open thread count when available. */
  comments?: { open?: number }
  /** The Console sections that the app gives the caller, from its `project.get` answer. */
  sections?: string[]
  /** The section limits this app understands. Older apps omit this list. */
  supportedSectionLimits?: string[]
  /** The linked app can sign in visitors through the Console. */
  siteAccess?: boolean
  /** The Console stores Env values independently of the app's Server Env section. */
  consoleEnvValues?: boolean
}

/** Whether the app keeps the public key of the link: the Console server calls the app with a signed request. */
export async function checkConsoleAccountProject(id: string, team: string | undefined = shownTeam(), signal?: AbortSignal): Promise<ConsoleAccountCheck> {
  const result = await consoleOperation("apps.check", { team, id }, { signal })
  if (result.linked) {
    const answer = result.answer instanceof Object ? result.answer : {}
    const name: unknown = Reflect.get(answer, "name")
    const build = consoleProjectBuildOf(Reflect.get(answer, "build"))
    const sections: unknown = Reflect.get(answer, "sections")
    const comments = consoleProjectCommentsOf(Reflect.get(answer, "comments")) ?? (Array.isArray(sections) && sections.includes("comments") ? {} : undefined)
    const ids = Array.isArray(sections) ? sections.filter((section): section is string => typeof section === "string") : undefined
    const limits: unknown = Reflect.get(answer, "supportedSectionLimits")
    const supportedSectionLimits = Array.isArray(limits) ? limits.filter((limit): limit is string => typeof limit === "string") : undefined
    const operations: unknown = Reflect.get(answer, "operations")
    const siteAccess = Array.isArray(operations) && operations.includes(siteAccessOperation)
    return { status: "connected", code: result.status, ...(String(name) === name && name.trim() ? { name: name.trim() } : {}), ...(build ? { build } : {}), ...(comments ? { comments } : {}), ...(ids ? { sections: ids } : {}), ...(supportedSectionLimits ? { supportedSectionLimits } : {}), ...(siteAccess ? { siteAccess } : {}), ...(result.consoleEnvValues === true ? { consoleEnvValues: true } : {}) }
  }
  const fields = consoleErrorFields(result.answer)
  const probe = consoleProjectFailure(result.status, fields)
  const status = consoleProjectNeedsKey(fields.code) ? "setup" : fields.code?.startsWith("CONSOLE_FORWARD_") ? "unreachable" : "unconfigured"
  return { status, code: result.status, probe }
}

/** Link an app to the selected team. The answer names the variable and the public key to set on the app. */
export async function linkConsoleAccountProject(url: string, label?: string, kind?: "site", team: string | undefined = shownTeam()): Promise<ConsoleAccountProject> {
  const { app } = await consoleOperation("apps.link", { team, url, ...(label === undefined ? {} : { label }), ...(kind === undefined ? {} : { kind }) })
  return app
}

/** Rename an app of the active team. An empty name removes the label, so the Console shows the name that the app reports. */
export async function renameConsoleAccountProject(id: string, label: string): Promise<ConsoleAccountProject> {
  const name = label.replace(/\s+/g, " ").trim()
  const { app } = await consoleOperation("apps.rename", { team: shownTeam(), id, label: name })
  return app
}

/** Move an app of the shown team to Trash. It keeps its key and its hosted comments. */
export async function archiveConsoleAccountProject(id: string): Promise<void> {
  await consoleOperation("apps.archive", { team: shownTeam(), id }).catch(ignoreMissing)
}

export type { ConsoleTrashItem }

/** The apps of the shown team in Trash, and the teams in Trash that the person is an owner or admin of, newest first. */
export async function listConsoleTrash(): Promise<ConsoleTrashItem[]> {
  return (await consoleOperation("trash.list", { team: shownTeam() })).items
}

/** Take an app or a team out of Trash. */
export async function restoreConsoleTrashItem({ id, kind }: Pick<ConsoleTrashItem, "id" | "kind">): Promise<void> {
  await consoleOperation("trash.restore", { team: shownTeam(), kind, id })
}

/** Delete an app or a team in Trash forever. Only a Console session may: the Console refuses an API key. */
export async function purgeConsoleTrashItem({ id, kind }: Pick<ConsoleTrashItem, "id" | "kind">): Promise<void> {
  await consoleOperation("trash.purge", { team: shownTeam(), kind, id, confirm: true }).catch(ignoreMissing)
}

/** The sign-in methods that Account settings lists: the passkeys, the linked providers, and what this Console offers. */
export interface ConsoleSignInState {
  passkeys: ConsolePasskey[]
  providers: string[]
  methods: ConsoleSignInMethods
}

export async function loadConsoleSignInState(): Promise<ConsoleSignInState> {
  const [passkeys, providers, methods] = await Promise.all([listConsolePasskeys(), listConsoleSignInProviders(), loadConsoleSignInMethods()])
  return { passkeys, providers, methods }
}

interface EarlyLoad<T> {
  start: () => Promise<unknown>
  take: () => Promise<T>
}

function early<T>(load: () => Promise<T>): EarlyLoad<T> {
  let pending: { at: number, answer: Promise<T> } | undefined
  const fresh = () => pending !== undefined && Date.now() - pending.at < 30_000
  return {
    start() {
      if (fresh()) return pending!.answer.catch(() => undefined)
      const answer = load()
      answer.catch(() => {
        if (pending?.answer === answer) pending = undefined
      })
      pending = { at: Date.now(), answer }
      return answer.catch(() => undefined)
    },
    take() {
      const answer = fresh() ? pending!.answer : load()
      pending = undefined
      return answer
    },
  }
}

/** The data of the Members page, loaded early. */
export const earlyConsoleTeam: EarlyLoad<ConsoleTeamDetails> = early(loadConsoleTeam)

/** The data of Account settings, loaded early. */
export const earlyConsoleSignInState: EarlyLoad<ConsoleSignInState> = early(loadConsoleSignInState)

/** A name of a stage, as `GET /api/projects/<id>/env/<stage>` lists it. The Console never lists values. */
export interface ConsoleEnvVariable {
  name: string
  updatedAt: string
}

/**
 * The env values of one stage of a project. `off` is a Console that stores no values, which is the default: `message`
 * says how its operator turns them on.
 */
export type ConsoleEnvStage =
  | { off: true, message: string }
  | { off: false, stage: string, stages: string[], variables: ConsoleEnvVariable[], canReveal: boolean }

export async function loadConsoleEnvStage(projectId: string, stage: string): Promise<ConsoleEnvStage> {
  try {
    return { ...await consoleOperation("app-env.list", { team: shownTeam(), id: projectId, stage }), off: false }
  }
  catch (error) {
    if (error instanceof ConsoleRequestError && error.code === "CONSOLE_ENV_VALUES_OFF") return { message: error.message, off: true }
    throw error
  }
}

/** Set or replace a value. Only owners and admins. The page never shows the value again. */
export async function setConsoleEnvValue(projectId: string, stage: string, name: string, value: string): Promise<void> {
  await consoleOperation("app-env.set", { team: shownTeam(), id: projectId, stage, name, value })
}

export async function deleteConsoleEnvValue(projectId: string, stage: string, name: string): Promise<void> {
  await consoleOperation("app-env.delete", { team: shownTeam(), id: projectId, stage, name, confirm: true }).catch(ignoreMissing)
}

/** Read one value. The Console writes who read it in the env activity first. */
export async function revealConsoleEnvValue(projectId: string, stage: string, name: string): Promise<string | undefined> {
  const { values } = await consoleOperation("app-env.reveal", { team: shownTeam(), id: projectId, stage, names: [name] })
  return values[name]
}

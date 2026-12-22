import { clearDevice, openDevice, setDeviceAccount } from "@vite-hub/device"
import { normalizeConsolePath } from "@vite-hub/runtime/internal/console"
import * as v from "valibot"
import { ref, shallowRef, watch } from "vue"

import type { Ref, ShallowRef } from "vue"

import { consoleMcpCallbackPath } from "../mcp-client"
import { consoleProject, setConsoleProject } from "./project"
import { consoleProjectNeedsKey, consoleProjectProblem, probeConsoleProject } from "./project-link"
import { consoleProjectHost, consoleProjectTarget, consoleProjectsStorageKey, createConsoleProjectStore, memoryProjectStorage } from "./projects"
import { ConsoleRequestError, consoleResponseError } from "./request"
import { consoleSectionsPath, reloadConsoleNavigation, seedConsoleNavigation, setConsoleMcpSection } from "./sections"
import { consoleAccountKey, consoleDeviceVersion, consoleProjectKey, readStored } from "./stored"

import type { ConsoleAccount, ConsoleAccountProject } from "./account"
import type { ConsoleProjectInfo, ConsoleProjectProbe, ConsoleProjectProblem } from "./project-link"
import type { ConsoleLinkedProject, ConsoleProjectStorage, ConsoleProjectStore, ConsoleProjectTarget } from "./projects"
import type { ConsoleStoredRead } from "./stored"

/**
 * How the Console page started.
 * - `embedded`: the page and the app share one origin, and the app is the only project. The Console playground runs
 *   this way.
 * - `account`: the Console app serves the page. People sign in, and the projects of their team come from the Console
 *   server, which signs each call to the project.
 */
export type ConsoleProjectsMode = "embedded" | "account"

/** What the switcher shows next to a linked project. */
export type ConsoleProjectStatus = "checking" | "ready" | "sign-in" | "unreachable"

/** The state of the boot gate, before the Console shows the project. */
export type ConsoleProjectGate =
  | { kind: "opening" }
  | { kind: "empty" }
  /** `home` offers a way back to the Console instead of a retry. */
  | { kind: "problem", problem: ConsoleProjectProblem, home?: boolean }
  /**
   * The sign-in page of an `account` Console, or the `/invite/<id>` page of an invitation to a team. `returnTo` is the
   * Console link to open after sign-in.
   */
  | { kind: "account", invitation?: string, returnTo?: string }
  /** An `account` Console linked the project, but the project does not have the public key of the link yet. */
  | { kind: "setup", project: ConsoleAccountProject, problem?: ConsoleProjectProblem }
  /** A page of an `account` Console that belongs to no project: the onboarding, the team, or the account settings. */
  | { kind: "home", page: ConsoleAccountPage }
  /**
   * An `/open` link from `GET /_vitehub` of an app: the Console asks the app for a Site access link and goes back to
   * `page` of the app, signed in. With `visit`, the link came from the Console's `/visit`, `state` is the state hash of
   * the app, and the Console signs a Site access token itself.
   */
  | { kind: "site", page: string, state: string, visit?: true }
  /** The Console could not sign the browser in to the app of a `/_vitehub` link. `linked` is false for an app of no team project. */
  | { kind: "site-refused", url: string, page: string, linked: boolean, message?: string }
  /**
   * The OAuth callback of the MCP client, `/mcp-client/callback`. `search` is its query, with the code and the state.
   * The Console finishes the sign-in for the person, before it opens a project.
   */
  | { kind: "mcp-callback", search: string, problem?: Pick<ConsoleProjectProblem, "title" | "message" | "fix"> }
  | { kind: "ready" }

/** The pages of an `account` Console outside the projects. Each one has its own path, such as `/team`. */
export const consoleAccountPages = ["home", "team", "team-settings", "env-values", "mcp-client", "trash", "settings"] as const
export type ConsoleAccountPage = typeof consoleAccountPages[number]

function accountPageOf({ home, pathname }: ConsoleAccountBoot): ConsoleAccountPage | undefined {
  const base = home.replace(/\/+$/, "")
  const path = pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname
  const page = /^\/([a-z-]+)\/?$/.exec(path)?.[1]
  return consoleAccountPages.find(item => item === page)
}

interface ConsoleProjectsState {
  mode: ConsoleProjectsMode
  pageOrigin: string
  store: ConsoleProjectStore
  navigate: (url: string) => void
  home: string
  current: ShallowRef<ConsoleLinkedProject | undefined>
  info: ShallowRef<ConsoleProjectInfo | undefined>
  gate: ShallowRef<ConsoleProjectGate>
  projects: ShallowRef<ConsoleLinkedProject[]>
  statuses: ShallowRef<Readonly<Record<string, ConsoleProjectStatus>>>
  names: ShallowRef<Readonly<Record<string, string>>>
  linkOpen: Ref<boolean>
  account: ShallowRef<ConsoleAccount | undefined>
  openingView: "app" | "shell"
}

let state: ConsoleProjectsState | undefined
let probeVersion = 0
let earlyProbe: { id: string, read: ConsoleStoredRead<ConsoleProjectProbe> } | undefined
let projectRead: { id: string, read: ConsoleStoredRead<ConsoleProjectProbe> } | undefined
let reloading = false
const awaited = new Set<ConsoleStoredRead<ConsoleProjectProbe>>()
let accountRead: ConsoleStoredRead<ConsoleAccount | undefined> | undefined
let openedFromDevice = false
let resolveReady: (() => void) | undefined
const ready = new Promise<void>((resolve) => {
  resolveReady = resolve
})

function useState(): ConsoleProjectsState {
  if (state) return state
  const opened = startConsoleProjects({ base: "", home: "/_vitehub/", mode: "embedded", navigate: () => {}, pageOrigin: "http://localhost", storage: memoryProjectStorage() })
  opened.gate.value = { kind: "ready" }
  resolveReady?.()
  return opened
}

/** The project state of the page. `startConsoleProjects()` sets it before the app mounts. */
export function useConsoleProjects(): Readonly<ConsoleProjectsState> {
  return useState()
}

/** Resolves when the Console may send requests to the project, after the boot gate opened it. */
export function consoleProjectReady(): Promise<void> {
  return ready
}

function targetOf(projects: Pick<ConsoleProjectsState, "mode">, project: Pick<ConsoleLinkedProject, "id" | "url">): ConsoleProjectTarget {
  const target = consoleProjectTarget(project)
  return projects.mode === "account" ? { ...target, origin: "", base: `/p/${encodeURIComponent(project.id)}` } : target
}

function applyTransport(target: Pick<ConsoleProjectTarget, "base" | "origin">): void {
  const projects = useState()
  if (projects.mode === "account") {
    const current = projects.current.value
    const app = current ? consoleProjectTarget(current) : undefined
    const memberSections = current && projects.account.value?.projects.find(project => project.id === current.id)?.memberSections
    setConsoleProject({ ...target, ...(app ? { app: { origin: app.origin, base: app.base } } : {}), ...(memberSections ? { memberSections } : {}), remote: true })
    return
  }
  setConsoleProject(target)
}

/** Start the project state. Embedded mode opens the app of the page, at `base`. Account mode opens the active project. */
export function startConsoleProjects(options: {
  account?: ConsoleAccount | undefined
  base: string
  home: string
  mode: ConsoleProjectsMode
  navigate: (url: string) => void
  pageOrigin: string
  storage: ConsoleProjectStorage
}): ConsoleProjectsState {
  const store = createConsoleProjectStore(options.storage)
  const projects = store.list()
  let current: ConsoleLinkedProject | undefined
  if (options.mode === "embedded") {
    const url = `${options.pageOrigin}${options.base}`
    current = store.find(url) ?? { id: "", url }
  }
  else {
    current = store.active() ?? projects[0]
    if (current && !store.active()) store.select(current.id)
  }
  const started: ConsoleProjectsState = {
    current: shallowRef(current),
    gate: shallowRef(options.mode !== "embedded" && !current ? { kind: "empty" } : { kind: "opening" }),
    account: shallowRef(options.account),
    openingView: "app",
    home: options.home,
    info: shallowRef(),
    linkOpen: ref(false),
    mode: options.mode,
    names: shallowRef({}),
    navigate: options.navigate,
    pageOrigin: options.pageOrigin,
    projects: shallowRef(projects),
    statuses: shallowRef({}),
    store,
  }
  state = started
  if (options.mode === "embedded") applyTransport({ origin: "", base: options.base })
  else if (current) applyTransport(targetOf(started, current))
  return started
}

function open(info: ConsoleProjectInfo): void {
  const projects = useState()
  projects.info.value = info
  const current = projects.current.value
  if (current?.id) {
    projects.statuses.value = { ...projects.statuses.value, [current.id]: "ready" }
    rememberConsoleProjectName(current.id, info.name)
    if (projects.mode === "account") rememberAccountProject(projects.account.value?.teamId, current.id)
  }
  if (projects.mode === "account" && current?.id !== mcpChecked) {
    mcpChecked = current?.id
    setConsoleMcpSection(consoleSectionsPath, false)
    void showMcpSection().catch(() => undefined)
  }
  if (info.navigation) seedConsoleNavigation(consoleSectionsPath, info.navigation)
  else reloadConsoleNavigation(consoleSectionsPath)
  projects.gate.value = { kind: "ready" }
  resolveReady?.()
}

let mcpChecked: string | undefined

async function showMcpSection(): Promise<void> {
  const origin = consoleProject().app?.origin
  if (!origin) return
  const { requestConsoleMcp } = await import("./mcp-client")
  const { servers } = await requestConsoleMcp("mcp-client.list", { origin })
  if (servers.length && mcpChecked === useState().current.value?.id) setConsoleMcpSection(consoleSectionsPath, true)
}

function readProject(id: string): ConsoleStoredRead<ConsoleProjectProbe> {
  return readStored(consoleProjectKey(id), ({ signal }) => probeConsoleProject({ origin: "", base: `/p/${encodeURIComponent(id)}` }, { signal }))
}

function gateOf(probe: ConsoleProjectProbe, target: ConsoleProjectTarget): ConsoleProjectGate | undefined {
  if (probe.kind === "ready") return undefined
  const projects = useState()
  if (projects.mode === "embedded") return undefined
  const problem = consoleProjectProblem(probe, { host: consoleProjectHost(target), url: target.url })
  if (problem.kind === "missing" || consoleProjectNeedsKey(problem.code)) {
    const linked = projects.account.value?.projects.find(project => project.url === target.url)
    if (linked) return { kind: "setup", project: linked, problem }
  }
  return { kind: "problem", problem }
}

/**
 * Read `project.get` of the current project and open it, or set the gate that says what it needs. An `account` Console
 * opens at once from the answer that the device kept, then applies the answer of this visit: another navigation, or
 * the step that the project needs now.
 */
export async function openConsoleProject(): Promise<void> {
  const projects = useState()
  const current = projects.current.value
  if (!current) {
    projects.gate.value = { kind: "empty" }
    return
  }
  const version = ++probeVersion
  const project = projects.account.value?.projects.find(project => project.id === current.id)
  if (project && project.publicKey === null) {
    projects.gate.value = { kind: "setup", project }
    return
  }
  projects.gate.value = { kind: "opening" }
  const early = earlyProbe
  earlyProbe = undefined
  if (early && early.id !== current.id) early.read.stop()
  let probe: ConsoleProjectProbe
  if (projects.mode === "embedded") probe = await probeConsoleProject({ ...consoleProjectTarget(current), origin: "" })
  else {
    let read = projectRead?.id === current.id ? projectRead.read : undefined
    if (read) void read.read.refresh()
    else {
      projectRead?.read.stop()
      read = early?.id === current.id ? early.read : readProject(current.id)
      projectRead = { id: current.id, read }
      followProject(read, current)
      if (openedFromDevice && read.stored?.kind === "ready") open(read.stored.info)
    }
    awaited.add(read)
    try {
      probe = await read.answer()
    }
    finally {
      awaited.delete(read)
    }
  }
  if (projects !== state || version !== probeVersion || projects.current.value !== current) return
  applyProbe(probe, current)
}

function followProject(read: ConsoleStoredRead<ConsoleProjectProbe>, current: ConsoleLinkedProject): void {
  const projects = useState()
  watch(read.read.status, (status) => {
    if (status !== "success" || awaited.has(read) || !read.read.data.value) return
    if (projects !== state || projectRead?.read !== read || projects.current.value !== current) return
    const gate = projects.gate.value.kind
    if (gate === "home" || gate === "account" || gate === "empty") return
    applyProbe(read.read.data.value, current)
  }, { flush: "sync" })
}

function applyProbe(probe: ConsoleProjectProbe, current: ConsoleLinkedProject): void {
  const projects = useState()
  const gate = gateOf(probe, consoleProjectTarget(current))
  if (gate) {
    projects.gate.value = gate
    return
  }
  if (probe.kind === "ready") open(probe.info)
  else {
    projects.gate.value = { kind: "ready" }
    resolveReady?.()
  }
}

/**
 * Make a project of the team active and load the Console for it. Before the Console shows a project, it opens the
 * project in place.
 */
export function switchConsoleProject(id: string): void {
  const projects = useState()
  if (projects.mode === "account" && projects.gate.value.kind === "home") {
    openAccountProject(id)
    return
  }
  projects.store.select(id)
  const project = projects.store.get(id)
  const path = projects.mode === "account" && project ? rememberAccountProjectPath(projects, id) : projects.home
  if (projects.gate.value.kind === "ready" || !project) {
    projects.navigate(path)
    return
  }
  projects.current.value = project
  projects.projects.value = projects.store.list()
  applyTransport(targetOf(projects, project))
  void openConsoleProject()
}

/** Move a project of the team of an `account` Console to Trash. The project itself does not change. */
export async function forgetConsoleProject(id: string): Promise<void> {
  const projects = useState()
  if (projects.mode !== "account" || !projects.store.get(id)) return
  const { archiveConsoleAccountProject } = await import("./account")
  await archiveConsoleAccountProject(id)
  reloadConsoleAccount()
}

/** Read `project.get` of every project of the team, for the status dots of the switcher. */
export async function checkConsoleProjects(): Promise<void> {
  const projects = useState()
  const store = projects.store
  const teamId = projects.account.value?.teamId
  const opened = projects.gate.value.kind === "ready" ? projects.current.value?.id : undefined
  const pending = projects.projects.value.filter(project => project.id !== opened)
  await Promise.all(pending.map(async (project) => {
    const stored = projects.mode === "account" ? readProject(project.id) : undefined
    if (stored?.stored?.kind === "ready") rememberConsoleProjectName(project.id, stored.stored.info.name)
    const answer = stored ? stored.answer() : probeConsoleProject(targetOf(projects, project))
    const probe = await answer.catch((): ConsoleProjectProbe => ({ kind: "unreachable" }))
    stored?.stop()
    if (projects !== state || reloading || projects.account.value?.teamId !== teamId) return
    if (projects.store !== store && !projects.projects.value.some(current => current.id === project.id && current.url === project.url)) return
    const status: ConsoleProjectStatus = probe.kind === "ready" ? "ready" : probe.kind === "signed" ? "sign-in" : "unreachable"
    if (projects.statuses.value[project.id] !== status) projects.statuses.value = { ...projects.statuses.value, [project.id]: status }
    if (probe.kind === "ready") rememberConsoleProjectName(project.id, probe.info.name)
  }))
}

/** Keep the name that a project of an `account` Console reported, for `consoleProjectDisplayName()`. */
export function rememberConsoleProjectName(id: string, name: string | undefined): void {
  const projects = useState()
  const value = name?.trim()
  if (projects.mode !== "account" || !value || projects.names.value[id] === value) return
  projects.names.value = { ...projects.names.value, [id]: value }
}

/**
 * The name that the Console shows for a project: the label that the person gave the link, else the name that the app
 * reports in `project.get`, else the host. The app reports its `package.json` name, such as `acme-docs`, so the label
 * wins.
 */
export function consoleProjectDisplayName(project: { id: string, label?: string | null, url: string }): string {
  return project.label || useState().names.value[project.id] || consoleProjectHost(project)
}

export function consoleOpenProjectName(reported?: string): { name: string, nameSource?: "label" | "app" } {
  const projects = useState()
  const current = projects.current.value
  const label = current?.label
  if (projects.mode === "account" && label) return { name: label, nameSource: "label" }
  const appName = projects.info.value?.name || reported
  if (appName) return { name: appName, nameSource: "app" }
  if (label) return { name: label, nameSource: "label" }
  const cachedName = current && projects.names.value[current.id]
  if (cachedName) return { name: cachedName, nameSource: "app" }
  return { name: current ? consoleProjectHost(current) : "App" }
}

/** Invite in the app switcher sets it: the Members page opens with its email field focused. */
export const consoleInviteRequested: Ref<boolean> = ref(false)

/** Only owners and admins of a team link and unlink its apps. */
export function canManageConsoleProjects(account: Pick<ConsoleAccount, "roles">): boolean {
  return account.roles.includes("owner") || account.roles.includes("admin")
}

const accountProjectKey = (teamId: string) => `vitehub-console:account-project:${teamId}`

function rememberAccountProject(teamId: string | undefined, projectId: string): boolean {
  if (!teamId) return false
  const key = accountProjectKey(teamId)
  try {
    globalThis.localStorage?.setItem(key, projectId)
  }
  catch {
    // Local storage may be disabled; session storage still tracks the active project.
  }
  try {
    const tab = globalThis.sessionStorage
    if (!tab) return false
    tab.setItem(key, projectId)
    return true
  }
  catch {
    return false
  }
}

function readAccountProject(storage: "sessionStorage" | "localStorage", key: string): string | undefined {
  try {
    return globalThis[storage]?.getItem(key) ?? undefined
  }
  catch {
    return undefined
  }
}

function rememberedAccountProject(account: ConsoleAccount): string | undefined {
  if (!account.teamId) return undefined
  const key = accountProjectKey(account.teamId)
  const tab = readAccountProject("sessionStorage", key)
  if (tab && account.projects.some(project => project.id === tab)) return tab
  const browser = readAccountProject("localStorage", key)
  return account.projects.find(project => project.id === browser)?.id
}

const favoriteProjectsKey = (teamId: string) => `vitehub-console:favorite-projects:${teamId}`

/** The apps of a team that the person starred in the app switcher, kept in this browser. */
export function favoriteAccountProjects(teamId: string | undefined): string[] {
  if (!teamId) return []
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(favoriteProjectsKey(teamId)) ?? "[]")
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []
  }
  catch {
    return []
  }
}

/** Star an app of a team, or remove its star. Returns the starred apps of the team. */
export function toggleFavoriteAccountProject(teamId: string | undefined, projectId: string): string[] {
  const favorites = favoriteAccountProjects(teamId)
  const next = favorites.includes(projectId) ? favorites.filter(id => id !== projectId) : [...favorites, projectId]
  if (!teamId) return next
  try {
    globalThis.localStorage?.setItem(favoriteProjectsKey(teamId), JSON.stringify(next))
  }
  catch {
    // Storage may be disabled or full; keep the updated favorites in memory.
  }
  return next
}

function comparableProjectUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname.replace(/\/_vitehub(?:\/.*)?$/, "").replace(/\/+$/, "")}`
  }
  catch {
    return undefined
  }
}

type ConsoleOpenProject = Pick<ConsoleAccountProject, "id" | "url"> & Partial<Pick<ConsoleAccountProject, "publicKey">>

function consoleOpenTarget(search: string, projects: readonly ConsoleOpenProject[]) {
  const query = new URLSearchParams(search)
  const project = comparableProjectUrl(query.get("project") ?? "")
  const path = normalizeConsolePath(query.get("path") ?? "/")
  if (!project || !path) return undefined
  const app = query.get("app")
  const appOnly = /^\/agents\/[^/?#]+\/invocations\/[^/?#]+\/?(?:[?#]|$)/.test(path) && !consoleSiteLink(search)
  const match = projects.find(candidate => comparableProjectUrl(candidate.url) === project && (!app || candidate.id === app) && (!appOnly || candidate.publicKey !== null))
  return { project, path, app, appOnly, id: match?.id }
}

/**
 * The app and the page of a link from `hostedConsoleUrl()`, `/open?project=<app URL>&path=<Console path>`, among the
 * projects of the team. An `app=<id>` parameter picks the project when two teams link the same URL, as the Console's
 * `/visit` sends it. `undefined` when the link names no project of the team, or a path that is not a Console page.
 */
export function consoleOpenLink(search: string, projects: readonly ConsoleOpenProject[]): { id: string, path: string } | undefined {
  const target = consoleOpenTarget(search, projects)
  return target?.id ? { id: target.id, path: target.path } : undefined
}

/**
 * The app page and state of an `/open` link from `GET /_vitehub`, `/open?project=<app URL>&site=<page>&state=<state>`,
 * or from the Console's `/visit`, `/open?project=<app URL>&site=<page>&visit=<state hash>`, or `undefined` for another
 * link. `page` is a path of the app below its base, such as `/runs/42`.
 */
export function consoleSiteLink(search: string): { url: string, page: string, state: string, visit?: true } | undefined {
  const query = new URLSearchParams(search)
  const url = comparableProjectUrl(query.get("project") ?? "")
  const page = query.get("site")
  const visit = query.get("visit")
  const state = visit ?? query.get("state") ?? ""
  if (!url || page === null || !/^[\w-]{43}$/.test(state)) return undefined
  if (!page.startsWith("/") || page.startsWith("//") || page.includes("\\")) return undefined
  return { url, page, state, ...(visit === null ? {} : { visit: true as const }) }
}

/**
 * The address of an `/open` link that the Console opens again after a sign-in, such as
 * `/open?project=https%3A%2F%2Fapp.example.com&path=%2Fkv`. It keeps only the project and the path of the link.
 * `undefined` when the link names no project URL or a path that is not a Console page.
 */
export function consoleOpenReturnPath(home: string, search: string): string | undefined {
  const query = new URLSearchParams(search)
  const project = query.get("project") ?? ""
  const path = query.get("path") ?? "/"
  if (!comparableProjectUrl(project) || !normalizeConsolePath(path)) return undefined
  const site = consoleSiteLink(search)
  const back = site ? `&site=${encodeURIComponent(site.page)}&${site.visit ? "visit" : "state"}=${site.state}` : ""
  const app = query.get("app")
  return `${home.replace(/\/+$/, "")}/open?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}${back}${app ? `&app=${encodeURIComponent(app)}` : ""}`
}

/** The `/invite/<id>` page: the invitation id, or `undefined` on another page. */
export function consoleInvitationOf(pathname: string): string | undefined {
  const match = /^\/invite\/([^/]+)\/?$/.exec(pathname)
  return match ? decodeURIComponent(match[1]!) : undefined
}

/** The boot read of an `account` Console (`@vite-hub/console`, server/api/account.get.ts). */
export const consoleAccountPath = "/api/account"

const consoleAccountProjectSchema = v.object({
  id: v.string(),
  keyVariable: v.nullable(v.string()),
  label: v.nullable(v.string()),
  memberSections: v.optional(v.array(v.string())),
  publicKey: v.nullable(v.string()),
  url: v.string(),
})

const consoleAccountTeamSchema = v.object({
  id: v.string(),
  logo: v.optional(v.string()),
  name: v.string(),
  owner: v.optional(v.string()),
  slug: v.string(),
})

const consoleAccountSchema = v.object({
  defaultTeamInvitation: v.optional(v.object({ id: v.string(), teamName: v.string() })),
  hasEmail: v.boolean(),
  hiddenPersonalTeamId: v.optional(v.string()),
  projects: v.array(consoleAccountProjectSchema),
  roles: v.array(v.string()),
  teamId: v.optional(v.string()),
  teams: v.array(consoleAccountTeamSchema),
  user: v.object({
    email: v.string(),
    id: v.string(),
    image: v.optional(v.nullable(v.string())),
    name: v.string(),
  }),
})

/**
 * The signed-in account, its teams, and the projects of its team, with one session check, or `undefined` before
 * sign-in. With a session cookie, the page HTML already started this request.
 */
export async function loadConsoleAccount(): Promise<ConsoleAccount | undefined> {
  const response = await fetch(consoleAccountPath, { credentials: "same-origin" })
  if (response.status === 401 || response.status === 403) return undefined
  if (!response.ok) throw await consoleResponseError(response)
  const payload: unknown = await response.json()
  const parsed = v.safeParse(consoleAccountSchema, payload)
  if (!parsed.success) throw new ConsoleRequestError(response.status, "The Console account response was not valid.")
  return parsed.output
}

function withSiteHash(search: string, hash: string): string {
  const query = new URLSearchParams(search)
  const site = query.get("site")
  if (!hash || hash === "#" || site === null || site.includes("#")) return search
  query.set("site", `${site}${hash}`)
  return `?${query}`
}

interface ConsoleAccountBoot {
  home: string
  navigate: (url: string) => void
  pageOrigin: string
  pathname: string
  search?: string
  hash?: string
  showPath: (path: string) => void
  boot?: string
}

const signInSearch = "?welcome"

function isOpenPath(options: ConsoleAccountBoot): boolean {
  return options.pathname.replace(/\/+$/, "") === `${options.home.replace(/\/+$/, "")}/open`
}

/**
 * Start an `account` Console. Returns the address that the page shows before its router reads it: the page of an
 * `/open` link, or `undefined` to keep the address.
 *
 * With a session cookie, the page opens at once from the account and the `project.get` answer that the device kept
 * from the last visit of this account, then reads both again. When the new answers open another page, such as for
 * another person, another team, or an app that the team unlinked, the Console deletes the stored answers and loads
 * the page again.
 */
export async function startConsoleAccount(options: ConsoleAccountBoot): Promise<string | undefined> {
  showAccountPath = options.showPath
  await openDevice({ version: consoleDeviceVersion })
  const signedIn = options.boot === "app" || options.boot === "shell"
  let accountLoads = 0
  const read = readStored(consoleAccountKey, () => {
    accountLoads++
    return loadConsoleAccount()
  }, { account: account => account?.user.id ?? null })
  accountRead = read
  const stored = signedIn && read.stored && opensFromStored(read.stored, options) ? read.stored : undefined
  const search = options.search ?? ""
  const open = isOpenPath(options)
  const linked = open ? undefined : new URLSearchParams(search).get("app")
  if (signedIn && !stored && linked && !accountPageOf(options)) earlyProbe = { id: linked, read: readProject(linked) }
  openedFromDevice = Boolean(stored)
  const active = stored ?? await read.answer().catch(() => undefined)
  const target = open && active?.teams.some(team => team.id !== active.teamId) ? consoleOpenTarget(search, active.projects) : undefined
  let account = active
  if (target && !target.id) {
    const { switchToConsoleProjectTeam } = await import("./account")
    if (await switchToConsoleProjectTeam(target.project, target.app, target.appOnly).catch(() => false)) {
      await clearDevice()
      account = await read.answer().catch(() => undefined)
    }
  }
  const address = startAccountState(account, options)
  watch(read.read.status, (status) => {
    if (status !== "success" || accountRead !== read) return
    const checkingStored = stored && accountLoads === 1
    const consumed = !checkingStored && open && useState().account.value
    refreshConsoleAccount(read.read.data.value, consumed ? options.home : `${options.pathname}${options.search ?? ""}`)
  })
  return address
}

function startAccountState(account: ConsoleAccount | undefined, options: ConsoleAccountBoot): string | undefined {
  let storage = memoryProjectStorage()
  let missingApp = false
  let address: string | undefined
  const openPath = isOpenPath(options)
  const search = openPath ? withSiteHash(options.search ?? "", options.hash ?? "") : options.search ?? ""
  const site = openPath ? consoleSiteLink(search) : undefined
  let siteGate: ConsoleProjectGate | undefined
  const mcpCallback = options.pathname.replace(/\/+$/, "") === `${options.home.replace(/\/+$/, "")}${consoleMcpCallbackPath}`
  if (account && !mcpCallback) {
    const home = options.home.replace(/\/+$/, "")
    const opened = openPath ? consoleOpenLink(search, account.projects) : undefined
    if (opened && !site) address = `${home}${opened.path}`
    const requested = openPath ? opened?.id : new URLSearchParams(search).get("app")
    const linked = account.projects.find(project => project.id === requested)
    if (linked) rememberAccountProject(account.teamId, linked.id)
    else if (site) siteGate = { kind: "site-refused", url: site.url, page: site.page, linked: false }
    else if (requested || openPath) missingApp = true
    if (site && opened) siteGate = { kind: "site", page: site.page, state: site.state, ...(site.visit ? { visit: site.visit } : {}) }
    storage = accountProjectStorage(account, linked?.id ?? rememberedAccountProject(account) ?? account.projects[0]?.id)
  }
  const started = startConsoleProjects({ account, base: "", home: options.home, mode: "account", navigate: options.navigate, pageOrigin: options.pageOrigin, storage })
  if (options.boot === "shell") started.openingView = "shell"
  const welcome = options.pathname === options.home && search === signInSearch
  const invitation = welcome ? account?.defaultTeamInvitation?.id : consoleInvitationOf(options.pathname)
  const showApps = welcome && account && !invitation
  if (welcome) address = showApps ? appsPath(options.home) : options.home
  const page = showApps ? "home" : accountPageOf(options)
  consoleInviteRequested.value = Boolean(account && page === "team" && new URLSearchParams(search).get("invite") === "1")
  const returnTo = openPath ? consoleOpenReturnPath(options.home, search)
    : page === "settings" && (options.hash === "#connect-ai" || options.hash === "#vitehub-settings-api-keys") ? `/settings${options.hash}`
    : !account && options.pathname === options.home && !search && !options.hash ? `${options.home}${signInSearch}` : undefined
  if (!account || invitation) started.gate.value = { kind: "account", ...(invitation ? { invitation } : {}), ...(returnTo ? { returnTo } : {}) }
  else if (mcpCallback) {
    started.gate.value = { kind: "mcp-callback", search: options.search ?? "" }
    address = options.pathname
  }
  else if (siteGate) started.gate.value = siteGate
  else if (page) started.gate.value = { kind: "home", page }
  else if (missingApp) started.gate.value = { kind: "home", page: "home" }
  if (started.gate.value.kind !== "opening" || started.current.value?.id !== earlyProbe?.id) {
    earlyProbe?.read.stop()
    earlyProbe = undefined
  }
  return consoleInviteRequested.value ? options.pathname : address ?? (missingApp ? options.home : undefined)
}

function projectAccessKey(account: ConsoleAccount, id: string): string {
  const app = account.projects.find(project => project.id === id)
  return JSON.stringify([account.teamId, account.roles, app?.url, app?.publicKey, app?.memberSections])
}

function refreshConsoleAccount(fresh: ConsoleAccount | undefined, reloadPath: string): void {
  const projects = useState()
  const shown = projects.account.value
  if (!shown) {
    if (fresh) reloadConsolePage(reloadPath)
    return
  }
  const current = projects.current.value
  const store = fresh && createConsoleProjectStore(accountProjectStorage(fresh, current?.id))
  const sameApp = current ? store?.get(current.id)?.url === current.url : projects.gate.value.kind !== "empty" || !store?.list().length
  const callback = projects.gate.value.kind === "mcp-callback"
  if (!fresh || !store || fresh.user.id !== shown.user.id || (!callback && (fresh.teamId !== shown.teamId || !sameApp))) {
    ++probeVersion
    reloadConsolePage(reloadPath)
    return
  }
  projects.account.value = fresh
  if (current && projectAccessKey(shown, current.id) !== projectAccessKey(fresh, current.id)) applyTransport(targetOf(projects, current))
  projects.store = store
  projects.projects.value = store.list()
}

function accountProjectStorage(account: ConsoleAccount, active: string | undefined): ConsoleProjectStorage {
  const storage = memoryProjectStorage()
  storage.setItem(consoleProjectsStorageKey, JSON.stringify({
    ...(active ? { active } : {}),
    projects: account.projects.map(project => ({ id: project.id, url: project.url, ...(project.label ? { label: project.label } : {}) })),
  }))
  return storage
}

function opensFromStored(account: ConsoleAccount, options: ConsoleAccountBoot): boolean {
  if (options.pathname === options.home && options.search === signInSearch) return false
  const home = options.home.replace(/\/+$/, "")
  if (options.pathname.replace(/\/+$/, "") === `${home}${consoleMcpCallbackPath}`) return false
  if (isOpenPath(options)) return consoleOpenLink(options.search ?? "", account.projects) !== undefined
  const linked = new URLSearchParams(options.search ?? "").get("app")
  return !linked || account.projects.some(project => project.id === linked)
}

/**
 * The ticket link of a `site.link` answer, or `undefined` when it is not `<app>/_vitehub/rpc?ticket=vt1_...` of the app
 * that the Console opened. The Console sends the browser to it, so a linked app must not pick another site.
 */
export function siteTicketUrl(value: unknown, projectUrl: string): string | undefined {
  const app = comparableProjectUrl(projectUrl)
  if (typeof value !== "string" || !app) return undefined
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    return undefined
  }
  if (`${url.origin}${url.pathname}` !== `${app}/_vitehub/rpc` || !/^vt1_[\w-]{43}$/.test(url.searchParams.get("ticket") ?? "")) return undefined
  return url.href
}

/**
 * The token link of a `POST /api/projects/<id>/site/token` answer, or `undefined` when it is not
 * `<app>/_vitehub/site?token=vst1.…` of the app that the Console opened.
 */
export function siteTokenRedirect(value: unknown, projectUrl: string): string | undefined {
  const app = comparableProjectUrl(projectUrl)
  const url = typeof value === "string" && app ? URL.parse(value) : null
  if (!url || `${url.origin}${url.pathname}` !== `${app}/_vitehub/site` || !/^vst1\.[A-Z0-9_]{1,64}\.[\w-]+\.[\w-]+$/.test(url.searchParams.get("token") ?? "")) return undefined
  return url.href
}

/**
 * Sign the browser in to the app of a `/_vitehub` link, and replace this page with the link, so Back does not open the
 * used link again. A link from the Console's `/visit` gets a Site access token from the Console. A link of an older app
 * asks the app for a Site access link bound to the state of its route. A refusal shows why.
 */
export async function openConsoleSite(): Promise<void> {
  const projects = useState()
  const gate = projects.gate.value
  const current = projects.current.value
  if (gate.kind !== "site" || !current) return
  const refuse = (message: string) => {
    projects.gate.value = { kind: "site-refused", url: current.url, page: gate.page, linked: true, message }
  }
  let url: string | undefined
  try {
    if (gate.visit) {
      const response = await fetch(`/api/projects/${encodeURIComponent(current.id)}/site/token`, {
        body: JSON.stringify({ path: gate.page, state: gate.state }),
        credentials: "same-origin",
        headers: { accept: "application/json", "content-type": "application/json" },
        method: "POST",
      })
      if (!response.ok) throw await consoleResponseError(response)
      url = siteTokenRedirect(Reflect.get(Object(await response.json()), "url"), current.url)
    }
    else {
      const [{ requestConsoleOperation }, { siteAccessOperations }] = await Promise.all([import("./request"), import("./site-access")])
      url = siteTicketUrl(Reflect.get(Object(await requestConsoleOperation(siteAccessOperations.link, { path: gate.page, state: gate.state })), "url"), current.url)
    }
  }
  catch (error) {
    refuse(error instanceof Error ? error.message : "Try again.")
    return
  }
  if (!url) {
    refuse(gate.visit ? "The Console did not return a sign-in link of this app." : "The app did not return a sign-in link of its own.")
    return
  }
  const location: unknown = Reflect.get(globalThis, "location")
  Reflect.apply(Reflect.get(Object(location), "replace"), location, [url])
}

let showAccountPath: ((path: string) => void) | undefined

/**
 * Show a page of an `account` Console outside the projects, such as `/team`. Before a project opens, the page changes in
 * place. In an open project, the Console loads again, because the router owns the path there.
 */
export function showConsoleAccountPage(page: ConsoleAccountPage, action?: "invite" | "connect-ai"): void {
  const projects = useState()
  ++probeVersion
  const anchor = page === "settings" && action === "connect-ai" ? "#connect-ai" : ""
  const path = `${projects.home.replace(/\/+$/, "")}/${page}${anchor}`
  const invite = page === "team" && action === "invite"
  if (projects.gate.value.kind === "ready") {
    projects.navigate(invite ? `${path}?invite=1` : path)
    return
  }
  consoleInviteRequested.value = invite
  showAccountPath?.(path)
  projects.gate.value = { kind: "home", page }
}

/** The address of one app of the team, which opens that app in any tab. */
export function accountProjectPath(id: string): string {
  return `${useState().home}?app=${encodeURIComponent(id)}`
}

function rememberAccountProjectPath(projects: ConsoleProjectsState, id: string): string {
  return rememberAccountProject(projects.account.value?.teamId, id) ? projects.home : accountProjectPath(id)
}

/** The account MCP client page, relative to the Console mount. */
export const consoleMcpClientPath = "/mcp-client"

export { consoleMcpCallbackPath }

const consoleMcpReturnKey = (state: string) => `vitehub-console:mcp-return:${state}`

/**
 * Keep the open project for the sign-in at `authorizationUrl`, so its callback returns to the MCP page of that project.
 * Without tab storage, the callback returns to the account MCP client page.
 */
export function rememberConsoleMcpReturn(authorizationUrl: string): void {
  const project = useState().current.value?.id
  const state = new URL(authorizationUrl).searchParams.get("state")
  if (!project || !state) return
  try {
    globalThis.sessionStorage.setItem(consoleMcpReturnKey(state), project)
  }
  catch {
    return
  }
}

function takeConsoleMcpReturn(state: string | null): string | undefined {
  if (!state) return undefined
  try {
    const id = globalThis.sessionStorage.getItem(consoleMcpReturnKey(state))
    globalThis.sessionStorage.removeItem(consoleMcpReturnKey(state))
    return useState().account.value?.projects.find(project => project.id === id)?.id
  }
  catch {
    return undefined
  }
}

/**
 * Finish the MCP sign-in of the callback page of an `account` Console, then open the new connection. A sign-in that began
 * in the MCP page of a project returns to that project. Any other sign-in returns to the account MCP client page.
 */
export async function finishConsoleMcpSignIn(): Promise<void> {
  const projects = useState()
  const gate = projects.gate.value
  if (gate.kind !== "mcp-callback") return
  const query = new URLSearchParams(gate.search)
  const input = Object.fromEntries(Object.entries({ code: query.get("code"), error: query.get("error"), errorDescription: query.get("error_description"), iss: query.get("iss"), state: query.get("state") }).filter(([, value]) => value))
  try {
    const { requestConsoleMcp } = await import("./mcp-client")
    const connection = await requestConsoleMcp("mcp-client.complete", input)
    const project = takeConsoleMcpReturn(query.get("state"))
    if (project) rememberAccountProject(projects.account.value?.teamId, project)
    projects.navigate(`${projects.home.replace(/\/+$/, "")}${project ? "/mcp" : consoleMcpClientPath}?connection=${encodeURIComponent(connection.id)}`)
  }
  catch (error) {
    const fix = error instanceof ConsoleRequestError ? error.fix : undefined
    projects.gate.value = { ...gate, problem: { title: "Couldn't finish the sign-in", message: error instanceof Error ? error.message : "Try again.", ...(fix ? { fix } : {}) } }
  }
}

/** Open a project of the team from a page outside the projects. The Console loads again at its home path. */
export function openAccountProject(id: string): void {
  const projects = useState()
  projects.navigate(rememberAccountProjectPath(projects, id))
}

/** Set the active team only when the person opens a destination from the switcher or account menu. */
export async function openConsoleTeam(team: string, path: string): Promise<void> {
  const { switchConsoleTeam } = await import("./account")
  await switchConsoleTeam(team)
  reloadConsolePage(path)
}

/** Link an app to the selected team, then open it. Until the app keeps the hash of its token, it opens on the setup step. */
export async function linkAccountProject(url: string, label?: string, kind?: "site", team?: string): Promise<void> {
  const { linkConsoleAccountProject } = await import("./account")
  const project = await linkConsoleAccountProject(url.trim(), label?.trim() || undefined, kind, team)
  if (team) return openConsoleTeam(team, accountProjectPath(project.id))
  reloadConsolePage(rememberAccountProjectPath(useState(), project.id))
}

/** Rename an app of the active team. An empty label removes it, so the Console shows the name that the app reports. */
export async function renameAccountProject(id: string, label: string): Promise<void> {
  const { renameConsoleAccountProject } = await import("./account")
  await renameConsoleAccountProject(id, label)
}

/**
 * Load the Console again from its home page, such as after a sign-in, a team switch, or a new project. The account
 * changed, so the next page must not open from the stored one: the stored answers go first. With `page`, the Console
 * opens that account page, such as Trash after a restore.
 */
export function reloadConsoleAccount(page?: ConsoleAccountPage): void {
  const projects = useState()
  const gate = projects.gate.value
  if (page) reloadConsolePage(`${projects.home.replace(/\/+$/, "")}/${page}`)
  else reloadConsolePage(gate.kind === "account" && gate.invitation ? appsPath(projects.home) : projects.home)
}

/** Sign out of the Console, delete the stored answers in every tab, and load the Console again. */
export async function signOutConsole(): Promise<void> {
  const { endConsoleSession } = await import("./account")
  await endConsoleSession()
  stopConsoleReads()
  await setDeviceAccount(null)
  reloadConsoleAccount()
}

function reloadConsolePage(url: string): void {
  if (reloading) return
  reloading = true
  const projects = useState()
  stopConsoleReads()
  void clearDevice().then(() => projects.navigate(url))
}

function stopConsoleReads(): void {
  accountRead?.stop()
  accountRead = undefined
  projectRead?.read.stop()
  projectRead = undefined
}

function appsPath(home: string): string {
  return `${home.replace(/\/+$/, "")}/home`
}

/** The page that a completed sign-in opens: the requested Console link or the Console home. */
export function consoleSignInReturnPath(): string {
  const projects = useState()
  const gate = projects.gate.value
  return gate.kind === "account" && gate.returnTo ? gate.returnTo : appsPath(projects.home)
}

/** Load the Console after a sign-in on this page, such as with a passkey, at the page that the sign-in opens. */
export function finishConsoleSignIn(): void {
  useState().navigate(consoleSignInReturnPath())
}

/*
 * The activity comment that a forge Channel keeps on a pull request while the Agent runs.
 * Owns: finding the Channel's own comment, decoding and encoding its hidden state, rendering the sessions, tasks, links,
 * and answer, and the console link of a session.
 * Invariants: one process writes the comment of a target one update at a time (`githubActivityUpdates`), and
 * `githubActivityActiveRuns` counts the runs of a target in this process only. The state in the comment stays under its
 * size limits, and a comment that another identity wrote is never edited.
 * Does not: start runs or read webhook payloads.
 */
import type { ForgeProvider } from "@vite-hub/forge"
import { forgeErrorStatus } from "@vite-hub/internal/forge"
import { resolvePublicUrl } from "@vite-hub/runtime"
import { consoleInvocationUrl } from "@vite-hub/runtime/internal/console"
import { resolveRuntimeValue } from "@vite-hub/runtime/internal/context"
import { createHash } from "node:crypto"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { forgeActivityComments, forgeChannelFetch, forgeIdentity } from "../internal/forge-channel.ts"
import { forgeActivityComment } from "../internal/forge-events.ts"
import { loadForge } from "../internal/forge-module.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type {
  AgentActivityStatus,
  AgentActivityTask,
  AgentActivityUpdate,
  AgentChannelDefinition,
  AgentChannelTriggerContext,
  AgentRuntimeConfig,
} from "../types.ts"
import { githubAppForge, githubAppOptions, githubPullRequestAccess, resolveGithubAppOption } from "./github-app.ts"
import type {
  ForgeChannelServices,
  GitHubAppAccess,
  GitHubAppContext,
  GitHubAppOptions,
  GitHubChannelActivityOptions,
} from "./github-options.ts"
import { maybeNumber, maybeString } from "@vite-hub/channels/server/internal"

const githubActivityMarker = "<!-- vitehub-agent-activity:"
const githubActivityHistoryLimit = 10
const githubActivityLinkLimit = 3
const githubActivityLinkUrlLimit = 4_096
const githubActivityBodyLimit = 65_000
const githubActivityStateLimit = 50_000
const githubActivityCommentLookupLimit = 100
const githubActivityRestartLookupLimit = 500
const githubActivityPreviousRunLimit = 100
const githubActivityTaskLimit = 25
const githubActivityActiveRuns = new Map<string, Set<string>>()
const githubActivityUpdates = new Map<string, Promise<void>>()

function githubActivityDeadline(parent?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(30_000)
  return parent ? AbortSignal.any([parent, timeout]) : timeout
}

async function githubActivityAwait<T>(value: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void value.catch(() => {}); signal.throwIfAborted() }
  let abort!: () => void
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener("abort", abort, { once: true })
    if (signal.aborted) abort()
  })
  try { return await Promise.race([value, cancelled]) }
  finally { signal.removeEventListener("abort", abort) }
}
export interface GitHubActivityTarget {
  deliveryId?: string
  installationId?: number
  issue: number
  repository: string
}

interface GitHubActivityHistoryEntry {
  agentName?: string
  startedAt?: string
  updatedAt?: string
  summary?: string
  links: readonly { label: string, url: string }[]
  runId: string
  status?: AgentActivityStatus
}

interface GitHubActivityCommentState {
  current?: GitHubActivityHistoryEntry
  history: readonly GitHubActivityHistoryEntry[]
  previousRunIds: readonly string[]
}

interface GitHubActivityIdentity {
  appId?: number
  login?: string
}

async function githubAppIdentity<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig>,
  context: GitHubAppContext<TRuntimeConfig>,
  signal?: AbortSignal,
): Promise<GitHubActivityIdentity> {
  const options = githubAppOptions(app) || {}
  const forge = await githubAppForge(options, context)
  const [error, identity] = await forge.app(signal ? { signal } : {})
  if (!error) return { appId: identity.id }
  const status = forgeErrorStatus(error.cause)
  if (status !== undefined) throw agentDiagnostics.AGENT_R0351({ message: `[vitehub] GitHub metadata request failed with ${status}.`, cause: error })
  if ((await loadForge()).isForgeResponseError(error.cause)) throw agentDiagnostics.AGENT_R0355({ message: "[vitehub] GitHub App metadata did not include an ID and a slug.", cause: error })
  throw error
}

const githubActivityIdentityCacheTtlMs = 15 * 60_000
const githubActivityIdentityCacheLimit = 128

interface CachedGitHubActivityIdentity {
  expiresAt: number
  identity: GitHubActivityIdentity
}

async function githubActivityIdentity<TRuntimeConfig extends AgentRuntimeConfig>(
  provider: ForgeProvider,
  access: GitHubAppAccess,
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  context: GitHubAppContext<TRuntimeConfig>,
  signal?: AbortSignal,
  cache?: Map<string, CachedGitHubActivityIdentity>,
): Promise<GitHubActivityIdentity> {
  const scoped = "identity" in access
  const configured = scoped ? access.identity : await resolveGithubAppOption(githubAppOptions(app)?.identity, context)
  if (configured?.appId) return configured
  const cacheKey = cache
    ? createHash("sha256").update(`${provider.forge}\0${provider.baseUrl}\0${access.token}\0${configured?.login ?? ""}`).digest("hex")
    : undefined
  if (cache && cacheKey) {
    const cached = cache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) return cached.identity
    if (cached) cache.delete(cacheKey)
  }
  const remember = (identity: GitHubActivityIdentity) => {
    if (cache && cacheKey) {
      if (cache.size >= githubActivityIdentityCacheLimit) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(cacheKey, { expiresAt: Date.now() + githubActivityIdentityCacheTtlMs, identity })
    }
    return identity
  }
  try {
    return remember(await forgeIdentity(provider, { kind: "token" }))
  }
  catch (error) {
    if (forgeErrorStatus(error) === undefined && !agentDiagnostics.AGENT_R0356.is(error)) throw error
  }
  const processEnv = globalThis.process?.env
  if (
    processEnv?.GITHUB_ACTIONS === "true"
    && processEnv.GITHUB_TOKEN === access.token
  ) {
    return remember({ login: "github-actions[bot]" })
  }
  if (configured) return remember(configured)
  if (app && !scoped) return remember(await githubAppIdentity(app, context, signal))
  throw agentDiagnostics.AGENT_R0356({ message: "[vitehub] GitHub Agent activity could not resolve the authenticated identity." })
}

function githubActivityLinksState(links: readonly { label: string, url: string }[]): { label: string, url: string }[] {
  return links
    .filter(link => Buffer.byteLength(link.url) <= githubActivityLinkUrlLimit)
    .slice(0, githubActivityLinkLimit)
    .map(link => ({ label: link.label.slice(0, 80), url: link.url }))
}

function isOwnedGithubActivityComment(comment: unknown, identity: GitHubActivityIdentity): boolean {
  if (!isRuntimeRecord(comment) || typeof comment.body !== "string" || !comment.body.startsWith(githubActivityMarker)) return false
  const user = isRuntimeRecord(comment.user) ? maybeString(comment.user.login) : undefined
  const appId = isRuntimeRecord(comment.performed_via_github_app) ? maybeNumber(comment.performed_via_github_app.id) : undefined
  return Boolean(identity.appId ? appId === identity.appId : identity.login && user === identity.login)
}

function githubActivityIdentityKey(identity: GitHubActivityIdentity): string {
  return identity.appId ? `app:${identity.appId}` : `user:${identity.login}`
}

function githubActivityRunId(agentName: string, runId: string): string {
  return createHash("sha256").update(`${agentName}\0${runId}`).digest("base64url")
}

function githubActivityTarget(value: unknown): GitHubActivityTarget {
  if (!isRuntimeRecord(value)) throw agentDiagnostics.AGENT_R0357({ message: "[vitehub] GitHub Agent activity requires a target with repository and issue." })
  const repository = maybeString(value.repository)
  const issue = maybeNumber(value.issue)
  const installationId = maybeNumber(value.installationId)
  if (!repository || !/^[^/\s]+\/[^/\s]+$/.test(repository) || !Number.isSafeInteger(issue) || issue! < 1) {
    throw agentDiagnostics.AGENT_R0358({ message: "[vitehub] GitHub Agent activity requires a target with repository and issue." })
  }
  return { repository, issue: issue!, ...(installationId ? { installationId } : {}) }
}

function decodeGithubActivityState(body: unknown): GitHubActivityCommentState {
  if (typeof body !== "string") return { history: [], previousRunIds: [] }
  const encoded = body.match(/<!-- vitehub-agent-activity:([A-Za-z0-9_-]+) -->/)?.[1]
  if (!encoded) return { history: [], previousRunIds: [] }
  try {
    const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
    if (!isRuntimeRecord(value)) return { history: [], previousRunIds: [] }
    const entries = (items: unknown): GitHubActivityHistoryEntry[] => Array.isArray(items)
      ? items.flatMap((item) => {
          if (!isRuntimeRecord(item) || !maybeString(item.runId) || !Array.isArray(item.links)) return []
          const links = githubActivityLinksState(item.links.flatMap(link => isRuntimeRecord(link) && maybeString(link.label) && maybeString(link.url)
            ? [{ label: maybeString(link.label)!, url: maybeString(link.url)! }]
            : []))
          const status = maybeString(item.status)
          // SAFETY: The membership check limits status to AgentActivityStatus values.
          return [{ links, agentName: maybeString(item.agentName), runId: maybeString(item.runId)!, startedAt: githubActivityDate(item.startedAt), updatedAt: githubActivityDate(item.updatedAt), summary: maybeString(item.summary)?.slice(0, 2_000), ...(status && ["cancelled", "completed", "failed", "queued", "running", "waiting"].includes(status) ? { status: status as AgentActivityStatus } : {}) }]
        })
      : []
    const current = entries(value.current ? [value.current] : [])[0]
    const history = entries(value.history).slice(0, githubActivityHistoryLimit)
    const previousRunIds = Array.isArray(value.previousRunIds)
      ? value.previousRunIds.flatMap(runId => maybeString(runId) || []).filter(runId => runId !== current?.runId)
      : history.map(entry => entry.runId)
    return { current, history, previousRunIds: [...new Set(previousRunIds)].slice(0, githubActivityPreviousRunLimit) }
  }
  catch {
    return { history: [], previousRunIds: [] }
  }
}

function latestGithubActivityState(comments: readonly unknown[]): GitHubActivityCommentState {
  const states = comments.map(comment => ({
    state: decodeGithubActivityState(isRuntimeRecord(comment) ? comment.body : undefined),
    updatedAt: githubActivityDate(isRuntimeRecord(comment) ? comment.updated_at : undefined) ?? "",
  }))
  const superseded = new Set(states.flatMap(({ state }) => state.previousRunIds))
  let latest: typeof states[number] | undefined
  for (const candidate of states) {
    const current = candidate.state.current
    if (!current || superseded.has(current.runId)) continue
    const previous = latest?.state.current
    const sameRun = previous?.runId === current.runId
    const time = (sameRun ? current.updatedAt : current.startedAt ?? current.updatedAt) ?? candidate.updatedAt
    const previousTime = (sameRun ? previous?.updatedAt : previous?.startedAt ?? previous?.updatedAt) ?? latest?.updatedAt ?? ""
    if (!latest || time > previousTime || time === previousTime && candidate.updatedAt > latest.updatedAt) latest = candidate
  }
  return latest?.state ?? { history: [], previousRunIds: [] }
}

function encodeGithubActivityState(state: GitHubActivityCommentState): string {
  const bounded: GitHubActivityCommentState = {
    current: state.current && { ...state.current, links: [...state.current.links] },
    history: state.history.map(entry => ({ ...entry, links: [...entry.links] })),
    previousRunIds: [...state.previousRunIds],
  }
  const encode = () => `${githubActivityMarker}${Buffer.from(JSON.stringify(bounded)).toString("base64url")} -->`
  let marker = encode()
  while (Buffer.byteLength(marker) > githubActivityStateLimit && bounded.history.length) {
    bounded.history = bounded.history.slice(0, -1)
    marker = encode()
  }
  while (Buffer.byteLength(marker) > githubActivityStateLimit && bounded.previousRunIds.length) {
    bounded.previousRunIds = bounded.previousRunIds.slice(0, -1)
    marker = encode()
  }
  while (Buffer.byteLength(marker) > githubActivityStateLimit && bounded.current?.links.length) {
    bounded.current = { ...bounded.current, links: bounded.current.links.slice(0, -1) }
    marker = encode()
  }
  return marker
}

function githubActivityDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return
  return new Date(value).toISOString()
}

function githubActivityTime(value: string): string {
  return `<relative-time datetime="${value}">${value}</relative-time>`
}

function githubActivityDuration(entry: GitHubActivityHistoryEntry, active: boolean): string {
  if (active && entry.status === "running") return "In progress"
  if (active && entry.status === "waiting") return "Paused"
  if (!entry.startedAt || !entry.updatedAt) return "—"
  const seconds = Math.max(0, Math.round((Date.parse(entry.updatedAt) - Date.parse(entry.startedAt)) / 1_000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

function githubActivityText(value: string, limit: number): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/([\\`*_()[\]<>#@!|{}])/g, "\\$1")
    .slice(0, limit)
}

function githubActivityTask(task: AgentActivityTask): string {
  const title = githubActivityText(task.title, 300)
  if (task.status === "completed") return `- [x] ${title}`
  if (task.status === "in-progress") return `- [ ] ⏳ ${title}`
  return `- [ ] ${title}`
}

function githubActivityLinks(links: readonly { label: string, url: string }[]): string {
  return links.map(link => `[${githubActivityText(link.label, 160)}](<${link.url.replace(/[<>\r\n|]/g, value => encodeURIComponent(value))}>)`).join(" · ")
}

function githubActivitySessionMarkdown(entry: GitHubActivityHistoryEntry): string {
  const link = entry.links[0]
  return link ? githubActivityLinks([{ ...link, label: "View session" }]) : "Session"
}

function githubActivityAnswer(entry: GitHubActivityHistoryEntry): string | undefined {
  if (!entry.summary?.trim()) return
  return githubActivityText(entry.summary, 2_000)
}

function githubActivityStatus(activity: AgentActivityUpdate): string | undefined {
  const summary = activity.summary?.trim()
  const detail = summary ? githubActivityText(summary, 2_000) : undefined
  if (activity.status === "queued") return `Queued\n\n${detail || "Waiting for a worker slot."}`
  if (activity.status === "running") return `In progress\n\n${detail || "The agent is working. Open the current session for live details."}`
  if (activity.status === "waiting") return `Next step\n\n${detail || "Waiting for new pull request evidence."}`
  return undefined
}

function githubActivitySessions(state: GitHubActivityCommentState): GitHubActivityCommentState {
  const sessions: GitHubActivityHistoryEntry[] = []
  for (const entry of [state.current, ...state.history]) {
    if (!entry) continue
    const sessionUrl = entry.links.find(link => /^(?:current |view )?session$/i.test(link.label))?.url
    if (sessionUrl && sessions.some(previous => previous.links.some(link => /^(?:current |view )?session$/i.test(link.label) && link.url === sessionUrl)
      && entry.agentName !== undefined && previous.agentName === entry.agentName)) continue
    sessions.push(entry)
  }
  return { ...state, current: sessions[0], history: sessions.slice(1) }
}

function renderGithubNotice(activity: AgentActivityUpdate, notice: NonNullable<AgentActivityUpdate["notice"]>): string {
  const revision = notice.revision ? ` · \`${githubActivityText(notice.revision, 64)}\`` : ""
  const sections = [`**${githubActivityText(notice.title, 160)}**${revision}`]
  if (activity.summary) sections.push(githubActivityText(activity.summary, 1_000))
  const details = notice.details
  if (details) {
    const links = details.link && /^https?:\/\//i.test(details.link.url) ? githubActivityLinksState([details.link]) : []
    const link = links.length ? `\n\n${githubActivityLinks(links)}` : ""
    sections.push(`<details>\n<summary>${githubActivityText(details.title, 160)}</summary>\n\n${githubActivityText(details.body, 2_000)}${link}\n\n</details>`)
  }
  return sections.join("\n\n")
}

function renderGithubActivity(
  activity: AgentActivityUpdate,
  state: GitHubActivityCommentState,
): string {
  state = githubActivitySessions(state)
  const sections = [encodeGithubActivityState(state)]
  const current = state.current
  const sessions = [current, ...state.history].filter((entry, index): entry is GitHubActivityHistoryEntry =>
    !!entry && (entry.links.length > 0 || (index === 0 && entry.status !== "queued")))
  const labels: Record<AgentActivityStatus, string> = {
    queued: "Starting", running: "Running", waiting: "Waiting",
    completed: "Completed", failed: "Failed", cancelled: "Cancelled",
  }
  const status = githubActivityStatus(activity)
  if (activity.status === "queued" && !current?.links.length) {
    if (!sessions.length) {
      if (status) sections.push(status)
      return sections.join("\n\n")
    }
  }
  sections.push([
    "| Session | Status | Started | Duration |",
    "| --- | --- | --- | --- |",
    ...sessions.map(entry => {
      const links = githubActivityLinks(entry.links.map((link, index) => ({ ...link, label: index === 0 ? "View session" : link.label })))
      return `| ${links || "Pending"} | ${entry !== current && entry.status === "running" ? "Last seen running" : entry.status ? labels[entry.status] : "Unknown"} | ${entry.startedAt ? githubActivityTime(entry.startedAt) : "Not started"} | ${githubActivityDuration(entry, entry === current)} |`
    }),
  ].join("\n"))
  if (status) sections.push(status)
  const latestAnswer = current && ["completed", "failed", "cancelled"].includes(current.status ?? "") ? githubActivityAnswer(current) : undefined
  if (latestAnswer) sections.push(`Latest result\n\n${latestAnswer}`)
  if (activity.tasks.length) sections.push(activity.tasks.slice(0, githubActivityTaskLimit).map(githubActivityTask).join("\n"))
  if (activity.error) sections.push(`Agent stopped: ${githubActivityText(activity.error, 1_000)}`)
  const answers = [current, ...state.history]
    .filter((entry): entry is GitHubActivityHistoryEntry => !!entry)
    .flatMap(entry => {
      const answer = githubActivityAnswer(entry)
      return answer ? [`${githubActivitySessionMarkdown(entry)}\n\n${answer}`] : []
    })
  if (answers.length) {
    sections.push(`<details>\n<summary>Final answers</summary>\n\n${answers.join("\n\n")}\n\n</details>`)
  }
  const body = sections.join("\n\n")
  if (Buffer.byteLength(body) <= githubActivityBodyLimit) return body
  if (state.history.length) return renderGithubActivity(activity, { ...state, history: state.history.slice(0, -1) })
  const stateMarker = sections[0]!
  let bounded = stateMarker
  for (const section of sections.slice(1)) {
    const separator = bounded ? "\n\n" : ""
    const remaining = githubActivityBodyLimit - Buffer.byteLength(bounded) - Buffer.byteLength(separator)
    if (remaining <= 0) break
    const sectionBytes = Buffer.from(section)
    bounded += separator + (sectionBytes.byteLength <= remaining
      ? section
      : sectionBytes.subarray(0, remaining).toString("utf8").replace(/\uFFFD$/u, ""))
  }
  return bounded
}

export function githubAgentActivity<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  mode: "initialize" | "lifecycle" = "lifecycle",
  services?: ForgeChannelServices<TRuntimeConfig>,
): NonNullable<AgentChannelDefinition<TRuntimeConfig>["activity"]> {
  const options = githubAppOptions(app) || {}
  const commentIds = new Map<string, number>()
  const identities = new Map<string, CachedGitHubActivityIdentity>()
  return {
    async update(context) {
      const trackActiveRuns = mode === "lifecycle" && context.run !== undefined
      const target = services ? forgeActivityTarget(context.target) : githubActivityTarget(context.target)
      let deadline = githubActivityDeadline(context.abortSignal)
      deadline.throwIfAborted()
      const request = options.fetch || fetch
      const pendingWrites = new Set<Promise<Response>>()
      const fetcher: typeof fetch = (input, init) => {
        deadline.throwIfAborted()
        const signal = init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline
        const pending = request(input, { ...init, signal })
        if (!["GET", "HEAD"].includes((init?.method ?? "GET").toUpperCase())) {
          pendingWrites.add(pending)
          void pending.then(() => pendingWrites.delete(pending), () => pendingWrites.delete(pending))
        }
        return githubActivityAwait(pending, signal)
      }
      const githubApiBaseUrl = options.apiBaseUrl || "https://api.github.com"
      const updateKey = `${services?.kind || "github"}\0${services ? "" : githubApiBaseUrl}\0${target.repository.toLowerCase()}\0${target.issue}`
      const previousUpdate = githubActivityUpdates.get(updateKey) || Promise.resolve()
      const update = previousUpdate.catch(() => {}).then(async () => {
        deadline = githubActivityDeadline(context.abortSignal)
        deadline.throwIfAborted()
        const hostProvider = services ? await githubActivityAwait(services.provider(context, fetcher), deadline) : undefined
        const apiBaseUrl = hostProvider?.baseUrl || githubApiBaseUrl
        const commentsTarget = `${apiBaseUrl}/repos/${target.repository}/issues/${target.issue}`
        const access = services ? { token: services.kind } : await githubActivityAwait(githubPullRequestAccess(app, context, target.installationId, target.repository, deadline), deadline)
        if (!access) throw agentDiagnostics.AGENT_R0359({ message: "[vitehub] GitHub Agent activity requires GitHub authentication." })
        deadline = githubActivityDeadline(context.abortSignal)
        deadline.throwIfAborted()
        const publication = async () => {
          const provider = hostProvider || await (await loadForge()).forgeProvider({ forge: "github", baseUrl: apiBaseUrl, token: access.token, fetch: forgeChannelFetch(fetcher), userAgent: options.userAgent })
          const identity = services ? await githubActivityAwait(forgeIdentity(provider, { kind: "token" }), deadline) : await githubActivityIdentity(provider, access, app, context, deadline, identities)
          const activityKey = `${githubActivityIdentityKey(identity)}\0${commentsTarget}`
          const runId = githubActivityRunId(context.activity.agentName || "", context.activity.runId)
          const activeRuns = githubActivityActiveRuns.get(activityKey) || new Set<string>()
          const knownActiveRun = trackActiveRuns && activeRuns.has(runId)
          const terminal = ["cancelled", "completed", "failed"].includes(context.activity.status)
          const knownCommentId = commentIds.get(activityKey)
          const activityComments = forgeActivityComments(provider, { forge: services?.kind || "github", instance: provider.instance, repository: target.repository, number: target.issue },
            knownCommentId ? githubActivityCommentLookupLimit : githubActivityRestartLookupLimit)
          const comments = (await activityComments.list()).map(comment => services ? forgeActivityComment(comment) : comment.raw)
          const owned = comments.filter(comment => maybeNumber(isRuntimeRecord(comment) ? comment.id : undefined)
            && isOwnedGithubActivityComment(comment, identity))
          let existing = owned.find(comment => maybeNumber(isRuntimeRecord(comment) ? comment.id : undefined) === knownCommentId)
          if (knownCommentId && !existing) {
            const known = await activityComments.get(knownCommentId)
            const raw = known && (services ? forgeActivityComment(known) : known.raw)
            if (known && isOwnedGithubActivityComment(raw, identity)) existing = raw
          }
          existing ||= owned.at(-1)
          if (knownCommentId && !existing) commentIds.delete(activityKey)
          if (mode === "initialize" && existing) return
          const previous = latestGithubActivityState([existing, ...owned.filter(comment => comment !== existing)])
          const sameRun = previous.current?.runId === runId ? previous.current : undefined
          const current: GitHubActivityHistoryEntry = {
            links: githubActivityLinksState(context.activity.links),
            agentName: context.activity.agentName,
            runId,
            status: context.activity.status,
            startedAt: githubActivityDate(context.activity.startedAt) ?? sameRun?.startedAt
              ?? (context.activity.status === "running" ? new Date().toISOString() : undefined),
            updatedAt: githubActivityDate(context.activity.updatedAt) ?? new Date().toISOString(),
            summary: terminal || context.activity.status === "waiting" ? context.activity.summary?.replace(/<!--[^]*?-->/g, "").trim().slice(0, 2_000) : undefined,
          }
          const staleRun = previous.current?.runId !== current.runId
            && (knownActiveRun
              || previous.previousRunIds.includes(current.runId)
              || owned.filter(comment => comment !== existing).some(comment => {
                const state = decodeGithubActivityState(isRuntimeRecord(comment) ? comment.body : undefined)
                return state.current?.runId === current.runId || state.previousRunIds.includes(current.runId)
              }))
          if (staleRun) {
            if (terminal) activeRuns.delete(runId)
            if (!activeRuns.size) githubActivityActiveRuns.delete(activityKey)
            return
          }
          if (previous.current?.runId === current.runId
            && previous.current.status && ["cancelled", "completed", "failed"].includes(previous.current.status)
            && !terminal) {
            activeRuns.delete(runId)
            if (!activeRuns.size) githubActivityActiveRuns.delete(activityKey)
            return
          }
          const state: GitHubActivityCommentState = previous.current?.runId === current.runId
            ? { current, history: previous.history, previousRunIds: previous.previousRunIds }
            : {
                current,
                history: [previous.current, ...previous.history]
                  .filter((entry): entry is GitHubActivityHistoryEntry => entry !== undefined && entry.runId !== current.runId && (entry.links.length > 0 || entry.status !== "queued"))
                  .slice(0, githubActivityHistoryLimit),
                previousRunIds: [previous.current?.runId, ...previous.previousRunIds]
                  .filter((runId): runId is string => runId !== undefined && runId !== current.runId)
                  .slice(0, githubActivityPreviousRunLimit),
              }
          const commentId = isRuntimeRecord(existing) ? maybeNumber(existing.id) : undefined
          const notice = context.activity.notice
          if (notice?.updateOnly && !commentId) return
          let body: string
          if (notice) {
            const visible = renderGithubNotice(context.activity, notice)
            if (isRuntimeRecord(existing) && typeof existing.body === "string" && existing.body.replace(/^<!-- vitehub-agent-activity:[\w-]+ -->\s*/, "") === visible) return
            body = `${encodeGithubActivityState({ ...state, history: [] })}\n\n${visible}`
          } else body = renderGithubActivity(context.activity, state)
          const written = (commentId ? await activityComments.edit(commentId, body) : await activityComments.create(body)).raw
          const writtenCommentId = commentId || maybeNumber(isRuntimeRecord(written) ? written.id : undefined)
          if (writtenCommentId) commentIds.set(activityKey, writtenCommentId)
          if (!terminal && trackActiveRuns && (current.links.length > 0 || current.status !== "queued")) {
            activeRuns.add(runId)
            githubActivityActiveRuns.set(activityKey, activeRuns)
          }
          if (terminal) activeRuns.delete(runId)
          if (!activeRuns.size) githubActivityActiveRuns.delete(activityKey)
        }
        try { await githubActivityAwait(publication(), deadline) }
        finally {
          await Promise.allSettled([...pendingWrites])
        }
      })
      githubActivityUpdates.set(updateKey, update)
      try {
        await update
      }
      finally {
        if (githubActivityUpdates.get(updateKey) === update) githubActivityUpdates.delete(updateKey)
      }
    },
  }
}

export async function githubActivitySessionLink<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelTriggerContext<TRuntimeConfig>,
  runId: string,
  options: GitHubChannelActivityOptions<TRuntimeConfig> = {},
  services?: ForgeChannelServices<TRuntimeConfig>,
): Promise<{ label: string, url: string } | undefined> {
  const agentName = context.agentName || context.agentIdentity?.name
  if (!options.publicUrl && !agentName) return
  if (!agentName && services) throw agentDiagnostics.AGENT_FORGE_AGENT_IDENTITY_MISSING()
  if (!agentName) throw agentDiagnostics.AGENT_GITHUB_ACTIVITY_AGENT_MISSING()
  const { agentInvocationId } = await import("../invocations.ts")
  const id = await agentInvocationId(runId, agentName)
  const publicUrl = options.publicUrl ? await resolveRuntimeValue(options.publicUrl, context) : resolvePublicUrl({ agentName: context.agentIdentity?.name || agentName })
  if (!publicUrl) return
  return { label: "Current session", url: consoleInvocationUrl(publicUrl, agentName, id) }
}

function forgeActivityTarget(value: unknown): GitHubActivityTarget {
  if (!isRuntimeRecord(value) || typeof value.repository !== "string" || !/^[^\s/]+(?:\/[^\s/]+)+$/.test(value.repository)
    || typeof value.issue !== "number" || !Number.isSafeInteger(value.issue) || value.issue < 1) {
    throw agentDiagnostics.AGENT_FORGE_ACTIVITY_TARGET_INVALID()
  }
  return { repository: value.repository, issue: value.issue }
}

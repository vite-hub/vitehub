/*
 * Public option, payload, and context types of the GitHub, GitLab, and Forgejo Channels.
 * Owns: `GitHubAgentChannelOptions`, `GitHubAppOptions`, the pull request command, run context, trigger and filter types,
 * `ForgeAgentChannelOptions`, the `declare global` entries for the `github` and `pullRequest` Invocation context values, the
 * `pullRequest` reader, and `githubPullRequestTrigger()`.
 * Invariants: `githubPullRequestTrigger()` marks its options with `githubPullRequestTriggerKey`, and only
 * `githubPullRequestTriggerOptionsOf()` reads them back.
 * Does not: call a forge or read Server Env.
 */
import type { ForgeProvider } from "forges"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import type { ForgeKind } from "../internal/forge-kind.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type { AgentChannelChatRouteBody } from "../server.ts"
import type {
  AgentCallbackContext,
  AgentChannelDeliveryEffectContext,
  AgentChannelDeliveryFinishEffect,
  AgentChannelMessageMethods,
  AgentChannelTriggerContext,
  AgentChannelTriggerDefinition,
  AgentRunInput,
  AgentRunMetadata,
  AgentRuntimeConfig,
  MaybePromise,
  MaybeResolvable,
} from "../types.ts"
import type { AgentChannelOptions } from "./channel-adapter.ts"

export type GitHubAppValue<T, TRuntimeConfig extends AgentRuntimeConfig> =
  MaybeResolvable<T, AgentCallbackContext<TRuntimeConfig> | AgentChannelDeliveryEffectContext<TRuntimeConfig>>
export type GitHubAppContext<TRuntimeConfig extends AgentRuntimeConfig> =
  AgentCallbackContext<TRuntimeConfig> | AgentChannelDeliveryEffectContext<TRuntimeConfig>

/** The GitHub user or App bot that a github() Channel App commits and comments as. */
export interface GitHubAppIdentity { login: string, appId?: number, email?: string }

export type GitHubAppAccess = { token: string, identity?: GitHubAppIdentity }

export interface GitHubAppOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  /**
   * Custom forge token source. Use it instead of minting an App installation token, for example with a host-managed
   * credential. It receives the target `repository`, and `minLifetime`, the milliseconds the token must stay valid.
   * Return `{ token, identity }` to use the identity selected with that token instead of the App defaults.
   */
  token?: string | ((context: GitHubAppContext<TRuntimeConfig>, scope: { repository?: string, signal?: AbortSignal, minLifetime?: number }) => string | GitHubAppAccess | undefined | Promise<string | GitHubAppAccess | undefined>)
  /**
   * Trusted identity of the host's authenticated GitHub user or App, or a function that resolves it. Provider Drivers
   * and the `git()` Capability commit as `login` with `email`.
   */
  identity?: GitHubAppValue<GitHubAppIdentity | undefined, TRuntimeConfig>
  apiBaseUrl?: string
  appId?: GitHubAppValue<number | string | undefined, TRuntimeConfig>
  artifacts?: false | {
    branch?: string
    pathPrefix?: string
  }
  fetch?: typeof fetch
  installationId?: GitHubAppValue<number | string | undefined, TRuntimeConfig>
  privateKey?: GitHubAppValue<string | { unseal: () => string } | undefined, TRuntimeConfig>
  privateKeyPath?: GitHubAppValue<string | undefined, TRuntimeConfig>
  statusContext?: string
  userAgent?: string
  webhookSecret?: GitHubAppValue<false | string | { unseal: () => string } | undefined, TRuntimeConfig>
}

export type GitHubIssueCommentPayload = {
  action?: unknown
  comment?: {
    author_association?: unknown
    body?: unknown
    created_at?: unknown
    html_url?: unknown
    id?: unknown
    node_id?: unknown
    updated_at?: unknown
    user?: { id?: unknown, login?: unknown, type?: unknown }
  }
  review?: {
    body?: unknown
    html_url?: unknown
    id?: unknown
    node_id?: unknown
    state?: unknown
    user?: { id?: unknown, login?: unknown, type?: unknown }
  }
  installation?: { id?: unknown }
  issue?: {
    author_association?: unknown
    body?: unknown
    html_url?: unknown
    labels?: unknown
    number?: unknown
    pull_request?: { html_url?: unknown, url?: unknown }
    title?: unknown
    user?: { login?: unknown }
  }
  repository?: {
    fork?: unknown
    full_name?: unknown
    name?: unknown
    owner?: { login?: unknown }
  }
  number?: unknown
  pull_request?: {
    author_association?: unknown
    body?: unknown
    html_url?: unknown
    id?: unknown
    labels?: unknown
    number?: unknown
    title?: unknown
    draft?: unknown
    base?: { ref?: unknown }
    head?: { ref?: unknown, repo?: { full_name?: unknown }, sha?: unknown }
    url?: unknown
    user?: { id?: unknown, login?: unknown, type?: unknown }
  }
  sender?: { id?: unknown, login?: unknown, type?: unknown }
}

export interface GitHubPullRequestCommand {
  action: "created" | "opened" | "ready_for_review" | "reopened" | "synchronize" | (string & {})
  actor: {
    association?: string
    id?: number
    login: string
    type?: string
  }
  args: string
  body: string
  command: `/${string}` | (string & {})
  commentId: number
  commentNodeId?: string
  deliveryId?: string
  event: "issue_comment" | "pull_request_review_comment" | "pull_request_review" | "pull_request"
  installationId?: number
  issueNumber: number
  owner: string
  pullRequestUrl: string
  repo: string
  repository: string
  /** The name of the `githubPullRequestTrigger()` that matched the delivery. */
  trigger?: string
}

export interface GitHubPullRequestFileMetadata {
  additions?: number
  blobUrl?: string
  changes?: number
  contentsUrl?: string
  deletions?: number
  filename: string
  previousFilename?: string
  rawUrl?: string
  status?: string
}

export interface GitHubPullRequestCommentMetadata {
  authorAssociation?: string
  body?: string
  createdAt?: string
  htmlUrl?: string
  id: number
  nodeId?: string
  updatedAt?: string
  user?: {
    id?: number
    login?: string
    type?: string
  }
}

export interface GitHubPullRequestRefMetadata {
  ref?: string
  repo?: string
  sha?: string
}

export interface GitHubPullRequestMetadata {
  omittedComments?: number
  omittedFiles?: number
  unavailable?: string
}

export interface GitHubPullRequestRunContext {
  forge?: { kind: ForgeKind, instance: string }
  pullRequest: {
    apiUrl: string
    base?: GitHubPullRequestRefMetadata
    body?: string
    comments?: GitHubPullRequestCommentMetadata[]
    files?: GitHubPullRequestFileMetadata[]
    head?: GitHubPullRequestRefMetadata
    htmlUrl?: string
    labels?: string[]
    metadata?: GitHubPullRequestMetadata
    number: number
    source: {
      checkout?: boolean
      mount: string
      ref: string
      repo: string
    }
    title?: string
  }
  repository: {
    fullName: string
    name: string
    owner: string
  }
  run: AgentRunMetadata & {
    messageId: string
    origin: string
    threadId: string
  }
  trigger: {
    action: GitHubPullRequestCommand["action"]
    actor: GitHubPullRequestCommand["actor"]
    args: string
    command: string
    comment: {
      authorAssociation?: string
      body?: string
      createdAt?: string
      htmlUrl?: string
      id: number
      nodeId?: string
      updatedAt?: string
    }
    deliveryId?: string
    event: GitHubPullRequestCommand["event"] | "comment" | "review" | "review_comment"
    installationId?: number
    sender?: {
      id?: number
      login?: string
      type?: string
    }
  }
}

export interface GitHubPullRequestReadInvocation {
  context: {
    get: (key: string) => unknown
  }
}

export type GitHubPullRequestContext = GitHubPullRequestRunContext["pullRequest"] & {
  actor?: string
  baseRef?: string
  deliveryId?: string
  headRef?: string
  provider: ForgeKind
  instance: string
  repository: string
  run: GitHubPullRequestRunContext["run"]
  trigger: GitHubPullRequestRunContext["trigger"]
}

declare global {
  interface ViteHubWorkspaceSourceResolutionContextMap {
    github: GitHubPullRequestCommand
    pullRequest: GitHubPullRequestRunContext
  }
  interface ViteHubAgentInvocationContextValues {
    github: GitHubPullRequestCommand
    pullRequest: GitHubPullRequestRunContext
  }
}

export function githubPullRequestRunContextFromUnknown(input: unknown): GitHubPullRequestRunContext | undefined {
  if (!isRuntimeRecord(input)) return
  const value = isRuntimeRecord(input.pullRequest) && isRuntimeRecord(input.pullRequest.pullRequest) ? input.pullRequest : input
  if (!isRuntimeRecord(value.pullRequest) || !isRuntimeRecord(value.repository) || !isRuntimeRecord(value.run) || !isRuntimeRecord(value.trigger)) return
  // SAFETY: Required records are structurally validated above; optional fields are normalized before use.
  return value as unknown as GitHubPullRequestRunContext
}

export const forgeDisplayName = { gitlab: "GitLab", forgejo: "Forgejo" } as const

function githubInstance(htmlUrl: string | undefined): string {
  try {
    return htmlUrl ? new URL(htmlUrl).host : "github.com"
  }
  catch {
    return "github.com"
  }
}

export const pullRequest = {
  read(invocation: GitHubPullRequestReadInvocation): GitHubPullRequestContext {
    const context = githubPullRequestRunContextFromUnknown(invocation.context.get("pullRequest"))
    if (!context) throw agentDiagnostics.AGENT_R0343({ message: "[vitehub] pullRequest.read() requires pull request invocation context." })
    const value = context.pullRequest
    return {
      ...(context.trigger.actor.login ? { actor: context.trigger.actor.login } : {}),
      ...value,
      ...(value.base?.ref ? { baseRef: value.base.ref } : {}),
      ...(context.trigger.deliveryId ? { deliveryId: context.trigger.deliveryId } : {}),
      ...(value.source.ref || value.head?.ref ? { headRef: value.source.ref || value.head?.ref } : {}),
      provider: context.forge?.kind || "github",
      instance: context.forge?.instance || githubInstance(value.htmlUrl),
      repository: context.repository.fullName,
      run: context.run,
      trigger: context.trigger,
    }
  },
}

/**
 * How a pull request run treats hosted CI after it pushes.
 * `report` runs local checks, pushes, reports pending hosted checks, and finishes.
 * `wait` keeps the run open until hosted CI passes.
 */
export type PullRequestCiMode = "report" | "wait"

export interface GitHubPullRequestCommentEventOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  /** How the run treats hosted CI after it pushes. Defaults to `report`. */
  ci?: PullRequestCiMode
  ignored?: (reason: string) => Response
  filter?: GitHubPullRequestFilter
  when?: (context: GitHubPullRequestFilterContext) => MaybePromise<boolean>
  maxBodyLength?: number
  maxCommentBodyLength?: number
  maxComments?: number
  maxFiles?: number
  origin?: string
  reconcile?: boolean | {
    /** Maximum concurrent reconciled webhook deliveries for one pull request. Defaults to 1. */
    concurrencyLimit?: number
    /** Wait this long before running a reconciled delivery; a later delivery for the same pull request replaces a queued one. */
    debounceMs?: number
    /** Trigger on every human PR comment when no configured mention is present. */
    comments?: boolean | {
      events?: readonly ("issue_comment" | "pull_request_review_comment" | "pull_request_review" | (string & {}))[]
      filter?: GitHubPullRequestFilter
      noFindingsReviews?: readonly string[]
      prompt?: string
      reviewStates?: readonly string[]
      when?: (context: GitHubPullRequestFilterContext) => MaybePromise<boolean>
    }
    triggers?: readonly GitHubPullRequestTrigger[]
    events?: readonly ("opened" | "ready_for_review" | "reopened" | "synchronize" | (string & {}))[]
    /**
     * What happens to this pull request's reconcile runs when someone other than a bot pushes to its branch.
     * `"notify"` (default): a queued run starts on the new head with a notice in its prompt. A running run continues.
     * `"cancel"`: a queued run is dropped and a running run in this server process is cancelled.
     * Closing the pull request always drops queued runs and cancels running ones.
     */
    headMoves?: "notify" | "cancel"
    mentions?: readonly string[]
    prompt?: string
  }
  reply?: boolean | AgentChannelDeliveryFinishEffect
  threadId?: string
  /**
   * The pull request checkout. Without `mount`, it mounts at the repository name (`.agents-checkout` for `.agents`).
   * It replaces a Workspace Source of the same repository and scope at that mount. `true` mounts it at the Workspace root.
   */
  workspace?: boolean | {
    mount?: string
  }
}

export interface GitHubPullRequestTrigger {
  events: readonly ("issue_comment" | "pull_request_review_comment" | "pull_request_review" | (string & {}))[]
  filter?: GitHubPullRequestFilter
  /** Wait this long before running a matching delivery; a later delivery from this trigger for the same pull request replaces a queued one. */
  debounceMs?: number
  mentions?: readonly string[]
  /** Body prefixes of `commented` reviews that report no findings, such as `"> ✅ No new issues found."`. Those reviews do not match. */
  noFindingsReviews?: readonly string[]
  prompt?: string
  reviewStates?: readonly string[]
}

/** The pull request events that a GitHub pull request trigger receives. */
export type GitHubPullRequestTriggerEventName = "issue_comment" | "pull_request_review_comment" | "pull_request_review"

/** The GitHub delivery that a pull request trigger matched. */
export interface GitHubPullRequestTriggerEvent {
  /** `"server"` when server code started the trigger with `sendChannelTrigger()`. */
  event: GitHubPullRequestTriggerEventName | "server"
  /**
   * The GitHub delivery ID from `x-github-delivery`. The queue runs each delivery ID once.
   * For `"server"`, the trigger name and the `id` of the send, such as `"upkeep:wake-1"`.
   */
  deliveryId?: string
  /** For `"server"`, the identity paired with the token or resolved from `app.identity`, or an empty `login`. */
  actor: { login: string, id?: number, type?: string, association?: string }
  /** The comment or review body, or the `body` of a server send. */
  body?: string
  /** The comment or review page. */
  url?: string
  /** Set for `pull_request_review`. */
  reviewState?: "approved" | "changes_requested" | "commented"
  pullRequest: {
    repository: string
    number: number
    url?: string
    apiUrl: string
    title?: string
    author?: string
    /** The head commit. A comment delivery does not include it, so ViteHub reads it from GitHub. Unset when that read fails. */
    headSha?: string
    headRef?: string
    baseRef?: string
  }
  /** The GitHub webhook payload. */
  payload: GitHubIssueCommentPayload
}

/**
 * The answer of a GitHub pull request trigger: Agent input to start the Agent on the pull request, or a `Response` such
 * as `ignored()`. `prompt` is text, because it becomes the request line of the pull request prompt.
 */
export type GitHubPullRequestTriggerResult = Response | { input: GitHubPullRequestTriggerInput }

/** The Agent input that a GitHub pull request trigger returns. */
export type GitHubPullRequestTriggerInput = Omit<AgentRunInput, "prompt"> & { prompt?: string }

export interface GitHubPullRequestTriggerOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  events: readonly GitHubPullRequestTriggerEventName[]
  filter?: GitHubPullRequestFilter
  /** Wait this long before `invoke` runs; a later delivery from this trigger for the same pull request replaces a queued one. */
  debounceMs?: number
  mentions?: readonly string[]
  /** Body prefixes of `commented` reviews that report no findings, such as `"> ✅ No new issues found."`. Those reviews do not match. */
  noFindingsReviews?: readonly string[]
  reviewStates?: readonly ("approved" | "changes_requested" | "commented")[]
  /**
   * Runs once per matching delivery, in the pull request's webhook queue. Return `{ input }` to start the Agent on the
   * pull request, with `input.prompt` as the request, or `ignored(reason)` to finish without an Invocation.
   */
  invoke: (context: AgentChannelTriggerContext<TRuntimeConfig>, event: GitHubPullRequestTriggerEvent) => MaybePromise<GitHubPullRequestTriggerResult>
}

export const githubPullRequestTriggerKey: unique symbol = Symbol.for("vitehub.github.pullRequestTrigger")

export type GitHubPullRequestTriggerDefinition<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  AgentChannelTriggerDefinition<TRuntimeConfig, GitHubPullRequestTriggerEvent> & { [githubPullRequestTriggerKey]: GitHubPullRequestTriggerOptions<TRuntimeConfig> }

/**
 * A trigger of the `github()` Channel that runs on comments and reviews of pull requests. Put it in the Channel's
 * `triggers`. The webhook queue runs `invoke` once per matching delivery.
 *
 * Server code starts it on one pull request with
 * `sendChannelTrigger("github", name, { pullRequest: { repository: "owner/repo", number }, id?, body? })`.
 * The run waits for the pull request's queue slot, as a delivery does, and `invoke` gets `event: "server"`.
 */
export function githubPullRequestTrigger<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>(
  options: GitHubPullRequestTriggerOptions<TRuntimeConfig>,
): GitHubPullRequestTriggerDefinition<TRuntimeConfig> {
  return {
    invoke: options.invoke,
    webhooks: [],
    [githubPullRequestTriggerKey]: options,
  }
}

export function githubPullRequestTriggerOptionsOf<TRuntimeConfig extends AgentRuntimeConfig>(trigger: object): GitHubPullRequestTriggerOptions<TRuntimeConfig> | undefined {
  // SAFETY: Only githubPullRequestTrigger() sets this key, with the options of the Channel's runtime configuration.
  return githubPullRequestTriggerKey in trigger ? (trigger as GitHubPullRequestTriggerDefinition<TRuntimeConfig>)[githubPullRequestTriggerKey] : undefined
}

export interface GitHubPullRequestFilterContext {
  repository?: string
  author?: string
  actor?: string
  authorAssociation?: string
  labels?: readonly string[]
  draft?: boolean
  fork?: boolean
  base?: string
  head?: string
  title?: string
  action?: string
}

export interface GitHubPullRequestFilterRules {
  allow?: readonly string[]
  deny?: readonly string[]
}

export interface GitHubPullRequestFilter {
  repository?: GitHubPullRequestFilterRules
  author?: GitHubPullRequestFilterRules
  actor?: GitHubPullRequestFilterRules
  authorAssociation?: GitHubPullRequestFilterRules
  labels?: GitHubPullRequestFilterRules
  draft?: GitHubPullRequestFilterRules
  fork?: GitHubPullRequestFilterRules
  base?: GitHubPullRequestFilterRules
  head?: GitHubPullRequestFilterRules
  title?: GitHubPullRequestFilterRules
  action?: GitHubPullRequestFilterRules
}

export interface GitHubChannelActivityOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  publicUrl?: MaybeResolvable<string, AgentCallbackContext<TRuntimeConfig>>
}

export interface GitHubAgentChannelOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>
  extends AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem> {
  activity?: boolean | GitHubChannelActivityOptions<TRuntimeConfig>
  app?: true | GitHubAppOptions<TRuntimeConfig>
  pullRequest?: boolean | GitHubPullRequestCommentEventOptions<TRuntimeConfig>
}

export type PullRequestFilter = Omit<GitHubPullRequestFilter, "authorAssociation">

export interface PullRequestTrigger {
  events: readonly ("comment" | "review" | "review_comment")[]
  filter?: PullRequestFilter
  mentions?: readonly string[]
  prompt?: string
}

/** Pull request lifecycle events. Forgejo does not report `ready_for_review`. */
export type PullRequestLifecycleEvent = "opened" | "reopened" | "synchronize" | "ready_for_review"

export interface PullRequestOptions<TLifecycleEvent extends PullRequestLifecycleEvent = PullRequestLifecycleEvent> {
  /** How the run treats hosted CI after it pushes. Defaults to `report`. */
  ci?: PullRequestCiMode
  filter?: PullRequestFilter
  when?: (context: GitHubPullRequestFilterContext) => MaybePromise<boolean>
  maxBodyLength?: number
  maxCommentBodyLength?: number
  maxComments?: number
  maxFiles?: number
  origin?: string
  reply?: boolean | AgentChannelDeliveryFinishEffect
  threadId?: string
  reconcile?: boolean | {
    concurrencyLimit?: number
    mentions?: readonly string[]
    prompt?: string
    events?: readonly TLifecycleEvent[]
    comments?: boolean | {
      events?: PullRequestTrigger["events"]
      filter?: PullRequestFilter
      prompt?: string
      when?: PullRequestOptions["when"]
    }
    triggers?: readonly PullRequestTrigger[]
  }
}

export type PullRequestContext = Omit<GitHubPullRequestContext, "provider" | "instance"> & {
  provider: ForgeKind
  instance: string
}

export interface ForgeAgentChannelOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>
  extends AgentChannelOptions<TRuntimeConfig, AgentChannelChatRouteBody, unknown, TData, TMethods, THistoryItem> {
  activity?: boolean | { publicUrl?: MaybeResolvable<string, AgentCallbackContext<TRuntimeConfig>> }
  /** Default: Server Env, then gitlab.com or codeberg.org. */
  baseUrl?: MaybeResolvable<string | undefined, AgentCallbackContext<TRuntimeConfig>>
  /** Default: VITEHUB_GITLAB_TOKEN or VITEHUB_FORGEJO_TOKEN from Server Env. */
  token?: MaybeResolvable<string | { unseal: () => string } | undefined, AgentCallbackContext<TRuntimeConfig>>
  /** Required. Default: VITEHUB_GITLAB_WEBHOOK_SECRET or VITEHUB_FORGEJO_WEBHOOK_SECRET from Server Env. */
  webhookSecret?: MaybeResolvable<string | { unseal: () => string } | undefined, AgentCallbackContext<TRuntimeConfig>>
  /** Commit status name. Default: ViteHub Agent. */
  statusContext?: string
  /** Repositories whose webhooks the Channel sync command manages. */
  sync?: { repositories: readonly string[] }
  pullRequest?: boolean | PullRequestOptions
}

/** Forgejo sends no draft to ready event, so its lifecycle events are `opened`, `reopened` and `synchronize`. */
export type ForgejoAgentChannelOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown> =
  Omit<ForgeAgentChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>, "pullRequest"> & {
    pullRequest?: boolean | PullRequestOptions<Exclude<PullRequestLifecycleEvent, "ready_for_review">>
  }

export interface ForgeChannelServices<TRuntimeConfig extends AgentRuntimeConfig> {
  kind: "gitlab" | "forgejo"
  provider: (context: AgentCallbackContext<TRuntimeConfig>, fetcher?: typeof fetch) => Promise<ForgeProvider>
}

export interface GitHubPullRequestWorkspacePolicy {
  enabled: boolean
  /** Explicit checkout mount. When unset, the run context sets the default. */
  mount?: string
}

function normalizeGitHubPullRequestWorkspaceMount(mount: string): string {
  const normalized = mount.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
  const parts = normalized.split("/").filter(Boolean)
  if (mount.startsWith("/") || /^[A-Za-z]:[\\/]/.test(mount) || parts.some(part => part === "." || part === "..") || parts[0] === ".git" || parts[0] === ".vitehub") {
    throw agentDiagnostics.AGENT_R0344({ message: "[vitehub] GitHub pull request workspace mount must stay inside the Workspace." })
  }
  return parts.join("/")
}

export function githubPullRequestWorkspacePolicy(
  options: GitHubPullRequestCommentEventOptions,
): GitHubPullRequestWorkspacePolicy {
  if (options.workspace === false) return { enabled: false }
  const mount = options.workspace === true ? "" : options.workspace?.mount
  return {
    enabled: true,
    ...(mount !== undefined ? { mount: normalizeGitHubPullRequestWorkspaceMount(mount) } : {}),
  }
}

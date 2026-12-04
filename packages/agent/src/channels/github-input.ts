/*
 * Readers that turn GitHub webhook input and Channel options into typed values.
 * Owns: payload readers, slash and mention command parsing, the pull request command from trigger input, review fields,
 * comment and file metadata, the workspace mount policy, filter context, and the `githubPullRequestTriggerOptions()` and
 * reconcile option readers.
 * Invariants: every function is synchronous and pure. A reader returns `undefined` for input of the wrong shape instead
 * of throwing, except where an option is invalid, which fails with an Agent diagnostic.
 * Does not: call a forge, read Server Env, or start runs.
 */
import { agentDiagnostics } from "../agent-diagnostics.ts"
import type { ForgeTarget } from "../internal/forge-channel.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type { AgentChannelDeliveryEffectContext, AgentChannelTriggerContext, AgentRuntimeConfig } from "../types.ts"
import {
  githubPullRequestRunContextFromUnknown,
  type GitHubIssueCommentPayload,
  type GitHubPullRequestCommand,
  type GitHubPullRequestCommentEventOptions,
  type GitHubPullRequestCommentMetadata,
  type GitHubPullRequestFileMetadata,
  type GitHubPullRequestFilterContext,
  type GitHubPullRequestRefMetadata,
  type GitHubPullRequestRunContext,
  type GitHubPullRequestTrigger,
} from "./github-options.ts"
import { maybeNumber, maybeString } from "./values.ts"

export interface GitHubPullRequestWorkspacePolicy {
  enabled: boolean
  mount: string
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
  if (options.workspace === false) {
    return {
      enabled: false,
      mount: "",
    }
  }
  const mount = options.workspace === true
    ? ""
    : typeof options.workspace === "object"
      ? options.workspace.mount ?? ""
      : "portal"
  return {
    enabled: true,
    mount: normalizeGitHubPullRequestWorkspaceMount(mount),
  }
}

function githubUserMetadata(value: unknown): GitHubPullRequestCommentMetadata["user"] | undefined {
  if (!isRuntimeRecord(value)) return
  const login = maybeString(value.login) || maybeString(value.username)
  const id = maybeNumber(value.id)
  const type = maybeString(value.type)
  if (!login && !id && !type) return
  return {
    ...(id !== undefined ? { id } : {}),
    ...(login ? { login } : {}),
    ...(type ? { type } : {}),
  }
}

export function githubCommentMetadata(value: unknown): GitHubPullRequestCommentMetadata | undefined {
  if (!isRuntimeRecord(value)) return
  const id = maybeNumber(value.id)
  if (id === undefined) return
  const user = githubUserMetadata(value.user || value.author)
  return {
    ...(maybeString(value.author_association) ? { authorAssociation: maybeString(value.author_association) } : {}),
    ...(maybeString(value.body) ? { body: maybeString(value.body) } : {}),
    ...(maybeString(value.created_at) ? { createdAt: maybeString(value.created_at) } : {}),
    ...(maybeString(value.html_url) ? { htmlUrl: maybeString(value.html_url) } : {}),
    id,
    ...(maybeString(value.node_id) ? { nodeId: maybeString(value.node_id) } : {}),
    ...(maybeString(value.updated_at) ? { updatedAt: maybeString(value.updated_at) } : {}),
    ...(user ? { user } : {}),
  }
}

export function githubFileMetadata(value: unknown): GitHubPullRequestFileMetadata | undefined {
  if (!isRuntimeRecord(value)) return
  const filename = maybeString(value.filename)
  if (!filename) return
  const additions = maybeNumber(value.additions)
  const changes = maybeNumber(value.changes)
  const deletions = maybeNumber(value.deletions)
  return {
    ...(additions !== undefined ? { additions } : {}),
    ...(maybeString(value.blob_url) ? { blobUrl: maybeString(value.blob_url) } : {}),
    ...(changes !== undefined ? { changes } : {}),
    ...(maybeString(value.contents_url) ? { contentsUrl: maybeString(value.contents_url) } : {}),
    ...(deletions !== undefined ? { deletions } : {}),
    filename,
    ...(maybeString(value.previous_filename) ? { previousFilename: maybeString(value.previous_filename) } : {}),
    ...(maybeString(value.raw_url) ? { rawUrl: maybeString(value.raw_url) } : {}),
    ...(maybeString(value.status) ? { status: maybeString(value.status) } : {}),
  }
}

export function githubRefMetadata(value: unknown): GitHubPullRequestRefMetadata | undefined {
  if (!isRuntimeRecord(value)) return
  const ref = maybeString(value.ref)
  const repo = isRuntimeRecord(value.repo) ? maybeString(value.repo.full_name) : undefined
  const sha = maybeString(value.sha)
  if (!ref && !repo && !sha) return
  return {
    ...(ref ? { ref } : {}),
    ...(repo ? { repo } : {}),
    ...(sha ? { sha } : {}),
  }
}

export function inputPayload(input: unknown): GitHubIssueCommentPayload | undefined {
  if (!isRuntimeRecord(input)) return
  // SAFETY: The GitHub webhook boundary supplies the payload object consumed by this parser.
  return isRuntimeRecord(input.payload) ? input.payload as GitHubIssueCommentPayload : undefined
}

export function inputPayloadOrBody(input: unknown): GitHubIssueCommentPayload | undefined {
  const payload = inputPayload(input)
  if (payload) return payload
  if (!isRuntimeRecord(input) || typeof input.body !== "string") return
  const parsed: unknown = JSON.parse(input.body || "{}")
  return inputPayload({ payload: parsed })
}

export function inputGithubFacts(input: unknown): Record<string, unknown> | undefined {
  if (!isRuntimeRecord(input)) return
  return isRuntimeRecord(input.github) ? input.github : undefined
}

export function parseSlashCommand(body: string): { args: string, command: `/${string}` | (string & {}) } | undefined {
  const text = body.trim()
  const match = /^(\/[a-z][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i.exec(text)
  if (!match) return
  // SAFETY: The command regex requires the first capture to begin with a slash.
  return {
    args: match[2]?.trim() || "",
    // SAFETY: The command regex requires the first capture to begin with a slash.
    command: match[1] as `/${string}`,
  }
}

type InputCommandsMetadata = {
  commands: Record<string, { channels?: readonly string[] } | unknown>
  trigger: string
}

function inputCommandsMetadata(value: unknown): InputCommandsMetadata | undefined {
  if (!isRuntimeRecord(value) || Array.isArray(value.commands) || !isRuntimeRecord(value.commands) || typeof value.trigger !== "string") return
  return { commands: value.commands, trigger: value.trigger }
}

export function declaredInputCommand<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelTriggerContext<TRuntimeConfig>,
  command: string,
): boolean | undefined {
  let sawMatchingTrigger = false
  const channelId = context.trigger.channelId
  for (const capability of context.agentCapabilities || []) {
    const metadata = inputCommandsMetadata(capability.metadata)
    if (!metadata || !command.startsWith(metadata.trigger)) continue
    const name = command.slice(metadata.trigger.length)
    if (!name) continue
    sawMatchingTrigger = true
    const configured = metadata.commands[name]
    if (!configured) continue
    const channels = isRuntimeRecord(configured) && Array.isArray(configured.channels) ? configured.channels : undefined
    if (!channels?.length || channels.includes(channelId || "")) return true
  }
  return sawMatchingTrigger ? false : undefined
}

export function githubPullRequestCommandFromInput(input: unknown): GitHubPullRequestCommand | undefined {
  const payload = inputPayload(input)
  const facts = inputGithubFacts(input)
  const event = maybeString(facts?.event)
  if (!payload || (event && event !== "issue_comment") || payload.action !== "created") return
  if (!payload.issue?.pull_request) return
  const body = maybeString(payload.comment?.body)
  const parsed = body ? parseSlashCommand(body) : undefined
  if (!body || !parsed) return
  const repository = maybeString(payload.repository?.full_name)
  const [owner, repo] = repository?.split("/") || []
  const login = maybeString(payload.comment?.user?.login)
  const issueNumber = maybeNumber(payload.issue?.number)
  const commentId = maybeNumber(payload.comment?.id)
  const pullRequestUrl = maybeString(payload.issue.pull_request.url)
  if (!repository || !owner || !repo || !login || !issueNumber || !commentId || !pullRequestUrl) return
  const association = maybeString(payload.comment?.author_association) || maybeString(payload.issue.author_association)
  const installationId = maybeNumber(facts?.installationId) ?? maybeNumber(payload.installation?.id)
  return {
    action: "created",
    actor: {
      ...(association ? { association } : {}),
      ...(maybeNumber(payload.comment?.user?.id) ? { id: maybeNumber(payload.comment?.user?.id) } : {}),
      login,
      ...(maybeString(payload.comment?.user?.type) ? { type: maybeString(payload.comment?.user?.type) } : {}),
    },
    args: parsed.args,
    body,
    command: parsed.command,
    commentId,
    ...(maybeString(payload.comment?.node_id) ? { commentNodeId: maybeString(payload.comment?.node_id) } : {}),
    ...(maybeString(facts?.deliveryId) ? { deliveryId: maybeString(facts?.deliveryId) } : {}),
    event: "issue_comment",
    ...(installationId ? { installationId } : {}),
    issueNumber,
    owner,
    pullRequestUrl,
    repo,
    repository,
  }
}

export interface GitHubPullRequestReconcileInput {
  command: GitHubPullRequestCommand
  /** Debounce of the matched trigger; `key` names the trigger, so triggers keep separate keys. */
  debounce?: { delayMs: number, key: string }
  payload: GitHubIssueCommentPayload
}

function escapedRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function githubMentionCommand(body: string, mentions: readonly string[] | undefined): { args: string, command: string } | undefined {
  for (const configured of Array.isArray(mentions) ? mentions : []) {
    if (typeof configured !== "string") continue
    const mention = configured.trim()
    if (!mention) continue
    const expression = new RegExp(`(^|\\s)(${escapedRegExp(mention)})(?=\\s|[.,!?;:]|$)`, "i")
    const match = expression.exec(body)
    if (!match) continue
    const start = match.index + match[1].length
    return {
      args: `${body.slice(0, start)}${body.slice(start + match[2].length)}`.replace(/\s+([.,!?;:])/g, "$1").trim(),
      command: match[2],
    }
  }
}

export function githubPullRequestAutomaticCommentOptions(
  reconcile: GitHubPullRequestCommentEventOptions["reconcile"],
): Exclude<NonNullable<Extract<GitHubPullRequestCommentEventOptions["reconcile"], object>["comments"]>, false> | undefined {
  if (!reconcile || reconcile === true || !reconcile.comments) return
  return reconcile.comments === true ? {} : reconcile.comments
}

export function githubPullRequestReconcileConcurrencyLimit(
  reconcile: GitHubPullRequestCommentEventOptions["reconcile"],
): number {
  if (!reconcile || reconcile === true) return 1
  return reconcile.concurrencyLimit ?? 1
}

export function githubPullRequestHeadMoves(
  reconcile: GitHubPullRequestCommentEventOptions["reconcile"],
): "notify" | "cancel" {
  return reconcile && reconcile !== true && reconcile.headMoves === "cancel" ? "cancel" : "notify"
}

export function githubPullRequestReconcileDebounce(
  reconcile: GitHubPullRequestCommentEventOptions["reconcile"],
  key: string,
): { debounce: { delayMs: number, key: string } } | undefined {
  if (!reconcile || reconcile === true || reconcile.debounceMs === undefined) return undefined
  return { debounce: { delayMs: reconcile.debounceMs, key } }
}

export function githubPullRequestReviewWithoutFindings(payload: GitHubIssueCommentPayload, prefixes: readonly string[] | undefined): boolean {
  if (!prefixes?.length || githubPullRequestReviewState(payload) !== "commented") return false
  const body = maybeString(payload.review?.body)?.trimStart() || ""
  return prefixes.some(prefix => prefix && body.startsWith(prefix))
}

export function githubPullRequestReviewBody(payload: GitHubIssueCommentPayload): string | undefined {
  return maybeString(payload.comment?.body) || maybeString(payload.review?.body)
}

export function githubPullRequestReviewUrl(payload: GitHubIssueCommentPayload): string | undefined {
  return maybeString(payload.comment?.html_url) || maybeString(payload.review?.html_url)
}

export function githubPullRequestReviewActor(payload: GitHubIssueCommentPayload): GitHubIssueCommentPayload["sender"] {
  return payload.comment?.user || payload.review?.user || payload.sender
}

export function githubPullRequestReviewState(payload: GitHubIssueCommentPayload): string | undefined {
  return maybeString(payload.review?.state)?.toLowerCase()
}

export function githubPullRequestTriggerOptions(
  reconcile: GitHubPullRequestCommentEventOptions["reconcile"],
): readonly GitHubPullRequestTrigger[] {
  if (!reconcile || reconcile === true) return []
  if (Array.isArray(reconcile.triggers)) return reconcile.triggers
  const triggers: GitHubPullRequestTrigger[] = []
  const comments = githubPullRequestAutomaticCommentOptions(reconcile)
  if (comments) {
    triggers.push({
      ...(comments === true ? {} : comments),
      events: comments === true || !comments.events
        ? ["issue_comment", "pull_request_review_comment", "pull_request_review"]
        : comments.events,
    })
  }
  if (Array.isArray(reconcile.mentions) && reconcile.mentions.length) {
    triggers.push({
      events: ["issue_comment", "pull_request_review_comment", "pull_request_review"],
      mentions: reconcile.mentions,
    })
  }
  return triggers
}

export function githubCommandFromUnknown(value: unknown): GitHubPullRequestCommand | undefined {
  if (!isRuntimeRecord(value)) return
  const action = maybeString(value.action)
  const owner = maybeString(value.owner)
  const repo = maybeString(value.repo)
  const repository = maybeString(value.repository) || (owner && repo ? `${owner}/${repo}` : undefined)
  const issueNumber = maybeNumber(value.issueNumber)
  const commentId = maybeNumber(value.commentId)
  const pullRequestUrl = maybeString(value.pullRequestUrl)
  if (!owner || !repo || !repository || !issueNumber || !commentId || !pullRequestUrl) return
  return {
    action: action || "created",
    actor: isRuntimeRecord(value.actor) && maybeString(value.actor.login)
      ? {
          ...(maybeString(value.actor.association) ? { association: maybeString(value.actor.association) } : {}),
          ...(maybeNumber(value.actor.id) ? { id: maybeNumber(value.actor.id) } : {}),
          login: maybeString(value.actor.login)!,
          ...(maybeString(value.actor.type) ? { type: maybeString(value.actor.type) } : {}),
        }
      : { login: "" },
    args: maybeString(value.args) || "",
    body: maybeString(value.body) || maybeString(value.command) || "",
    command: maybeString(value.command) || "",
    commentId,
    ...(maybeString(value.commentNodeId) ? { commentNodeId: maybeString(value.commentNodeId) } : {}),
    ...(maybeString(value.deliveryId) ? { deliveryId: maybeString(value.deliveryId) } : {}),
    event: value.event === "pull_request" || value.event === "pull_request_review" || value.event === "pull_request_review_comment"
      ? value.event
      : "issue_comment",
    ...(maybeNumber(value.installationId) ? { installationId: maybeNumber(value.installationId) } : {}),
    issueNumber,
    owner,
    pullRequestUrl,
    repo,
    repository,
    ...(maybeString(value.trigger) ? { trigger: maybeString(value.trigger) } : {}),
  }
}

export function githubCommandFromEffect<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): GitHubPullRequestCommand | undefined {
  const effectPayload = isRuntimeRecord(context.effect.payload) ? context.effect.payload : undefined
  const effectMetadata = context.effect.metadata
  return githubCommandFromUnknown(effectPayload?.github)
    || githubCommandFromUnknown(effectMetadata?.github)
    || githubCommandFromUnknown(isRuntimeRecord(context.input.context) ? context.input.context.github : undefined)
}

export function githubForgeTarget(command: GitHubPullRequestCommand): ForgeTarget {
  const target: ForgeTarget = { forge: "github", instance: "github.com", repository: command.repository, number: command.issueNumber, installationId: command.installationId }
  // Lifecycle invocations have no triggering comment.
  if (command.event !== "pull_request") target.commentId = command.commentId
  return target
}

export function githubPullRequestRunContextFromInput(input: unknown): GitHubPullRequestRunContext | undefined {
  return githubPullRequestRunContextFromUnknown(input)
}

export function githubCommandFromRunContext(value: GitHubPullRequestRunContext): GitHubPullRequestCommand | undefined {
  const repository = maybeString(value.repository.fullName)
  const [fallbackOwner, fallbackRepo] = repository?.split("/") || []
  const owner = maybeString(value.repository.owner) || fallbackOwner
  const repo = maybeString(value.repository.name) || fallbackRepo
  const issueNumber = maybeNumber(value.pullRequest.number)
  const commentId = maybeNumber(value.trigger.comment.id)
  const pullRequestUrl = maybeString(value.pullRequest.apiUrl)
  const login = maybeString(value.trigger.actor.login)
  if (!repository || !owner || !repo || !issueNumber || !commentId || !pullRequestUrl || !login) return
  return {
    action: value.trigger.action,
    actor: value.trigger.actor,
    args: value.trigger.args,
    body: maybeString(value.trigger.comment.body) || value.trigger.command,
    command: value.trigger.command,
    commentId,
    ...(maybeString(value.trigger.comment.nodeId) ? { commentNodeId: maybeString(value.trigger.comment.nodeId) } : {}),
    ...(maybeString(value.trigger.deliveryId) ? { deliveryId: maybeString(value.trigger.deliveryId) } : {}),
    event: value.trigger.event === "comment" ? "issue_comment" : value.trigger.event === "review" ? "pull_request_review" : value.trigger.event === "review_comment" ? "pull_request_review_comment" : value.trigger.event,
    ...(maybeNumber(value.trigger.installationId) ? { installationId: maybeNumber(value.trigger.installationId) } : {}),
    issueNumber,
    owner,
    pullRequestUrl,
    repo,
    repository,
  }
}

export function githubPullRequestFilterContext(payload: GitHubIssueCommentPayload): GitHubPullRequestFilterContext {
  const pr = isRuntimeRecord(payload.pull_request) ? payload.pull_request : undefined
  const issue = isRuntimeRecord(payload.issue) ? payload.issue : undefined
  const repository = isRuntimeRecord(payload.repository) ? maybeString(payload.repository.full_name) : undefined
  const actor = maybeString(payload.sender?.login) ?? maybeString(payload.comment?.user?.login)
  const user = pr && isRuntimeRecord(pr.user) ? pr.user : issue && isRuntimeRecord(issue.user) ? issue.user : undefined
  const rawLabels = pr?.labels ?? issue?.labels
  const labels = Array.isArray(rawLabels) ? rawLabels.flatMap(label => isRuntimeRecord(label) ? [maybeString(label.name)].filter((v): v is string => Boolean(v)) : []) : undefined
  const base = pr && isRuntimeRecord(pr.base) ? maybeString(pr.base.ref) : undefined
  const head = pr && isRuntimeRecord(pr.head) ? maybeString(pr.head.ref) : undefined
  const draft = pr && isRuntimeRecord(pr) ? pr.draft : undefined
  const headRepo = pr && isRuntimeRecord(pr.head) && isRuntimeRecord(pr.head.repo) ? maybeString(pr.head.repo.full_name) : undefined
  const fork = headRepo && repository ? headRepo !== repository : undefined
  return { repository, actor, author: user && maybeString(user.login), authorAssociation: pr ? maybeString(pr.author_association) : issue && maybeString(issue.author_association), labels, draft: draft === true || draft === false ? draft : undefined, fork, base, head, title: pr ? maybeString(pr.title) : issue && maybeString(issue.title), action: maybeString(payload.action) }
}

export function forgeCommandForTrigger(value: unknown): unknown {
  if (!isRuntimeRecord(value)) return value
  return { ...value, event: value.event === "comment" ? "issue_comment" : value.event === "review" ? "pull_request_review" : value.event === "review_comment" ? "pull_request_review_comment" : value.event }
}

/*
 * Pull request metadata, run context, and prompts for the forge Channels.
 * Owns: `githubPullRequestMetadata()`, which reads the body, comments, files, and refs within the size limits,
 * `githubPullRequestRunContext()`, the task prompt and run metadata, the reconcile input of a comment or review, and the
 * pull request filter check.
 * Invariants: pull request text that goes into a prompt is cut to the limits in this module. A trigger whose filter
 * does not match is skipped.
 * Does not: register triggers or post comments.
 */
import { agentDiagnostics } from "../agent-diagnostics.ts"
import {
  forgeChannelFetch,
  forgeChannelRead,
  forgePullRequest,
  forgePullRequestMetadata,
} from "../internal/forge-channel.ts"
import { forgeChannelMetadata, forgeChannelPullRequest } from "../internal/forge-events.ts"
import { loadForge } from "../internal/forge-module.ts"
import { matchesGitHubPullRequestFilter } from "../internal/github-pull-request-filter.ts"
import { mergeConflictSkillName } from "../internal/merge-conflict-skill.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type { AgentCallbackContext, AgentRunInput, AgentRunMetadata, AgentRuntimeConfig } from "../types.ts"
import { githubAppOptions, githubPullRequestAccess, githubPullRequestMetadataToken } from "./github-app.ts"
import {
  githubCommentMetadata,
  githubFileMetadata,
  githubForgeTarget,
  githubMentionCommand,
  githubPullRequestFilterContext,
  githubPullRequestReviewActor,
  githubPullRequestReviewBody,
  githubPullRequestReviewState,
  githubPullRequestReviewUrl,
  githubPullRequestReviewWithoutFindings,
  githubPullRequestTriggerOptions,
  githubPullRequestWorkspacePolicy,
  githubRefMetadata,
  inputGithubFacts,
  inputPayload,
  parseSlashCommand,
  type GitHubPullRequestReconcileInput,
} from "./github-input.ts"
import {
  forgeDisplayName,
  type ForgeChannelServices,
  type GitHubAppAccess,
  type GitHubAppOptions,
  type GitHubIssueCommentPayload,
  type GitHubPullRequestCommand,
  type GitHubPullRequestCommentEventOptions,
  type GitHubPullRequestCommentMetadata,
  type GitHubPullRequestFileMetadata,
  type GitHubPullRequestRunContext,
  type GitHubPullRequestTrigger,
  type GitHubPullRequestTriggerOptions,
  type PullRequestCiMode,
} from "./github-options.ts"
import { maybeNumber, maybeString, maybeStrings } from "./values.ts"

const defaultGitHubPullRequestMaxBodyLength = 12_000
const defaultGitHubPullRequestMaxCommentBodyLength = 2_000
const defaultGitHubPullRequestMaxComments = 30
const defaultGitHubPullRequestMaxFiles = 200

function githubPullRequestLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

function truncateGitHubPullRequestText(value: string | undefined, maxLength: number): string | undefined {
  if (!value || value.length <= maxLength) return value
  return maxLength > 0
    ? `${value.slice(0, maxLength)}\n[truncated ${value.length - maxLength} characters]`
    : `[truncated ${value.length} characters]`
}

type GitHubPullRequestMetadataFields = Pick<GitHubPullRequestRunContext["pullRequest"], "base" | "body" | "comments" | "files" | "head" | "metadata">

export async function githubPullRequestReconcileFromInput<TRuntimeConfig extends AgentRuntimeConfig>(
  input: unknown,
  reconcile: GitHubPullRequestCommentEventOptions<TRuntimeConfig>["reconcile"],
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  context: AgentCallbackContext<TRuntimeConfig>,
  services?: ForgeChannelServices<TRuntimeConfig>,
  pullRequestTriggers: Record<string, GitHubPullRequestTriggerOptions<TRuntimeConfig>> = {},
): Promise<GitHubPullRequestReconcileInput | undefined> {
  const namedTriggers = Object.entries(pullRequestTriggers)
  if (!reconcile && !namedTriggers.length) return
  const options = reconcile === true || !reconcile ? {} : reconcile
  let payload = inputPayload(input)
  const facts = inputGithubFacts(input)
  if (!payload) return
  const event = maybeString(facts?.event) || (isRuntimeRecord(payload.pull_request) ? "pull_request" : undefined)
  const repository = maybeString(payload.repository?.full_name)
  const [owner, repo] = services ? [repository?.split("/").slice(0, -1).join("/"), repository?.split("/").at(-1)] : repository?.split("/") || []
  const installationId = maybeNumber(facts?.installationId) ?? maybeNumber(payload.installation?.id)
  const deliveryId = maybeString(facts?.deliveryId)
  if (!repository || !owner || !repo) return

  if (!event || event === "issue_comment" || event === "pull_request_review_comment" || event === "pull_request_review") {
    if (event === "pull_request_review" && payload.action !== "submitted") return
    if (event === "pull_request_review_comment" && payload.action !== "created") return
    const triggerOptions: Array<GitHubPullRequestTrigger & { name?: string }> = [
      ...githubPullRequestTriggerOptions(reconcile),
      ...namedTriggers.map(([name, trigger]) => ({ ...trigger, name })),
    ]
    if (event === "pull_request_review" && !["approved", "commented", "changes_requested"].includes(githubPullRequestReviewState(payload) || "")) return
    if (event === "pull_request_review_comment" || event === "pull_request_review") {
      const reviewPullRequest = payload.pull_request
      const reviewActor = githubPullRequestReviewActor(payload)
      const reviewBody = githubPullRequestReviewBody(payload)
      const reviewId = maybeNumber(payload.comment?.id) ?? maybeNumber(payload.review?.id)
      const reviewNumber = maybeNumber(payload.number) ?? maybeNumber(reviewPullRequest?.number)
      const reviewUrl = maybeString(reviewPullRequest?.url)
      if (!reviewPullRequest || !reviewActor || (!reviewBody && !githubPullRequestReviewUrl(payload)) || !reviewId || !reviewNumber || !reviewUrl) return
      payload = {
        ...payload,
        comment: {
          ...payload.comment,
          ...(payload.review ? { body: payload.review.body, html_url: payload.review.html_url, id: payload.review.id, node_id: payload.review.node_id, user: payload.review.user } : {}),
          id: reviewId,
          user: reviewActor,
        },
        issue: {
          ...payload.issue,
          author_association: reviewPullRequest.author_association,
          number: reviewNumber,
          pull_request: { html_url: reviewPullRequest.html_url, url: reviewUrl },
          title: reviewPullRequest.title,
        },
      }
    }
    if ((event === "issue_comment" && payload.action !== "created") || !payload.issue?.pull_request) return
    const body = maybeString(payload.comment?.body) || (event === "pull_request_review" ? githubPullRequestReviewUrl(payload) : undefined)
    let trigger: (typeof triggerOptions)[number] | undefined
    for (const candidate of triggerOptions) {
      const events = Array.isArray(candidate.events) ? candidate.events : []
      if (!events.includes(event || "issue_comment")) continue
      if (event === "pull_request_review" && Array.isArray(candidate.reviewStates) && !candidate.reviewStates.includes(githubPullRequestReviewState(payload) || "")) continue
      if (event === "pull_request_review" && githubPullRequestReviewWithoutFindings(payload, candidate.noFindingsReviews)) continue
      if (!await githubPullRequestMatchesFilter(candidate, payload, app, context, services)) continue
      if (Array.isArray(candidate.mentions) && maybeString(payload.comment?.user?.type)?.toLowerCase() === "bot") continue
      if (Array.isArray(candidate.mentions) && !(body && githubMentionCommand(body, candidate.mentions))) continue
      trigger = candidate
      break
    }
    const parsed = body && trigger ? githubMentionCommand(body, trigger.mentions) : undefined
    const slash = body ? parseSlashCommand(body) : undefined
    const command = parsed || (!slash && trigger && body ? { args: body, command: "/comment" } : undefined)
    const login = maybeString(payload.comment?.user?.login)
    const issueNumber = maybeNumber(payload.issue?.number)
    const commentId = maybeNumber(payload.comment?.id)
    const pullRequestUrl = maybeString(payload.issue.pull_request.url)
    if (!body || !command || !login || !issueNumber || !commentId || !pullRequestUrl) return
    const association = maybeString(payload.comment?.author_association) || maybeString(payload.issue.author_association)
    const commandEvent: GitHubPullRequestCommand["event"] = event === "pull_request_review_comment" || event === "pull_request_review" || event === "issue_comment"
      ? event
      : "issue_comment"
    const prompt = maybeString(payload.comment?.user?.type)?.toLowerCase() === "bot"
      ? `${maybeString(trigger?.prompt) || "Fix and resolve this automated comment"}: ${githubPullRequestReviewUrl(payload) || body}. Verify the pull request before finishing.`
      : command.args || body
    return {
      command: {
        action: "created",
        actor: {
          ...(association ? { association } : {}),
          ...(maybeNumber(payload.comment?.user?.id) ? { id: maybeNumber(payload.comment?.user?.id) } : {}),
          login,
          ...(maybeString(payload.comment?.user?.type) ? { type: maybeString(payload.comment?.user?.type) } : {}),
        },
        args: command.args,
        body: prompt,
        command: command.command,
        commentId,
        ...(maybeString(payload.comment?.node_id) ? { commentNodeId: maybeString(payload.comment?.node_id) } : {}),
        ...(deliveryId ? { deliveryId } : {}),
        event: commandEvent,
        ...(installationId ? { installationId } : {}),
        issueNumber,
        owner,
        pullRequestUrl,
        repo,
        repository,
        ...(trigger?.name ? { trigger: trigger.name } : {}),
      },
      ...(trigger?.debounceMs === undefined ? {} : { debounce: { delayMs: trigger.debounceMs, key: trigger.name ?? String(triggerOptions.indexOf(trigger)) } }),
      payload,
    }
  }

  if (!reconcile || event !== "pull_request" || !isRuntimeRecord(payload.pull_request)) return
  const action = maybeString(payload.action)
  const events = Array.isArray(options.events)
    ? options.events.filter(event => typeof event === "string")
    : ["opened", "reopened", "ready_for_review", "synchronize"]
  if (!action || !events.includes(action)) return
  if (action === "synchronize" && maybeString(payload.sender?.type)?.toLowerCase() === "bot") return
  const value = payload.pull_request
  const issueNumber = maybeNumber(payload.number) ?? maybeNumber(value.number)
  const commentId = maybeNumber(value.id) ?? issueNumber
  const pullRequestUrl = maybeString(value.url)
  const actor = payload.sender || value.user
  const login = maybeString(actor?.login)
  if (!issueNumber || !commentId || !pullRequestUrl || !login) return
  const prompt = maybeString(options.prompt)
    || `Reconcile pull request #${issueNumber} after ${services ? forgeDisplayName[services.kind] : "GitHub"} reported ${action}. Review the request, make any needed changes, verify them, and update the pull request.`
  const normalizedPayload: GitHubIssueCommentPayload = {
    ...payload,
    comment: { body: prompt, id: commentId, user: actor },
    issue: {
      author_association: value.author_association,
      body: value.body,
      html_url: value.html_url,
      labels: value.labels,
      number: issueNumber,
      pull_request: { html_url: value.html_url, url: pullRequestUrl },
      title: value.title,
    },
  }
  return {
    command: {
      action,
      actor: {
        ...(maybeNumber(actor?.id) ? { id: maybeNumber(actor?.id) } : {}),
        login,
        ...(maybeString(actor?.type) ? { type: maybeString(actor?.type) } : {}),
      },
      args: action,
      body: prompt,
      command: "/reconcile",
      commentId,
      ...(deliveryId ? { deliveryId } : {}),
      event: "pull_request",
      ...(installationId ? { installationId } : {}),
      issueNumber,
      owner,
      pullRequestUrl,
      repo,
      repository,
    },
    payload: normalizedPayload,
  }
}

export async function githubPullRequestMetadata<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  context: AgentCallbackContext<TRuntimeConfig>,
  command: GitHubPullRequestCommand,
  options: GitHubPullRequestCommentEventOptions<TRuntimeConfig>,
  payload?: GitHubIssueCommentPayload,
  services?: ForgeChannelServices<TRuntimeConfig>,
): Promise<GitHubPullRequestMetadataFields> {
  const maxBodyLength = githubPullRequestLimit(options.maxBodyLength, defaultGitHubPullRequestMaxBodyLength)
  const maxCommentBodyLength = githubPullRequestLimit(options.maxCommentBodyLength, defaultGitHubPullRequestMaxCommentBodyLength)
  const maxComments = githubPullRequestLimit(options.maxComments, defaultGitHubPullRequestMaxComments)
  const maxFiles = githubPullRequestLimit(options.maxFiles, defaultGitHubPullRequestMaxFiles)
  const fallbackBody = truncateGitHubPullRequestText(maybeString(payload?.issue?.body), maxBodyLength)
  const fallback = {
    ...(fallbackBody ? { body: fallbackBody } : {}),
  }

  let tokenError: unknown
  try {
    const appOptions = app ? githubAppOptions(app) || {} : {}
    const token = services ? undefined : await githubPullRequestMetadataToken(app, context, command.installationId, command.repository).catch((error: unknown) => {
      tokenError = error
      return undefined
    })
    const webhookUrl = new URL(command.pullRequestUrl)
    const baseUrl = appOptions.apiBaseUrl ?? `${webhookUrl.origin}${webhookUrl.pathname.replace(/\/repos\/[^/]+\/[^/]+\/pulls\/\d+\/?$/, "")}`
    const provider = services ? await services.provider(context) : await (await loadForge()).forgeProvider({ forge: "github", baseUrl, token, fetch: forgeChannelFetch(appOptions.fetch || fetch), userAgent: appOptions.userAgent })
    const { thread, comments, files } = services
      ? await forgeChannelMetadata(provider, { forge: services.kind, instance: provider.instance, repository: command.repository, number: command.issueNumber }, { maxComments, maxFiles })
      : await forgePullRequestMetadata(provider, githubForgeTarget(command), { maxComments, maxFiles, authenticated: Boolean(token) })
    const pullRequest = thread.raw
    const commentMetadata = Array.isArray(comments)
      ? comments.map(githubCommentMetadata).filter((comment): comment is GitHubPullRequestCommentMetadata => Boolean(comment))
      : []
    const fileMetadata = Array.isArray(files)
      ? files.map(githubFileMetadata).filter((file): file is GitHubPullRequestFileMetadata => Boolean(file))
      : []
    const metadata = {
      ...(commentMetadata.length > maxComments ? { omittedComments: commentMetadata.length - maxComments } : {}),
      ...(fileMetadata.length > maxFiles ? { omittedFiles: fileMetadata.length - maxFiles } : {}),
    }
    const body = isRuntimeRecord(pullRequest) ? truncateGitHubPullRequestText(maybeString(pullRequest.body), maxBodyLength) : undefined
    return {
      ...fallback,
      ...(body ? { body } : {}),
      ...(isRuntimeRecord(pullRequest) && githubRefMetadata(pullRequest.base) ? { base: githubRefMetadata(pullRequest.base) } : {}),
      ...(isRuntimeRecord(pullRequest) && githubRefMetadata(pullRequest.head) ? { head: githubRefMetadata(pullRequest.head) } : {}),
      ...(commentMetadata.length ? { comments: commentMetadata.slice(0, maxComments).map(comment => ({
        ...comment,
        ...(comment.body ? { body: truncateGitHubPullRequestText(comment.body, maxCommentBodyLength)! } : {}),
      })) } : {}),
      ...(fileMetadata.length ? { files: fileMetadata.slice(0, maxFiles) } : {}),
      ...(Object.keys(metadata).length ? { metadata } : {}),
    }
  }
  catch (error) {
    const reason = error instanceof Error && error.message ? error.message : "unknown"
    // The pull request Workspace checks out the head SHA, so the run cannot continue without it.
    // Only an already admitted delivery is retried by the webhook queue.
    if (githubPullRequestWorkspacePolicy(options).enabled) {
      const tokenReason = tokenError === undefined ? "" : ` (the GitHub App token request failed first: ${tokenError instanceof Error ? tokenError.message : String(tokenError)})`
      throw agentDiagnostics.AGENT_R0370({
        message: `[vitehub] GitHub pull request workspace requires the exact head SHA, but loading ${command.repository}#${command.issueNumber} failed: ${reason}${tokenReason}`,
        cause: tokenError ?? error,
      })
    }
    return {
      ...fallback,
      metadata: {
        unavailable: reason,
      },
    }
  }
}

export function githubPullRequestRunContext(
  command: GitHubPullRequestCommand,
  options: GitHubPullRequestCommentEventOptions = {},
  payload?: GitHubIssueCommentPayload,
  metadata: GitHubPullRequestMetadataFields = {},
): GitHubPullRequestRunContext {
  const runId = command.deliveryId || `github:${command.repository}#${command.issueNumber}:comment:${command.commentId}`
  const workspace = githubPullRequestWorkspacePolicy(options)
  const labels = maybeStrings(Array.isArray(payload?.issue?.labels)
    ? payload.issue.labels.map(label => isRuntimeRecord(label) ? maybeString(label.name) : undefined)
    : undefined)
  return {
    pullRequest: {
      apiUrl: command.pullRequestUrl,
      ...metadata,
      ...(maybeString(payload?.issue?.pull_request?.html_url) || maybeString(payload?.issue?.html_url)
        ? { htmlUrl: maybeString(payload?.issue?.pull_request?.html_url) || maybeString(payload?.issue?.html_url) }
        : {}),
      ...(labels ? { labels } : {}),
      number: command.issueNumber,
      source: {
        ...(!workspace.enabled ? { checkout: false } : {}),
        mount: workspace.enabled ? workspace.mount : command.repo,
        ref: `refs/pull/${command.issueNumber}/head`,
        repo: command.repository,
      },
      ...(maybeString(payload?.issue?.title) ? { title: maybeString(payload?.issue?.title) } : {}),
    },
    repository: {
      fullName: command.repository,
      name: command.repo,
      owner: command.owner,
    },
    run: {
      messageId: String(command.commentId),
      origin: options.origin || (command.event === "pull_request" ? "github-pull-request" : "github-pull-request-comment"),
      runId,
      threadId: options.threadId || command.pullRequestUrl,
    },
    trigger: {
      action: command.action,
      actor: command.actor,
      args: command.args,
      command: command.command,
      comment: {
        ...(command.actor.association ? { authorAssociation: command.actor.association } : {}),
        ...(maybeString(payload?.comment?.body) ? { body: maybeString(payload?.comment?.body) } : {}),
        ...(maybeString(payload?.comment?.created_at) ? { createdAt: maybeString(payload?.comment?.created_at) } : {}),
        ...(maybeString(payload?.comment?.html_url) ? { htmlUrl: maybeString(payload?.comment?.html_url) } : {}),
        id: command.commentId,
        ...(command.commentNodeId ? { nodeId: command.commentNodeId } : {}),
        ...(maybeString(payload?.comment?.updated_at) ? { updatedAt: maybeString(payload?.comment?.updated_at) } : {}),
      },
      ...(command.deliveryId ? { deliveryId: command.deliveryId } : {}),
      event: command.event,
      ...(command.installationId ? { installationId: command.installationId } : {}),
      ...(payload?.sender
        ? {
            sender: {
              ...(maybeNumber(payload.sender.id) ? { id: maybeNumber(payload.sender.id) } : {}),
              ...(maybeString(payload.sender.login) ? { login: maybeString(payload.sender.login) } : {}),
              ...(maybeString(payload.sender.type) ? { type: maybeString(payload.sender.type) } : {}),
            },
          }
        : {}),
    },
  }
}

export function pullRequestCommandInput(
  command: GitHubPullRequestCommand,
  pullRequest: GitHubPullRequestRunContext,
  ci: PullRequestCiMode | undefined,
): AgentRunInput {
  return {
    context: {
      github: command,
      pullRequest,
    },
    prompt: githubPullRequestTaskPrompt(command, pullRequest, ci),
  }
}

export function githubPullRequestTaskPrompt(
  command: GitHubPullRequestCommand,
  pullRequest: GitHubPullRequestRunContext,
  ci: PullRequestCiMode = "report",
): string {
  const commentUrl = pullRequest.trigger.comment.htmlUrl
  const { head, source } = pullRequest.pullRequest
  const lines = [
    `Work on PR #${pullRequest.pullRequest.number} in ${pullRequest.repository.fullName}${commentUrl ? `, specifically this comment ${commentUrl}` : ""}.`,
  ]
  if (head?.sha || head?.ref) {
    lines.push(`The pull request head is ${[head.sha && `commit ${head.sha}`, head.ref && `branch ${head.ref}`].filter(Boolean).join(" on ")}.`)
  }
  if (source.checkout === false) {
    lines.push("No repository checkout is provided by this channel.")
  }
  else {
    lines.push(source.mount
      ? `The repository checkout is mounted at \`${source.mount}/\`; work inside that checkout.`
      : "The repository checkout is mounted at the workspace root.")
    lines.push("Verify the checkout state before making changes.")
  }
  return [
    ...lines,
    "",
    "Follow the scope of the request. For review-only requests, report findings without making changes.",
    "When changes are requested:",
    "- Address unresolved review comments. Resolve threads when fixed, already addressed, or not worth changing, with a brief reason for dismissing a finding.",
    ...ci === "wait"
      ? ["- After you push, wait for hosted CI. Fix failures until all checks pass."]
      : [
          "- Run the project's local checks for your changes before you push.",
          "- Do not wait for hosted CI. After you push, report the hosted checks that are still pending, then finish.",
        ],
    source.checkout === false
      ? "- Resolve merge conflicts. Keep the intent of both sides, run the checks, and finish the merge or rebase. Do not abort it."
      : `- Resolve merge conflicts with the ${mergeConflictSkillName} skill.`,
    "",
    `Request: ${command.body || "Inspect and resolve the requested pull request work."}`,
  ].join("\n")
}

export function githubPullRequestRunMetadata(
  pullRequest: GitHubPullRequestRunContext,
  channelId: string | undefined,
): AgentRunMetadata {
  const githubAnnotations = {
    "github.pullRequest": pullRequest.pullRequest.number,
    "github.repository": pullRequest.repository.fullName,
    ...(pullRequest.pullRequest.title ? { "github.title": pullRequest.pullRequest.title } : {}),
    ...(pullRequest.pullRequest.htmlUrl ? { "github.url": pullRequest.pullRequest.htmlUrl } : {}),
  }
  return {
    ...pullRequest.run,
    annotations: {
      ...githubAnnotations,
      ...pullRequest.run.annotations,
      ...githubAnnotations,
    },
    ...(channelId ? { channelId } : {}),
  }
}

export async function githubPullRequestMatchesFilter<TRuntimeConfig extends AgentRuntimeConfig>(
  options: GitHubPullRequestCommentEventOptions<TRuntimeConfig>,
  payload: GitHubIssueCommentPayload,
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  context: AgentCallbackContext<TRuntimeConfig>,
  services?: ForgeChannelServices<TRuntimeConfig>,
): Promise<boolean> {
  const filter = options.filter
  if (!filter && !options.when) return true
  const value = githubPullRequestFilterContext(payload)
  const needsAuthor = services?.kind === "gitlab" && Boolean(filter?.author || options.when) && !value.author
  if (!matchesGitHubPullRequestFilter(value, { ...filter, ...(needsAuthor ? { author: undefined } : {}), base: undefined, head: undefined, draft: undefined, fork: undefined })) return false
  // Comment webhooks only include a PR link. Fetch PR-only fields when needed.
  if ((services || !isRuntimeRecord(payload.pull_request)) && payload.issue?.pull_request
    && (filter?.base || filter?.head || filter?.draft || filter?.fork || options.when || needsAuthor)) {
    const repository = value.repository
    const number = maybeNumber(payload.issue.number)
    if (repository && number) {
      const appOptions = app ? githubAppOptions(app) || {} : {}
      try {
        const token = services ? undefined : await githubPullRequestMetadataToken(app, context, maybeNumber(payload.installation?.id), repository)
        const provider = services ? await services.provider(context) : await (await loadForge()).forgeProvider({ forge: "github", baseUrl: appOptions.apiBaseUrl, token, fetch: forgeChannelFetch(appOptions.fetch || fetch), userAgent: appOptions.userAgent })
        const pullRequest = services ? await forgeChannelPullRequest(provider, { forge: services.kind, instance: provider.instance, repository, number }) : (await forgeChannelRead(provider, "AGENT_R0351", async () => await forgePullRequest(provider, { forge: "github", instance: provider.instance, repository, number }))).raw
        if (isRuntimeRecord(pullRequest)) {
          const hydrated = githubPullRequestFilterContext({ ...payload, pull_request: pullRequest })
          if (services?.kind === "gitlab" && !value.author) value.author = hydrated.author
          value.base = hydrated.base
          value.head = hydrated.head
          value.draft = hydrated.draft
          value.fork = services && typeof pullRequest.fork === "boolean" ? pullRequest.fork : hydrated.fork
        }
      }
      catch {
        // Missing metadata fails configured PR-only rules below. Callbacks still
        // receive webhook-native fields, with unavailable PR-only fields undefined.
      }
    }
  }
  if (needsAuthor && filter?.author && !value.author) return false
  if (!matchesGitHubPullRequestFilter(value, filter)) return false
  return options.when ? await options.when(value) : true
}

export async function readGitHubPullRequest<TRuntimeConfig extends AgentRuntimeConfig>(
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  context: AgentCallbackContext<TRuntimeConfig>,
  repository: string,
  number: number,
  installationId?: number,
): Promise<{ pullRequest: Record<string, unknown>, access: GitHubAppAccess | undefined }> {
  const appOptions = app ? githubAppOptions(app) || {} : {}
  const access = await githubPullRequestAccess(app, context, installationId, repository)
  const { forgeProvider } = await loadForge()
  const provider = await forgeProvider({ forge: "github", baseUrl: appOptions.apiBaseUrl, token: access?.token, fetch: forgeChannelFetch(appOptions.fetch || fetch), userAgent: appOptions.userAgent })
  const read = await forgePullRequest(provider, { forge: "github", instance: provider.instance, repository, number })
  return { pullRequest: isRuntimeRecord(read.raw) ? read.raw : {}, access }
}

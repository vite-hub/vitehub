/*
 * The triggers of the forge Channels: comment commands, reviews, pull request lifecycle events, and server sends.
 * Owns: `githubEventTriggers()`, `githubPullRequestServerTrigger()`, running a matched `githubPullRequestTrigger()`, the
 * server payload and event of a send, and the prompts and activity targets of the dev triggers.
 * Invariants: one pull request runs at most the configured number of reconcile runs at a time. When the head moves and
 * `reconcile` says `cancel`, the older run is ignored. A trigger that returns a `Response` finishes the delivery without a run.
 * Does not: render the activity comment or post replies. The activity and effects modules do that.
 */
import { ignored } from "@vite-hub/channels"
import { invariant } from "@vite-hub/internal/invariant"
import type { WorkspaceName } from "@vite-hub/workspace"
import { randomUUID } from "node:crypto"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { channelDeliveryFinishEffectsContextKey } from "../capability-runtime.ts"
import { agentChannelDeliveryTracker } from "../internal/channel-delivery.ts"
import {
  cancelReconcileRuns,
  pullRequestBranchEvent,
  pullRequestBranchEventsSince,
  pullRequestBranchMovedNotice,
  recordPullRequestBranchEvent,
  releaseReconcileRun,
  trackReconcileRun,
} from "../internal/github-reconcile-branch.ts"
import { isResponse } from "../internal/response.ts"
import { asUnknownBoundary, isRuntimeRecord } from "../internal/runtime-type.ts"
import type {
  AgentActivityUpdate,
  AgentCallbackContext,
  AgentChannelDefinition,
  AgentChannelDeliveryEventInput,
  AgentChannelTriggerContext,
  AgentChannelTriggerDefinition,
  AgentRuntimeConfig,
  AgentTriggerDefinition,
  AgentTriggerInvokeResult,
  AgentTriggerRunInvokeResult,
} from "../types.ts"
import { githubActivitySessionLink, type GitHubActivityTarget } from "./github-activity.ts"
import { githubAppOptions, resolveGithubAppOption } from "./github-app.ts"
import { githubPullRequestCommentFinishEffects } from "./github-effects.ts"
import {
  declaredInputCommand,
  forgeCommandForTrigger,
  githubCommandFromRunContext,
  githubCommandFromUnknown,
  githubPullRequestAutomaticCommentOptions,
  githubPullRequestCommandFromInput,
  githubPullRequestHeadMoves,
  githubPullRequestReconcileConcurrencyLimit,
  githubPullRequestReconcileDebounce,
  githubPullRequestReviewState,
  githubPullRequestRunContextFromInput,
  inputGithubFacts,
  inputPayloadOrBody,
} from "./github-input.ts"
import {
  githubPullRequestRunContextFromUnknown,
  githubPullRequestTriggerKey,
  type ForgeChannelServices,
  type GitHubAppOptions,
  type GitHubChannelActivityOptions,
  type GitHubIssueCommentPayload,
  type GitHubPullRequestCommand,
  type GitHubPullRequestCommentEventOptions,
  type GitHubPullRequestRunContext,
  type GitHubPullRequestTriggerEvent,
  type GitHubPullRequestTriggerInput,
  type GitHubPullRequestTriggerOptions,
  type PullRequestCiMode,
} from "./github-options.ts"
import {
  githubPullRequestMatchesFilter,
  githubPullRequestMetadata,
  githubPullRequestReconcileFromInput,
  githubPullRequestRunContext,
  githubPullRequestRunMetadata,
  githubPullRequestTaskPrompt,
  pullRequestCommandInput,
  readGitHubPullRequest,
} from "./github-pull-request.ts"
import { maybeNumber, maybeString } from "./values.ts"

function githubPullRequestDevPrompt(input: Record<string, unknown>, pullRequest: GitHubPullRequestRunContext): string {
  const command = maybeString(pullRequest.trigger.command)
  const args = maybeString(pullRequest.trigger.args)
  return maybeString(input.prompt) || maybeString(pullRequest.trigger.comment.body) || (command && args ? `${command} ${args}` : command) || "/review"
}

function githubPullRequestDevTaskPrompt(
  input: Record<string, unknown>,
  command: GitHubPullRequestCommand,
  pullRequest: GitHubPullRequestRunContext,
  ci: PullRequestCiMode | undefined,
): string {
  return githubPullRequestTaskPrompt({
    ...command,
    body: githubPullRequestDevPrompt(input, pullRequest),
  }, pullRequest, ci)
}

function githubDevPayload(input: unknown): GitHubIssueCommentPayload | undefined {
  const payload = inputPayloadOrBody(input)
  if (payload) return payload
  if (!isRuntimeRecord(input)
    || (!isRuntimeRecord(input.pull_request) && (!isRuntimeRecord(input.issue) || !isRuntimeRecord(input.comment)))) return
  // SAFETY: The pull request or issue-comment record guards establish the webhook payload shape used downstream.
  return input as GitHubIssueCommentPayload
}

function githubOpenedPullRequestActivityTarget(input: unknown, payload: unknown): GitHubActivityTarget | undefined {
  if (!isRuntimeRecord(payload) || payload.action !== "opened" || !isRuntimeRecord(payload.pull_request)) return
  const facts = inputGithubFacts(input)
  const event = maybeString(facts?.event)
  if (event && event !== "pull_request") return
  const repository = isRuntimeRecord(payload.repository) ? maybeString(payload.repository.full_name) : undefined
  const issue = maybeNumber(payload.number) ?? maybeNumber(payload.pull_request.number)
  const deliveryId = maybeString(facts?.deliveryId)
  const installationId = maybeNumber(facts?.installationId)
    ?? (isRuntimeRecord(payload.installation) ? maybeNumber(payload.installation.id) : undefined)
  if (!repository || !issue) return
  return { repository, issue, ...(deliveryId ? { deliveryId } : {}), ...(installationId ? { installationId } : {}) }
}

async function githubPullRequestTriggerEvent<TRuntimeConfig extends AgentRuntimeConfig>(
  input: unknown,
  command: GitHubPullRequestCommand,
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  context: AgentCallbackContext<TRuntimeConfig>,
): Promise<GitHubPullRequestTriggerEvent> {
  const event = command.event
  invariant(event !== "pull_request", "Pull request triggers match only comment and review deliveries.")
  const payload = inputPayloadOrBody(input) ?? {}
  const pullRequest = isRuntimeRecord(payload.pull_request) ? payload.pull_request : undefined
  const review = payload.review
  const reviewState = githubPullRequestReviewState(payload)
  let head = pullRequest?.head
  if (!head?.sha) {
    // Comment deliveries do not include the head commit.
    try {
      const { pullRequest: read } = await readGitHubPullRequest(app, context, command.repository, command.issueNumber, command.installationId)
      if (isRuntimeRecord(read.head)) head = read.head
    }
    catch (error) {
      console.error(`[vitehub] Could not read the head commit of ${command.repository}#${command.issueNumber}.`, error)
    }
  }
  const author = maybeString(pullRequest?.user?.login) ?? maybeString(payload.issue?.user?.login)
  const url = maybeString(pullRequest?.html_url) ?? maybeString(payload.issue?.pull_request?.html_url)
  const title = maybeString(pullRequest?.title) ?? maybeString(payload.issue?.title)
  const headSha = maybeString(head?.sha)
  const headRef = maybeString(head?.ref)
  const baseRef = maybeString(pullRequest?.base?.ref)
  const body = maybeString(payload.comment?.body) ?? maybeString(review?.body)
  const commentUrl = maybeString(payload.comment?.html_url) ?? maybeString(review?.html_url)
  return {
    event,
    ...(command.deliveryId ? { deliveryId: command.deliveryId } : {}),
    actor: command.actor,
    ...(body ? { body } : {}),
    ...(commentUrl ? { url: commentUrl } : {}),
    ...(event === "pull_request_review" && (reviewState === "approved" || reviewState === "changes_requested" || reviewState === "commented") ? { reviewState } : {}),
    pullRequest: {
      repository: command.repository,
      number: command.issueNumber,
      ...(url ? { url } : {}),
      apiUrl: command.pullRequestUrl,
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
      ...(headSha ? { headSha } : {}),
      ...(headRef ? { headRef } : {}),
      ...(baseRef ? { baseRef } : {}),
    },
    payload,
  }
}

/** Runs the `githubPullRequestTrigger()` that matched a delivery. A `Response` finishes the delivery; input starts the Agent. */
async function runGitHubPullRequestTrigger<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelTriggerContext<TRuntimeConfig>,
  pullRequestTriggers: Record<string, GitHubPullRequestTriggerOptions<TRuntimeConfig>>,
  command: GitHubPullRequestCommand & { trigger: string },
  readEvent: () => Promise<GitHubPullRequestTriggerEvent>,
): Promise<Response | GitHubPullRequestTriggerInput> {
  if (!Object.hasOwn(pullRequestTriggers, command.trigger)) return ignored(`pull request trigger "${command.trigger}" no longer exists`)
  // The Channel delivery journal records which trigger ran and how it answered.
  const delivery = agentChannelDeliveryTracker(context)
  const record = (event: Omit<AgentChannelDeliveryEventInput, "trigger">) => delivery?.event({ ...event, trigger: command.trigger }).catch(() => undefined)
  await record({ type: "trigger.started" })
  try {
    const event = await readEvent()
    const triggerContext = {
      ...context,
      trigger: { ...context.trigger, id: `${context.trigger.channelId}.${command.trigger}` as const, name: command.trigger },
    }
    const result = await pullRequestTriggers[command.trigger]!.invoke(triggerContext, event)
    if (!isResponse(result)) {
      await record({ outcome: "input", type: "trigger.completed" })
      return result.input
    }
    const body: unknown = result.headers.get("content-type")?.includes("json") ? await result.clone().json().catch(() => undefined) : undefined
    const reason = isRuntimeRecord(body) && typeof body.reason === "string" ? body.reason : undefined
    await record({ outcome: "response", ...(reason ? { reason } : {}), status: result.status, type: "trigger.completed" })
    return result
  }
  catch (error) {
    await record({ error: error instanceof Error ? error.message : String(error), type: "trigger.failed" })
    throw error
  }
}

/** The command whose request is the trigger's `prompt`, when it returned one. */
function githubPullRequestTriggerRequest(command: GitHubPullRequestCommand, input: GitHubPullRequestTriggerInput | undefined): GitHubPullRequestCommand {
  return input?.prompt ? { ...command, body: input.prompt } : command
}

interface GitHubPullRequestTriggerSend {
  pullRequest: { repository: string, number: number }
  id?: string
  body?: string
}

function githubPullRequestTriggerSend(trigger: string, value: unknown): GitHubPullRequestTriggerSend {
  const pullRequest = isRuntimeRecord(value) && isRuntimeRecord(value.pullRequest) ? value.pullRequest : undefined
  const repository = maybeString(pullRequest?.repository)
  const number = pullRequest?.number
  const id = isRuntimeRecord(value) ? value.id : undefined
  const body = isRuntimeRecord(value) ? value.body : undefined
  if (
    !repository || !/^[^/\s]+\/[^/\s]+$/.test(repository)
    || typeof number !== "number" || !Number.isSafeInteger(number) || number < 1
    || (id !== undefined && (typeof id !== "string" || !id.trim()))
    || (body !== undefined && typeof body !== "string")
  ) {
    throw agentDiagnostics.AGENT_GITHUB_PULL_REQUEST_TRIGGER_INPUT_INVALID({ trigger })
  }
  return {
    pullRequest: { repository, number },
    ...(typeof id === "string" ? { id } : {}),
    ...(typeof body === "string" ? { body } : {}),
  }
}

function githubPullRequestServerPayload(command: GitHubPullRequestCommand, pullRequest: Record<string, unknown>): GitHubIssueCommentPayload {
  return {
    issue: {
      html_url: pullRequest.html_url,
      labels: pullRequest.labels,
      number: command.issueNumber,
      pull_request: { html_url: pullRequest.html_url, url: command.pullRequestUrl },
      title: pullRequest.title,
    },
    number: command.issueNumber,
    // SAFETY: The payload type lists GitHub pull request fields as unknown, and this is GitHub's pull request object.
    pull_request: asUnknownBoundary(pullRequest) as GitHubIssueCommentPayload["pull_request"],
    repository: { full_name: command.repository, name: command.repo, owner: { login: command.owner } },
  }
}

function githubPullRequestServerEvent(command: GitHubPullRequestCommand, pullRequest: Record<string, unknown>): GitHubPullRequestTriggerEvent {
  const head = isRuntimeRecord(pullRequest.head) ? pullRequest.head : undefined
  const url = maybeString(pullRequest.html_url)
  const title = maybeString(pullRequest.title)
  const author = isRuntimeRecord(pullRequest.user) ? maybeString(pullRequest.user.login) : undefined
  const headSha = maybeString(head?.sha)
  const headRef = maybeString(head?.ref)
  const baseRef = isRuntimeRecord(pullRequest.base) ? maybeString(pullRequest.base.ref) : undefined
  return {
    event: "server",
    ...(command.deliveryId ? { deliveryId: command.deliveryId } : {}),
    actor: command.actor,
    ...(command.body ? { body: command.body } : {}),
    pullRequest: {
      repository: command.repository,
      number: command.issueNumber,
      ...(url ? { url } : {}),
      apiUrl: command.pullRequestUrl,
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
      ...(headSha ? { headSha } : {}),
      ...(headRef ? { headRef } : {}),
      ...(baseRef ? { baseRef } : {}),
    },
    payload: githubPullRequestServerPayload(command, pullRequest),
  }
}

const githubServerSendAcceptedAtKey = "githubServerSendAcceptedAt"

export function githubPullRequestServerTrigger<TRuntimeConfig extends AgentRuntimeConfig>(
  name: string,
  trigger: GitHubPullRequestTriggerOptions<TRuntimeConfig>,
  options: GitHubPullRequestCommentEventOptions<TRuntimeConfig>,
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
  activity: GitHubChannelActivityOptions<TRuntimeConfig> | undefined,
): AgentChannelTriggerDefinition<TRuntimeConfig> & { [githubPullRequestTriggerKey]: GitHubPullRequestTriggerOptions<TRuntimeConfig> } {
  const closed = () => options.ignored?.("pull_request_closed") || ignored("pull_request_closed")
  return {
    webhooks: [],
    [githubPullRequestTriggerKey]: trigger,
    async invoke(context, value): Promise<AgentTriggerInvokeResult> {
      const send = githubPullRequestTriggerSend(name, value)
      const { number } = send.pullRequest
      const { pullRequest, access } = await readGitHubPullRequest(app, context, send.pullRequest.repository, number)
      if (pullRequest.state === "closed") return closed()
      const base = isRuntimeRecord(pullRequest.base) && isRuntimeRecord(pullRequest.base.repo) ? pullRequest.base.repo : undefined
      const repository = maybeString(base?.full_name) ?? send.pullRequest.repository
      const appOptions = app ? githubAppOptions(app) : undefined
      const identity = access && "identity" in access ? access.identity : await resolveGithubAppOption(appOptions?.identity, context)
      const login = identity?.login ?? ""
      const [owner = "", repo = ""] = repository.split("/")
      const command: GitHubPullRequestCommand = {
        action: "server",
        actor: { login, ...(login ? { type: "Bot" } : {}) },
        args: "",
        body: send.body ?? "",
        command: "",
        commentId: maybeNumber(pullRequest.id) ?? number,
        deliveryId: `${name}:${send.id ?? randomUUID()}`,
        event: "pull_request",
        issueNumber: number,
        owner,
        pullRequestUrl: maybeString(pullRequest.url) ?? `${(appOptions?.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "")}/repos/${repository}/pulls/${number}`,
        repo,
        repository,
        trigger: name,
      }
      const pullRequestContext = githubPullRequestRunContext(command, {
        ...options,
        threadId: options.threadId || maybeString(pullRequest.html_url) || command.pullRequestUrl,
      }, githubPullRequestServerPayload(command, pullRequest))
      const run = githubPullRequestRunMetadata(pullRequestContext, context.trigger.channelId)
      if (activity) {
        run.activity = {
          links: [await githubActivitySessionLink(context, run.runId, activity)].filter(link => link !== undefined),
          target: { issue: number, repository },
        }
      }
      return {
        input: { context: { github: command, pullRequest: pullRequestContext, [githubServerSendAcceptedAtKey]: Date.now() } },
        run,
        webhook: {
          concurrencyGroup: `${repository}#${number}`,
          concurrencyLimit: githubPullRequestReconcileConcurrencyLimit(options.reconcile),
          deliveryId: command.deliveryId!,
        },
      }
    },
    async prepare(context, accepted) {
      const command = githubCommandFromUnknown(accepted.input.context?.github)
      const stored = githubPullRequestRunContextFromUnknown(accepted.input.context?.pullRequest)
      if (!command || !stored) throw agentDiagnostics.AGENT_GITHUB_PULL_REQUEST_TRIGGER_QUEUED_INPUT_INVALID({ trigger: name })
      const pullRequestKey = `${command.repository}#${command.issueNumber}`
      let abortSignal: AbortSignal | undefined
      if (options.reconcile && context.channelState) {
        const { agentInvocationId } = await import("../invocations.ts")
        const agentName = context.agentName || context.agentIdentity?.name
        abortSignal = trackReconcileRun(context.channelState, pullRequestKey, () => agentInvocationId(accepted.run?.runId ?? command.deliveryId!, agentName))
      }
      const settle = (response: Response) => {
        releaseReconcileRun(abortSignal)
        return response
      }
      try {
        const branch = options.reconcile ? await pullRequestBranchEventsSince(context.channelState, pullRequestKey, maybeNumber(accepted.input.context?.[githubServerSendAcceptedAtKey])) : {}
        if (branch.closed) return settle(closed())
        if (branch.push && githubPullRequestHeadMoves(options.reconcile) === "cancel") return settle(options.ignored?.("head_moved") || ignored("head_moved"))
        const { pullRequest } = await readGitHubPullRequest(app, context, command.repository, command.issueNumber, command.installationId)
        if (pullRequest.state === "closed") return settle(closed())
        const triggerInput = await runGitHubPullRequestTrigger(context, { [name]: trigger }, { ...command, trigger: name }, async () => githubPullRequestServerEvent(command, pullRequest))
        if (isResponse(triggerInput)) return settle(triggerInput)
        const metadata = await githubPullRequestMetadata(app, context, command, options)
        const refreshed = {
          ...stored,
          pullRequest: {
            apiUrl: stored.pullRequest.apiUrl,
            htmlUrl: stored.pullRequest.htmlUrl,
            labels: stored.pullRequest.labels,
            number: stored.pullRequest.number,
            source: stored.pullRequest.source,
            title: stored.pullRequest.title,
            ...metadata,
          },
        }
        const commandInput = pullRequestCommandInput(githubPullRequestTriggerRequest(command, triggerInput), refreshed, options.ci)
        const finishEffects = githubPullRequestCommentFinishEffects(options)
        return {
          ...accepted.input,
          ...triggerInput,
          ...commandInput,
          ...(branch.push ? { prompt: `${pullRequestBranchMovedNotice(branch.push)}\n\n${commandInput.prompt}` } : {}),
          ...(abortSignal ? { abortSignal } : {}),
          context: {
            ...accepted.input.context,
            ...triggerInput.context,
            github: command,
            pullRequest: refreshed,
            ...(finishEffects ? { [channelDeliveryFinishEffectsContextKey]: [finishEffects] } : {}),
          },
        }
      }
      catch (error) {
        releaseReconcileRun(abortSignal)
        throw error
      }
    },
  }
}

export function githubEventTriggers<TRuntimeConfig extends AgentRuntimeConfig>(
  pullRequest: boolean | GitHubPullRequestCommentEventOptions<TRuntimeConfig> | undefined,
  app?: true | GitHubAppOptions<TRuntimeConfig>,
  activity?: NonNullable<AgentChannelDefinition<TRuntimeConfig>["activity"]>,
  activityOptions?: GitHubChannelActivityOptions<TRuntimeConfig>,
  services?: ForgeChannelServices<TRuntimeConfig>,
  pullRequestTriggers: Record<string, GitHubPullRequestTriggerOptions<TRuntimeConfig>> = {},
): Record<string, AgentTriggerDefinition<TRuntimeConfig, WorkspaceName, unknown, unknown, AgentChannelTriggerContext<TRuntimeConfig>>> | undefined {
  if (!pullRequest && !activity) return undefined
  const options = pullRequest === true || !pullRequest ? {} : pullRequest
  return {
    webhook: {
      async invoke(context, input): Promise<AgentTriggerInvokeResult> {
        const accepted = context.queuedInvocation
        const acceptedPullRequest = githubPullRequestRunContextFromUnknown(accepted?.input.context?.pullRequest)
        const acceptedCommand = githubCommandFromUnknown(services
          ? forgeCommandForTrigger(accepted?.input.context?.forge || accepted?.input.context?.codeHost)
          : accepted?.input.context?.github)
        if (accepted && acceptedPullRequest && acceptedCommand?.deliveryId) {
          const pullRequestKey = `${acceptedCommand.repository}#${acceptedCommand.issueNumber}`
          const ownership = {
            concurrencyGroup: pullRequestKey,
            concurrencyLimit: githubPullRequestReconcileConcurrencyLimit(options.reconcile),
            deliveryId: acceptedCommand.deliveryId,
          }
          let triggerInput: GitHubPullRequestTriggerInput | undefined
          if (acceptedCommand.trigger) {
            const result = await runGitHubPullRequestTrigger(context, pullRequestTriggers, { ...acceptedCommand, trigger: acceptedCommand.trigger }, () => githubPullRequestTriggerEvent(input, acceptedCommand, app, context))
            if (isResponse(result)) return { ...accepted, webhook: { ...ownership, rehydrate: () => result } }
            triggerInput = result
          }
          const metadata = await githubPullRequestMetadata(app, context, acceptedCommand, options, undefined, services)
          const branch = options.reconcile && !services ? await pullRequestBranchEventsSince(context.channelState, pullRequestKey, accepted.acceptedAt) : {}
          const dropped = branch.closed
            ? "pull_request_closed"
            : branch.push && githubPullRequestHeadMoves(options.reconcile) === "cancel" ? "head_moved" : undefined
          if (dropped) {
            const response = options.ignored?.(dropped) || ignored(dropped)
            return { ...accepted, webhook: { ...ownership, rehydrate: () => response } }
          }
          const refreshed = {
            ...acceptedPullRequest,
            pullRequest: {
              apiUrl: acceptedPullRequest.pullRequest.apiUrl,
              htmlUrl: acceptedPullRequest.pullRequest.htmlUrl,
              labels: acceptedPullRequest.pullRequest.labels,
              number: acceptedPullRequest.pullRequest.number,
              source: acceptedPullRequest.pullRequest.source,
              title: acceptedPullRequest.pullRequest.title,
              ...metadata,
            },
          }
          const commandInput = pullRequestCommandInput(githubPullRequestTriggerRequest(acceptedCommand, triggerInput), refreshed, options.ci)
          const invocation: AgentTriggerRunInvokeResult = {
            ...accepted,
            delivery: { finishEffects: githubPullRequestCommentFinishEffects(options) },
            input: {
              ...accepted.input,
              ...triggerInput,
              ...commandInput,
              ...(branch.push ? { prompt: `${pullRequestBranchMovedNotice(branch.push)}\n\n${commandInput.prompt}` } : {}),
              context: { ...accepted.input.context, ...triggerInput?.context, forge: accepted.input.context?.forge || accepted.input.context?.codeHost, github: acceptedCommand, pullRequest: refreshed },
            },
            webhook: {
              ...ownership,
              rehydrate: async () => {
                let abortSignal: AbortSignal | undefined
                if (options.reconcile && !services && context.channelState) {
                  const { agentInvocationId } = await import("../invocations.ts")
                  const agentName = context.agentName || context.agentIdentity?.name
                  abortSignal = trackReconcileRun(context.channelState, pullRequestKey, () => agentInvocationId(accepted.run?.runId ?? ownership.deliveryId, agentName))
                  try {
                    const latest = await pullRequestBranchEventsSince(context.channelState, pullRequestKey, accepted.acceptedAt)
                    if (latest.closed || (latest.push && githubPullRequestHeadMoves(options.reconcile) === "cancel")) {
                      releaseReconcileRun(abortSignal)
                      return ignored(latest.closed ? "pull_request_closed" : "head_moved")
                    }
                  }
                  catch (error) {
                    releaseReconcileRun(abortSignal)
                    throw error
                  }
                }
                return { ...invocation, input: { ...invocation.input, ...(abortSignal ? { abortSignal } : {}) }, webhook: ownership }
              },
            },
          }
          return invocation
        }
        let payload = inputPayloadOrBody(input)
        // GitHub only: Forge payloads do not mark the Agent's own pushes as bot pushes.
        const branchEvent = options.reconcile && !services
          ? pullRequestBranchEvent(maybeString(inputGithubFacts(input)?.event) || (isRuntimeRecord(payload?.pull_request) ? "pull_request" : undefined), payload)
          : undefined
        const branchRepository = maybeString(payload?.repository?.full_name)
        const branchNumber = maybeNumber(payload?.number) ?? maybeNumber(payload?.pull_request?.number)
        if (branchEvent && branchRepository && branchNumber) {
          const pullRequestKey = `${branchRepository}#${branchNumber}`
          const recorded = await recordPullRequestBranchEvent(context.channelState, pullRequestKey, branchEvent, maybeString(inputGithubFacts(input)?.deliveryId))
          if (recorded && context.channelState && (branchEvent.kind === "closed" || (branchEvent.kind === "push" && githubPullRequestHeadMoves(options.reconcile) === "cancel"))) {
            await cancelReconcileRuns(context.channelState, pullRequestKey)
          }
        }
        if (payload && pullRequest) {
          const optionsForFilter = pullRequest === true ? {} : pullRequest
          if (!await githubPullRequestMatchesFilter(optionsForFilter, payload, app, context, services)) return optionsForFilter.ignored?.("filtered") || ignored("filtered")
        }
        const activityTarget = githubOpenedPullRequestActivityTarget(input, payload)
        const openedEnabled = !options.reconcile || options.reconcile === true
          || !Array.isArray(options.reconcile.events) || options.reconcile.events.includes("opened")
        if (activity && activityTarget && openedEnabled) {
          const queuedActivity: AgentActivityUpdate = {
            links: [],
            runId: activityTarget.deliveryId || `github:pull_request.opened:${activityTarget.repository}#${activityTarget.issue}`,
            status: "queued",
            tasks: [],
          }
          const agentName = context.agentName || context.agentIdentity?.name
          if (agentName) queuedActivity.agentName = agentName
          const update = Promise.resolve(activity.update({
            ...context,
            activity: queuedActivity,
            target: {
              issue: activityTarget.issue,
              repository: activityTarget.repository,
              ...(activityTarget.installationId ? { installationId: activityTarget.installationId } : {}),
            },
          }))
          context.waitUntil(update.catch(error => console.error(services
            ? agentDiagnostics.AGENT_FORGE_ACTIVITY_FAILED({ cause: error })
            : agentDiagnostics.AGENT_R0367({ message: "[vitehub] GitHub pull request activity initialization failed.", cause: error }))))
          if (!options.reconcile) return ignored("activity_queued")
        }
        if (!pullRequest) return ignored(payload ? "not_command" : "missing_payload")
        const pullRequestInput = isRuntimeRecord(input) ? { ...input, payload } : { payload }
        const reconciled = await githubPullRequestReconcileFromInput(pullRequestInput, options.reconcile, app, context, services, pullRequestTriggers)
        const command = reconciled?.command || githubPullRequestCommandFromInput(pullRequestInput)
        if (reconciled) payload = reconciled.payload
        const automaticCommentOptions = reconciled?.command.command === "/comment" && !reconciled.command.trigger ? githubPullRequestAutomaticCommentOptions(options.reconcile) : undefined
        if (automaticCommentOptions && automaticCommentOptions !== true && payload && !await githubPullRequestMatchesFilter(automaticCommentOptions, payload, app, context, services)) {
          return options.ignored?.("filtered") || ignored("filtered")
        }
        if (!payload && !command) return options.ignored?.("missing_payload") || ignored("missing_payload")
        if (!command) return options.ignored?.("not_command") || ignored("not_command")
        if (!reconciled && declaredInputCommand(context, command.command) === false) return options.ignored?.("not_command") || ignored("not_command")
        const ownership = reconciled && command.deliveryId ? {
          concurrencyGroup: `${command.repository}#${command.issueNumber}`,
          concurrencyLimit: githubPullRequestReconcileConcurrencyLimit(options.reconcile),
          deliveryId: command.deliveryId,
          ...(reconciled.debounce
            ? { debounce: { delayMs: reconciled.debounce.delayMs, key: `${command.repository}#${command.issueNumber}:${reconciled.debounce.key}` } }
            : githubPullRequestReconcileDebounce(options.reconcile, `${command.repository}#${command.issueNumber}`)),
        } : undefined
        let triggerInput: GitHubPullRequestTriggerInput | undefined
        if (command.trigger && !ownership) {
          const result = await runGitHubPullRequestTrigger(context, pullRequestTriggers, { ...command, trigger: command.trigger }, () => githubPullRequestTriggerEvent(pullRequestInput, command, app, context))
          if (isResponse(result)) return result
          triggerInput = result
        }
        // A queued trigger reads the pull request when it runs, not when GitHub delivers the event.
        const metadata = command.trigger && ownership ? {} : await githubPullRequestMetadata(app, context, command, options, payload, services)
        const pullRequestContext = githubPullRequestRunContext(command, {
          ...options,
          threadId: options.threadId || maybeString(payload?.issue?.pull_request?.html_url) || maybeString(payload?.issue?.html_url) || command.pullRequestUrl,
        }, payload, metadata)
        const finishEffects = githubPullRequestCommentFinishEffects(options)
        const run = githubPullRequestRunMetadata(pullRequestContext, context.trigger.channelId)
        if (activity) {
          run.activity = {
            links: [await githubActivitySessionLink(context, run.runId, activityOptions, services)].filter(link => link !== undefined),
            target: {
              issue: command.issueNumber,
              repository: command.repository,
              ...(command.installationId ? { installationId: command.installationId } : {}),
            },
          }
        }
        const commandInput = pullRequestCommandInput(githubPullRequestTriggerRequest(command, triggerInput), pullRequestContext, options.ci)
        const invocation: AgentTriggerRunInvokeResult = {
          ...(finishEffects ? { delivery: { finishEffects } } : {}),
          input: { ...triggerInput, ...commandInput, context: { ...triggerInput?.context, ...commandInput.context } },
          run,
        }
        if (ownership) {
          invocation.webhook = {
            ...ownership,
            rehydrate: () => ({ ...invocation, webhook: ownership }),
          }
        }
        return invocation
      },
    },
    dev: {
      webhooks: [],
      async invoke(context, input): Promise<AgentTriggerInvokeResult> {
        const inputRecord = isRuntimeRecord(input) ? input : {}
        const finishEffects = githubPullRequestCommentFinishEffects(options)
        const existingPullRequest = githubPullRequestRunContextFromInput(input)
        // SAFETY: The dev invocation contract supplies AbortSignal when this control is present.
        const controls = {
          // SAFETY: The dev invocation contract supplies AbortSignal when this control is present.
          ...(inputRecord.abortSignal ? { abortSignal: inputRecord.abortSignal as AbortSignal } : {}),
          ...(typeof inputRecord.timeout === "number" ? { timeout: inputRecord.timeout } : {}),
        }
        if (existingPullRequest) {
          const command = githubCommandFromUnknown(inputRecord.github) || githubCommandFromRunContext(existingPullRequest)
          const lifecycleReplay = existingPullRequest.trigger.event === "pull_request"
          if (command && !lifecycleReplay && declaredInputCommand(context, command.command) === false) {
            return options.ignored?.("not_command") || ignored("not_command")
          }
          return {
            ...(finishEffects ? { delivery: { finishEffects } } : {}),
            input: {
              ...controls,
              context: {
                ...(command ? { github: command } : {}),
                pullRequest: existingPullRequest,
              },
              prompt: command
                ? githubPullRequestDevTaskPrompt(inputRecord, command, existingPullRequest, options.ci)
                : githubPullRequestDevPrompt(inputRecord, existingPullRequest),
            },
            run: githubPullRequestRunMetadata(existingPullRequest, context.trigger.channelId),
          }
        }

        let payload = githubDevPayload(input)
        const pullRequestInput = isRuntimeRecord(input) ? { ...input, payload } : { payload }
        const reconciled = await githubPullRequestReconcileFromInput(pullRequestInput, options.reconcile, app, context, services, pullRequestTriggers)
        const command = reconciled?.command || githubPullRequestCommandFromInput(pullRequestInput)
        if (reconciled) payload = reconciled.payload
        const automaticCommentOptions = reconciled?.command.command === "/comment" && !reconciled.command.trigger ? githubPullRequestAutomaticCommentOptions(options.reconcile) : undefined
        if (automaticCommentOptions && automaticCommentOptions !== true && payload && !await githubPullRequestMatchesFilter(automaticCommentOptions, payload, app, context, services)) {
          return options.ignored?.("filtered") || ignored("filtered")
        }
        if (!payload && !command) return options.ignored?.("missing_payload") || ignored("missing_payload")
        if (!command) return options.ignored?.("not_command") || ignored("not_command")
        if (!reconciled && declaredInputCommand(context, command.command) === false) return options.ignored?.("not_command") || ignored("not_command")
        let triggerInput: GitHubPullRequestTriggerInput | undefined
        if (command.trigger) {
          const result = await runGitHubPullRequestTrigger(context, pullRequestTriggers, { ...command, trigger: command.trigger }, () => githubPullRequestTriggerEvent(pullRequestInput, command, app, context))
          if (isResponse(result)) return result
          triggerInput = result
        }
        const metadata = await githubPullRequestMetadata(app, context, command, options, payload, services)
        const pullRequest = githubPullRequestRunContext(command, {
          ...options,
          threadId: options.threadId || maybeString(payload?.issue?.pull_request?.html_url) || maybeString(payload?.issue?.html_url) || command.pullRequestUrl,
        }, payload, metadata)
        const request = githubPullRequestTriggerRequest(command, triggerInput)
        return {
          ...(finishEffects ? { delivery: { finishEffects } } : {}),
          input: {
            ...triggerInput,
            ...controls,
            context: {
              ...triggerInput?.context,
              github: command,
              pullRequest,
            },
            prompt: githubPullRequestTaskPrompt({
              ...request,
              body: maybeString(inputRecord.prompt) || request.body,
            }, pullRequest, options.ci),
          },
          run: githubPullRequestRunMetadata(pullRequest, context.trigger.channelId),
        }
      },
    },
  }
}

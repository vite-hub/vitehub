/*
 * The `github()`, `gitlab()`, and `forgejo()` Channel factories.
 * Owns: the overloads of each factory, in their public order, and the shared forge Channel that GitLab and Forgejo use.
 * Invariants: the overload order is the public contract, because TypeScript picks the first overload that matches. Each
 * factory returns a Channel from `channelAdapter()` with the triggers, effects, activity, and capabilities of its forge.
 * Does not: hold the logic of a trigger, effect, or comment. It composes the other forge modules.
 */
import { invariant } from "@vite-hub/internal/invariant"
import { resolveRuntimeValue } from "@vite-hub/runtime/internal/context"
import { randomUUID } from "node:crypto"
import { agentDiagnostics } from "../agent-diagnostics.ts"
import { channelEnvValue } from "../channel-env.ts"
import { channelDeliveryHandlers } from "../internal/channel-delivery-handlers.ts"
import { withAgentChannelSyncDefinition } from "../internal/channel-sync.ts"
import { forgeAccessKey, sameGitHubHost, type ForgeAccess } from "../internal/forge-access.ts"
import { createForgeChannelSyncProvider } from "../internal/forge-channel-sync.ts"
import { forgeChannelFetch, forgeDeliveryEffects, type ForgeTarget } from "../internal/forge-channel.ts"
import { forgeIngest, forgeWebhookInput } from "../internal/forge-events.ts"
import { loadForge } from "../internal/forge-module.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type {
  AgentCallbackContext,
  AgentCapabilityDefinition,
  AgentChannelDefinition,
  AgentChannelDefinitionOf,
  AgentChannelDeliveryEffects,
  AgentChannelMessageDefinition,
  AgentChannelMessageMethods,
  AgentChannelWebhookRegistrationDefinition,
  AgentRuntimeConfig,
  AgentTriggerRunInvokeResult,
} from "../types.ts"
import { channelAdapter } from "./channel-adapter.ts"
import { githubActivitySessionLink, githubAgentActivity } from "./github-activity.ts"
import {
  githubAppInstallationAccess,
  githubAppOptions,
  githubPullRequestAccess,
  githubWebhookDefaults,
  resolveGithubAppOption,
} from "./github-app.ts"
import {
  githubPullRequestEffects,
  githubPullRequestSkillCapability,
  githubPullRequestWorkspaceCapability,
} from "./github-effects.ts"
import { forgeCommandForTrigger, githubCommandFromUnknown, githubPullRequestWorkspacePolicy } from "./github-input.ts"
import {
  githubPullRequestRunContextFromUnknown,
  githubPullRequestTriggerOptionsOf,
  type ForgeChannelOptions,
  type ForgeChannelServices,
  type ForgejoChannelOptions,
  type GitHubChannelOptions,
  type GitHubPullRequestCommentEventOptions,
  type GitHubPullRequestRunContext,
  type GitHubPullRequestTriggerOptions,
  type PullRequestOptions,
  type PullRequestTrigger,
} from "./github-options.ts"
import { githubPullRequestTaskPrompt } from "./github-pull-request.ts"
import { githubEventTriggers, githubPullRequestServerTrigger } from "./github-triggers.ts"
import { cleanSecret, maybeString } from "./values.ts"

export function github<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: GitHubChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods>, pullRequest: true | (GitHubPullRequestCommentEventOptions<TRuntimeConfig> & { workspace?: true | { mount?: string } }) }): AgentChannelDefinitionOf<TRuntimeConfig, "github", TData, TMethods> & { capabilities: readonly [AgentCapabilityDefinition<TRuntimeConfig> & { workspace: NonNullable<AgentCapabilityDefinition<TRuntimeConfig>["workspace"]> }, ...AgentCapabilityDefinition<TRuntimeConfig>[]] }
export function github<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: GitHubChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { pullRequest: true | (GitHubPullRequestCommentEventOptions<TRuntimeConfig> & { workspace?: true | { mount?: string } }) }): AgentChannelDefinitionOf<TRuntimeConfig, "github", TData, TMethods> & { capabilities: readonly [AgentCapabilityDefinition<TRuntimeConfig> & { workspace: NonNullable<AgentCapabilityDefinition<TRuntimeConfig>["workspace"]> }, ...AgentCapabilityDefinition<TRuntimeConfig>[]] }
export function github<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: GitHubChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): AgentChannelDefinitionOf<TRuntimeConfig, "github", TData, TMethods>
export function github<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: GitHubChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>): AgentChannelDefinitionOf<TRuntimeConfig, "github", TData, TMethods>
export function github<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: GitHubChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> = {}): AgentChannelDefinitionOf<TRuntimeConfig, "github", TData, TMethods> {
  const { activity, app: appOptions, pullRequest, ...channelOptions } = options
  const pullRequestTriggers: Record<string, GitHubPullRequestTriggerOptions<TRuntimeConfig>> = {}
  for (const [name, trigger] of Object.entries(options.triggers || {})) {
    const triggerOptions = githubPullRequestTriggerOptionsOf<TRuntimeConfig>(trigger)
    if (triggerOptions) pullRequestTriggers[name] = triggerOptions
  }
  if (Object.keys(pullRequestTriggers).length && !pullRequest) {
    throw agentDiagnostics.AGENT_GITHUB_PULL_REQUEST_TRIGGER_DISABLED({ trigger: Object.keys(pullRequestTriggers)[0]! })
  }
  const activityDefinition = activity ? githubAgentActivity(appOptions, "lifecycle") : undefined
  const openedActivityDefinition = activity ? githubAgentActivity(appOptions, "initialize") : undefined
  const app = githubAppOptions(appOptions)
  const pullRequestOptions = pullRequest === true ? {} : pullRequest || {}
  const workspace = pullRequest ? githubPullRequestWorkspacePolicy(pullRequestOptions) : undefined
  const workspaceCapability = githubPullRequestWorkspaceCapability(workspace, appOptions)
  const skillCapability = githubPullRequestSkillCapability<TRuntimeConfig>(workspace)
  const appEffects: AgentChannelDeliveryEffects<TRuntimeConfig> | undefined = appOptions
    ? githubPullRequestEffects<TRuntimeConfig>({
        apiBaseUrl: app?.apiBaseUrl,
        artifacts: app?.artifacts,
        fetch: app?.fetch,
        statusContext: app?.statusContext,
        token: async context => (await githubAppInstallationAccess(appOptions, context)).token,
        userAgent: app?.userAgent,
      })
    : undefined
  const channel = channelAdapter("github", {
    ...channelOptions,
    activity: activityDefinition,
    capabilities: [
      ...(workspaceCapability ? [workspaceCapability] : []),
      ...(skillCapability ? [skillCapability] : []),
      ...channelOptions.capabilities || [],
    ],
    ...(appEffects ? { [channelDeliveryHandlers]: appEffects } : {}),
    messages: false,
    triggers: {
      ...githubEventTriggers(pullRequest, appOptions, openedActivityDefinition, activity && activity !== true ? activity : undefined, undefined, pullRequestTriggers),
      ...options.triggers,
      ...Object.fromEntries(Object.entries(pullRequestTriggers).map(([name, trigger]) => [
        name,
        githubPullRequestServerTrigger(name, trigger, pullRequestOptions, appOptions, activity ? activity === true ? {} : activity : undefined),
      ])),
    },
    webhooks: githubWebhookDefaults(options.webhooks, appOptions),
  })
  if (appOptions) {
    // The Agent's git transport, pull request checkout, Driver, and forge() Capability use the App token.
    const access: ForgeAccess = async (context, scope) => {
      if (Object.hasOwn(scope, "baseUrl") && !sameGitHubHost(scope.baseUrl, app?.apiBaseUrl)) return undefined
      // SAFETY: the Agent passes the callback context of its own runtime configuration.
      const access = await githubPullRequestAccess(appOptions, context as AgentCallbackContext<TRuntimeConfig>, undefined, scope.repository, scope.signal, scope.minLifetime)
      if (!access) return undefined
      const identity = "identity" in access ? access.identity : await resolveGithubAppOption(app?.identity, context as AgentCallbackContext<TRuntimeConfig>)
      return {
        token: access.token,
        baseUrl: app?.apiBaseUrl,
        ...(identity?.login ? { identity: { login: identity.login, ...(identity.email ? { email: identity.email } : {}) } } : {}),
      }
    }
    Object.defineProperty(channel, forgeAccessKey, { enumerable: true, value: access })
  }
  return channel
}

function forgeEventName(event: GitHubPullRequestRunContext["trigger"]["event"]): GitHubPullRequestRunContext["trigger"]["event"] {
  return event === "issue_comment" ? "comment" : event === "pull_request_review" ? "review" : event === "pull_request_review_comment" ? "review_comment" : event
}

function forgePullRequestOptions(options: PullRequestOptions): GitHubPullRequestCommentEventOptions {
  const reconcile = options.reconcile
  const events = (values: PullRequestTrigger["events"] | undefined) => values?.map(event => event === "comment" ? "issue_comment" : event === "review" ? "pull_request_review" : "pull_request_review_comment")
  if (!reconcile || reconcile === true) return { ...options, workspace: false, reconcile }
  const { comments, ...rest } = reconcile
  const mapped: Exclude<NonNullable<GitHubPullRequestCommentEventOptions["reconcile"]>, boolean> = {
    ...rest, triggers: reconcile.triggers?.map(trigger => ({ ...trigger, events: events(trigger.events)! })),
  }
  if (comments !== undefined) mapped.comments = comments === true || comments === false ? comments : { ...comments, events: events(comments.events) }
  return { ...options, workspace: false, reconcile: mapped }
}

function forgeChannelSetting<TRuntimeConfig extends AgentRuntimeConfig>(
  kind: "gitlab" | "forgejo",
  options: Pick<ForgeChannelOptions<TRuntimeConfig>, "baseUrl" | "token" | "webhookSecret">,
) {
  const settingsKey = `vitehub:forge:${kind}:${randomUUID()}`
  return async (field: "baseUrl" | "token" | "webhookSecret", context: AgentCallbackContext<TRuntimeConfig>) =>
    await context.memo(`${settingsKey}:${field}`, async () => cleanSecret(options[field] === undefined ? await channelEnvValue(kind, field, context) : await resolveRuntimeValue(options[field], context)))
}

function forgeChannel<TRuntimeConfig extends AgentRuntimeConfig, TData, TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem, TKind extends "gitlab" | "forgejo">(
  kind: TKind,
  options: ForgeChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>,
): AgentChannelDefinitionOf<TRuntimeConfig, TKind, TData, TMethods> {
  const { activity, baseUrl: _baseUrl, token: _token, webhookSecret: _secret, statusContext, sync, pullRequest: pullRequestInput, ...channelOptions } = options
  const setting = forgeChannelSetting(kind, options)
  const services: ForgeChannelServices<TRuntimeConfig> = {
    kind,
    provider: async (context, fetcher) => await (await loadForge()).forgeProvider({ forge: kind, baseUrl: await setting("baseUrl", context), token: await setting("token", context), fetch: forgeChannelFetch(fetcher || globalThis.fetch) }),
  }
  const secret = async (context: AgentCallbackContext<TRuntimeConfig>) => {
    const value = await setting("webhookSecret", context)
    if (!value) throw agentDiagnostics.AGENT_FORGE_WEBHOOK_SECRET_MISSING({ kind })
    return value
  }
  const activityDefinition = activity ? githubAgentActivity(undefined, "lifecycle", services) : undefined
  const openedActivity = activity ? githubAgentActivity(undefined, "initialize", services) : undefined
  const pullOptions = forgePullRequestOptions(pullRequestInput === true || !pullRequestInput ? {} : pullRequestInput)
  const sharedTriggers = githubEventTriggers(pullRequestInput ? pullOptions : false, undefined, openedActivity,
    activity && activity !== true ? activity : undefined, services)
  const triggers: NonNullable<AgentChannelDefinition<TRuntimeConfig>["triggers"]> = {}
  for (const [name, trigger] of Object.entries(sharedTriggers || {})) {
    triggers[name] = {
      ...trigger,
      async invoke(context, input) {
        const provider = await services.provider(context)
        const raw = isRuntimeRecord(input) ? input : {}
        const request = isRuntimeRecord(raw.request) ? raw.request : {}
        const headers = isRuntimeRecord(request.headers) ? Object.fromEntries(Object.entries(request.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {}
        const normalized = name === "webhook" && !context.queuedInvocation
          ? await forgeWebhookInput(provider, { headers, body: maybeString(raw.body) || JSON.stringify(raw.payload), secret: await secret(context) }) : input
        const result = await trigger.invoke(context, normalized)
        if (result instanceof Response) return result
        const value = githubPullRequestRunContextFromUnknown(result.input?.context?.pullRequest)
        const command = githubCommandFromUnknown(result.input?.context?.github || forgeCommandForTrigger(result.input?.context?.forge || result.input?.context?.codeHost))
        if (!value || !command) return result
        const parts = command.repository.split("/")
        command.repo = parts.pop()!
        command.owner = parts.join("/")
        const neutral: GitHubPullRequestRunContext = {
          ...value, forge: { kind, instance: provider.instance },
          repository: { fullName: command.repository, name: command.repo, owner: command.owner },
          pullRequest: { ...value.pullRequest, source: { checkout: false, mount: command.repo, ref: value.pullRequest.head?.ref || "", repo: command.repository } },
          trigger: { ...value.trigger, event: forgeEventName(value.trigger.event) },
          run: { ...value.run, origin: pullOptions.origin || `${kind}-pull-request${command.event === "pull_request" ? "" : "-comment"}` },
        }
        const { github: _github, ...contextValues } = result.input?.context || {}
        const run: NonNullable<AgentTriggerRunInvokeResult["run"]> = {
          ...result.run, ...neutral.run,
          annotations: { [`${kind}.pullRequest`]: neutral.pullRequest.number, [`${kind}.repository`]: command.repository },
        }
        if (activityDefinition) {
          const link = await githubActivitySessionLink(context, neutral.run.runId!, activity && activity !== true ? activity : undefined, services)
          run.activity = { links: link ? [link] : [], target: { repository: command.repository, issue: command.issueNumber } }
        }
        const invocation: AgentTriggerRunInvokeResult = {
          ...result,
          input: { ...result.input, context: { ...contextValues, forge: { ...command, event: forgeEventName(command.event) }, pullRequest: neutral }, prompt: githubPullRequestTaskPrompt(command, neutral, pullOptions.ci) },
          message: neutral,
          run,
        }
        if (result.webhook && (result.webhook.concurrencyLimit !== undefined || result.webhook.serialize !== undefined)) {
          const ownership = { ...result.webhook, rehydrate: undefined }
          invocation.webhook = { ...ownership, rehydrate: () => ({ ...invocation, webhook: ownership }) }
        }
        return invocation
      },
    }
  }
  const channel = channelAdapter(kind, {
    ...channelOptions,
    activity: activityDefinition,
    messages: false,
    [channelDeliveryHandlers]: forgeDeliveryEffects({
      provider: services.provider,
      target: context => {
        const value = githubPullRequestRunContextFromUnknown(context.input.context?.pullRequest)
        if (!value) return
        const target: ForgeTarget = { forge: kind, instance: value.forge?.instance || "", repository: value.repository.fullName, number: value.pullRequest.number }
        if (value.trigger.event === "comment" || value.trigger.event === "review_comment") target.commentId = value.trigger.comment.id
        return target
      },
      statusContext: statusContext || "ViteHub Agent", reactions: "content",
    }),
    triggers: { ...triggers, ...channelOptions.triggers },
    webhooks: forgeWebhookRegistrations(channelOptions.webhooks, {
      secret,
      signature: {
        async verify({ context, rawBody, request, secret: verifiedSecret }) {
          invariant(context, "the webhook route passes a runtime context to Forge signature verification")
          const provider = await services.provider(context)
          await forgeIngest(provider, { headers: request.headers, body: rawBody, secret: verifiedSecret })
          return true
        },
      },
    }),
  })
  if (channelOptions.webhooks === false) return channel
  return withAgentChannelSyncDefinition<TRuntimeConfig, typeof channel>(channel, {
    provider: kind,
    async resolve(context) {
      const [baseUrl, token, webhookSecret] = sync ? await Promise.all([
        setting("baseUrl", context), setting("token", context), setting("webhookSecret", context),
      ]) : []
      return createForgeChannelSyncProvider({
        forge: kind, baseUrl, token, webhookSecret, repositories: sync?.repositories,
        pullRequest: pullRequestInput, activity: Boolean(activity),
      })
    },
  })
}

function forgeWebhookRegistrations<TRuntimeConfig extends AgentRuntimeConfig>(
  webhooks: AgentChannelDefinition<TRuntimeConfig>["webhooks"],
  verification: Pick<AgentChannelWebhookRegistrationDefinition<TRuntimeConfig>, "secret" | "signature">,
): AgentChannelDefinition<TRuntimeConfig>["webhooks"] {
  if (webhooks === false) return false
  if (webhooks === undefined || webhooks === true) return verification
  const apply = (webhook: AgentChannelWebhookRegistrationDefinition<TRuntimeConfig>) => ({ ...webhook, ...verification })
  return Array.isArray(webhooks) ? webhooks.map(apply) : apply(webhooks)
}

export function gitlab<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: ForgeChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): AgentChannelDefinitionOf<TRuntimeConfig, "gitlab", TData, TMethods>
export function gitlab<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: ForgeChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>): AgentChannelDefinitionOf<TRuntimeConfig, "gitlab", TData, TMethods>
export function gitlab<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: ForgeChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> = {}): AgentChannelDefinitionOf<TRuntimeConfig, "gitlab", TData, TMethods> {
  return forgeChannel("gitlab", options)
}

export function forgejo<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: ForgejoChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): AgentChannelDefinitionOf<TRuntimeConfig, "forgejo", TData, TMethods>
export function forgejo<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: ForgejoChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem>): AgentChannelDefinitionOf<TRuntimeConfig, "forgejo", TData, TMethods>
export function forgejo<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: ForgejoChannelOptions<TRuntimeConfig, TData, TMethods, THistoryItem> = {}): AgentChannelDefinitionOf<TRuntimeConfig, "forgejo", TData, TMethods> {
  return forgeChannel("forgejo", options)
}

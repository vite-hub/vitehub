/*
 * Maps the `github()`, `gitlab()`, and `forgejo()` Channels from `@vite-hub/channels/adapters` to Agent Channels.
 * Owns: the GitHub Channel builder and the shared forge Channel that GitLab and Forgejo use.
 * Invariants: each Channels value maps to one Agent Channel from `channelAdapter()` with the triggers, effects, activity,
 * and capabilities of its forge. Runtime trigger, effect, and sync modules load lazily on first async invocation.
 * Does not: hold the logic of a trigger, effect, or comment. It composes the other forge modules.
 */
import { invariant } from "@vite-hub/internal/invariant"
import { resolveRuntimeValue } from "@vite-hub/runtime/internal/context"
import { randomUUID } from "node:crypto"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import { channelEnvValue } from "@vite-hub/channels/server"
import {
  defineCapability,
  trustGitHubPullRequestWorkspaceCapability,
  workspaceMaterializationPathsSymbol,
  workspacePersistencePathsSymbol,
} from "../capability-runtime.ts"
import { channelDeliveryHandlers } from "../internal/channel-delivery-handlers.ts"
import { cleanSecret, getForgeChannelConfig, maybeString, withChannelSyncDefinition } from "@vite-hub/channels/server/internal"
import { loadForge } from "../internal/forge-module.ts"
import { forgeAccessKey, sameGitHubHost, type ForgeAccess } from "../internal/forge-access-key.ts"
import type { ForgeTarget } from "../internal/forge-channel.ts"
import { mergeConflictSkillContent, mergeConflictSkillPath } from "../internal/merge-conflict-skill.ts"
import { isRuntimeRecord } from "../internal/runtime-type.ts"
import type {
  AgentCallbackContext,
  AgentCapabilityDefinition,
  AgentChannelActivityDefinition,
  AgentChannelDefinition,
  AgentChannelTriggerDefinition,
  AgentChannelDeliveryEffects,
  AgentChannelWebhookRegistrationDefinition,
  AgentRuntimeConfig,
  AgentTriggerRunInvokeResult,
} from "../types.ts"
import { channelAdapter } from "./channel-adapter.ts"
import {
  githubAppInstallationAccess,
  githubAppOptions,
  githubPullRequestAccess,
  githubWebhookDefaults,
  resolveGithubAppOption,
} from "./github-app.ts"
import {
  githubPullRequestRunContextFromUnknown,
  githubPullRequestTriggerKey,
  githubPullRequestTriggerOptionsOf,
  githubPullRequestWorkspacePolicy,
  type ForgeAgentChannelOptions,
  type ForgeChannelServices,
  type GitHubAgentChannelOptions,
  type GitHubAppOptions,
  type GitHubPullRequestCommentEventOptions,
  type GitHubPullRequestRunContext,
  type GitHubPullRequestTriggerOptions,
  type GitHubPullRequestWorkspacePolicy,
  type PullRequestOptions,
  type PullRequestTrigger,
} from "./github-options.ts"

type ForgeHandlers = typeof import("./github-triggers.ts")

function lazyForgeHandlers<T>(create: (handlers: ForgeHandlers) => T) {
  let instance: T | undefined
  return async () => {
    if (instance) return instance
    const handlers = await import("./github-triggers.ts")
    return instance ??= create(handlers)
  }
}

function lazyDeliveryEffects<TRuntimeConfig extends AgentRuntimeConfig>(
  load: () => Promise<AgentChannelDeliveryEffects<TRuntimeConfig>>,
): AgentChannelDeliveryEffects<TRuntimeConfig> {
  let instance: Promise<AgentChannelDeliveryEffects<TRuntimeConfig>> | undefined
  const resolve = () => instance ??= load().catch((error: unknown) => {
    instance = undefined
    throw error
  })
  const run = async (
    kind: "reaction" | "reply" | "review" | "status" | "update",
    context: Parameters<Extract<NonNullable<AgentChannelDeliveryEffects<TRuntimeConfig>["reply"]>, (...args: never[]) => unknown>>[0],
  ) => {
    const handler = (await resolve())[kind]
    if (!handler) return
    if (typeof handler === "function") return await handler(context)
    for (const entry of handler) await entry(context)
  }
  return {
    reaction: async context => await run("reaction", context),
    reply: async context => await run("reply", context),
    review: async context => await run("review", context),
    status: async context => await run("status", context),
    update: async context => await run("update", context),
  }
}

function lazyGitHubPullRequestWorkspaceCapability<TRuntimeConfig extends AgentRuntimeConfig>(
  workspace: GitHubPullRequestWorkspacePolicy | undefined,
  app: true | GitHubAppOptions<TRuntimeConfig> | undefined,
): AgentCapabilityDefinition<TRuntimeConfig> | undefined {
  if (!workspace?.enabled) return
  const capability = defineCapability({
    id: "github-pull-request-workspace",
    async workspace(context) {
      const { resolveGitHubPullRequestWorkspaceSources } = await import("./github-effects.ts")
      return await resolveGitHubPullRequestWorkspaceSources(workspace, app, context)
    },
  })
  return trustGitHubPullRequestWorkspaceCapability(Object.freeze(capability))
}

// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The Channel's Agent runs this Capability, so the Channel's runtime configuration types it. It reads no runtime configuration.
function lazyGitHubPullRequestSkillCapability<TRuntimeConfig extends AgentRuntimeConfig>(
  workspace: GitHubPullRequestWorkspacePolicy | undefined,
): AgentCapabilityDefinition<TRuntimeConfig> | undefined {
  if (!workspace?.enabled) return
  return Object.assign(defineCapability({
    id: "github-pull-request-skills",
    workspace: {
      sources: {
        "skill.mergeConflicts": {
          content: mergeConflictSkillContent,
          mediaType: "text/markdown",
          workspacePath: mergeConflictSkillPath,
        },
      },
    },
  }), {
    [workspaceMaterializationPathsSymbol]: [mergeConflictSkillPath],
    [workspacePersistencePathsSymbol]: [mergeConflictSkillPath],
  })
}

function githubAgentActivity(...args: Parameters<ForgeHandlers["githubAgentActivity"]>): AgentChannelActivityDefinition {
  const load = lazyForgeHandlers(handlers => handlers.githubAgentActivity(...args))
  return { update: async context => (await load()).update(context) }
}

function githubEventTriggers(...args: Parameters<ForgeHandlers["githubEventTriggers"]>): ReturnType<ForgeHandlers["githubEventTriggers"]> | undefined {
  const [pullRequest, , activity] = args
  if (!pullRequest && !activity) return undefined
  const load = lazyForgeHandlers(handlers => handlers.githubEventTriggers(...args))
  return {
    webhook: { invoke: async (context, input) => (await load()).webhook.invoke(context, input) },
    dev: { webhooks: [], invoke: async (context, input) => (await load()).dev.invoke(context, input) },
  }
}

function githubPullRequestServerTrigger(...args: Parameters<ForgeHandlers["githubPullRequestServerTrigger"]>): AgentChannelTriggerDefinition & { [githubPullRequestTriggerKey]: GitHubPullRequestTriggerOptions<AgentRuntimeConfig> } {
  const load = lazyForgeHandlers(handlers => handlers.githubPullRequestServerTrigger(...args))
  const [, trigger] = args
  return {
    webhooks: [],
    [githubPullRequestTriggerKey]: trigger,
    invoke: async (context, input) => (await load()).invoke(context, input),
    prepare: async (context, accepted) => (await load()).prepare(context, accepted),
  }
}

function agentGitHubChannel(options: GitHubAgentChannelOptions): AgentChannelDefinition {
  const { activity, app: appOptions, pullRequest, ...channelOptions } = options
  const pullRequestTriggers: Record<string, GitHubPullRequestTriggerOptions<AgentRuntimeConfig>> = {}
  for (const [name, trigger] of Object.entries(options.triggers || {})) {
    const triggerOptions = githubPullRequestTriggerOptionsOf<AgentRuntimeConfig>(trigger)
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
  const workspaceCapability = lazyGitHubPullRequestWorkspaceCapability(workspace, appOptions)
  const skillCapability = lazyGitHubPullRequestSkillCapability<AgentRuntimeConfig>(workspace)
  const appEffects: AgentChannelDeliveryEffects<AgentRuntimeConfig> | undefined = appOptions
    ? lazyDeliveryEffects(async () => {
        const { githubPullRequestEffects } = await import("./github-effects.ts")
        return githubPullRequestEffects<AgentRuntimeConfig>({
          apiBaseUrl: app?.apiBaseUrl,
          artifacts: app?.artifacts,
          fetch: app?.fetch,
          statusContext: app?.statusContext,
          token: async context => (await githubAppInstallationAccess(appOptions, context)).token,
          userAgent: app?.userAgent,
        })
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
    const access: ForgeAccess = async (context, scope) => {
      if (Object.hasOwn(scope, "baseUrl") && !sameGitHubHost(scope.baseUrl, app?.apiBaseUrl)) return undefined
      // SAFETY: the Agent passes the callback context of its own runtime configuration.
      const callbackContext = context as AgentCallbackContext<AgentRuntimeConfig>
      const resolvedAccess = await githubPullRequestAccess(appOptions, callbackContext, undefined, scope.repository, scope.signal, scope.minLifetime)
      if (!resolvedAccess) return undefined
      const identity = "identity" in resolvedAccess ? resolvedAccess.identity : await resolveGithubAppOption(app?.identity, callbackContext)
      return {
        token: resolvedAccess.token,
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
  options: Pick<ForgeAgentChannelOptions<TRuntimeConfig>, "baseUrl" | "token" | "webhookSecret">,
) {
  const settingsKey = `vitehub:forge:${kind}:${randomUUID()}`
  return async (field: "baseUrl" | "token" | "webhookSecret", context: AgentCallbackContext<TRuntimeConfig>) =>
    await context.memo(`${settingsKey}:${field}`, async () => cleanSecret(options[field] === undefined ? await channelEnvValue(kind, field, context) : await resolveRuntimeValue(options[field], context)))
}

function forgeChannel(kind: "gitlab" | "forgejo", options: ForgeAgentChannelOptions): AgentChannelDefinition {
  const { activity, baseUrl: _baseUrl, token: _token, webhookSecret: _secret, statusContext, sync, pullRequest: pullRequestInput, ...channelOptions } = options
  const setting = forgeChannelSetting(kind, options)
  const services: ForgeChannelServices<AgentRuntimeConfig> = {
    kind,
    provider: async (context, fetcher) => {
      const [{ forgeProvider }, { forgeChannelFetch }] = await Promise.all([
        loadForge(),
        import("../internal/forge-channel.ts"),
      ])
      return await forgeProvider({ forge: kind, baseUrl: await setting("baseUrl", context), token: await setting("token", context), fetch: forgeChannelFetch(fetcher || globalThis.fetch) })
    },
  }
  const secret = async (context: AgentCallbackContext<AgentRuntimeConfig>) => {
    const value = await setting("webhookSecret", context)
    if (!value) throw agentDiagnostics.AGENT_FORGE_WEBHOOK_SECRET_MISSING({ kind })
    return value
  }
  const activityDefinition = activity ? githubAgentActivity(undefined, "lifecycle", services) : undefined
  const openedActivity = activity ? githubAgentActivity(undefined, "initialize", services) : undefined
  const pullOptions = forgePullRequestOptions(pullRequestInput === true || !pullRequestInput ? {} : pullRequestInput)
  const sharedTriggers = githubEventTriggers(pullRequestInput ? pullOptions : false, undefined, openedActivity,
    activity && activity !== true ? activity : undefined, services)
  const triggers: NonNullable<AgentChannelDefinition<AgentRuntimeConfig>["triggers"]> = {}
  for (const [name, trigger] of Object.entries(sharedTriggers || {})) {
    triggers[name] = {
      ...trigger,
      async invoke(context, input) {
        const provider = await services.provider(context)
        const raw = isRuntimeRecord(input) ? input : {}
        const request = isRuntimeRecord(raw.request) ? raw.request : {}
        const headers = isRuntimeRecord(request.headers) ? Object.fromEntries(Object.entries(request.headers).filter((entry): entry is [string, string] => typeof entry[1] === "string")) : {}
        const normalized = name === "webhook" && !context.queuedInvocation
          ? await (await import("../internal/forge-events.ts")).forgeWebhookInput(provider, { headers, body: maybeString(raw.body) || JSON.stringify(raw.payload), secret: await secret(context) })
          : input
        const result = await trigger.invoke(context, normalized)
        if (result instanceof Response) return result
        const { forgeCommandForTrigger, githubCommandFromUnknown } = await import("./github-input.ts")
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
        const { githubActivitySessionLink, githubPullRequestTaskPrompt } = await import("./github-triggers.ts")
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
    [channelDeliveryHandlers]: lazyDeliveryEffects(async () => {
      const { forgeDeliveryEffects } = await import("../internal/forge-channel.ts")
      return forgeDeliveryEffects({
        provider: services.provider,
        target: context => {
          const value = githubPullRequestRunContextFromUnknown(context.input.context?.pullRequest)
          if (!value) return
          const target: ForgeTarget = { forge: kind, instance: value.forge?.instance || "", repository: value.repository.fullName, number: value.pullRequest.number }
          if (value.trigger.event === "comment" || value.trigger.event === "review_comment") target.commentId = value.trigger.comment.id
          return target
        },
        statusContext: statusContext || "ViteHub Agent",
        reactions: "content",
      })
    }),
    triggers: { ...triggers, ...channelOptions.triggers },
    webhooks: forgeWebhookRegistrations(channelOptions.webhooks, {
      secret,
      signature: {
        async verify({ context, rawBody, request, secret: verifiedSecret }) {
          invariant(context, "the webhook route passes a runtime context to Forge signature verification")
          const [provider, { forgeIngest }] = await Promise.all([
            services.provider(context),
            import("../internal/forge-events.ts"),
          ])
          await forgeIngest(provider, { headers: request.headers, body: rawBody, secret: verifiedSecret })
          return true
        },
      },
    }),
  })
  if (channelOptions.webhooks === false) return channel
  return withChannelSyncDefinition<typeof channel, AgentCallbackContext<AgentRuntimeConfig>>(channel, {
    provider: kind,
    async resolve(context) {
      const [[baseUrl, token, webhookSecret], { createForgeChannelSyncProvider }] = await Promise.all([
        sync
          ? Promise.all([setting("baseUrl", context), setting("token", context), setting("webhookSecret", context)])
          : Promise.resolve<[undefined, undefined, undefined]>([undefined, undefined, undefined]),
        import("@vite-hub/channels/server/internal/sync"),
      ])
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

const agentForgeChannels = new WeakMap<object, AgentChannelDefinition>()

/**
 * Turns a Channel from `github()`, `gitlab()` or `forgejo()` in `vite-hub/channels/adapters` into an Agent Channel,
 * once per value. Other values return `undefined`.
 */
export function agentForgeChannel(value: unknown): AgentChannelDefinition | undefined {
  const config = getForgeChannelConfig(value)
  if (!config || typeof value !== "object" || value === null) return undefined
  const known = agentForgeChannels.get(value)
  if (known) return known
  const channel = config.kind === "github" ? agentGitHubChannel(config.options) : forgeChannel(config.kind, config.options)
  agentForgeChannels.set(value, channel)
  return channel
}

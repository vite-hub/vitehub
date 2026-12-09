import "./channel-extensions.ts"
export { messageChannelReplyBody, messageChannelDeliveredReplyBody } from "./internal/message-channel-delivery-body.ts"
export { matchesGitHubPullRequestFilter } from './internal/github-pull-request-filter.ts'
export { channelMessageContextKey } from "./internal/channel-delivery-handlers.ts"
import { createHash } from "node:crypto"
import type { ForgeKind } from "./internal/forge-kind.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import type {
  AgentChannelDefinition,
  AgentChannelTriggerContext,
  AgentChannelTriggerDefinition,
  AgentChannelDefinitionOf,
  AgentChannelMessageDefinition,
  AgentChannelMessageMethods,
  AgentChannelWebhookRegistrationDefinition,
  AgentTriggerTask,
  AgentRuntimeConfig,
  AgentWebhookSecret,
} from "./types.ts"
import { withChannelWebhookEvent } from "./internal/channel-webhook-events.ts"
import { agentChannelDeliveryMode, channelHandlerTriggerName } from "./internal/channel-delivery-handlers.ts"
import { runChannelHandler, withChatChannelHandlers } from "./internal/chat-channel-handlers.ts"
import { withAgentChannelHistoryDefinition } from "./internal/channel-history.ts"
import { defineMessageChannelInstructions } from "./internal/channels.ts"
import type { AgentChannelChatRouteBody } from "./server.ts"
import { agentDiagnostics } from "./agent-diagnostics.ts"
import type { ChannelAdapter, ChannelDefinition, ChannelEvent, ChannelHandler, WebhookChannelAdapter } from "@vite-hub/channels"
import { ignored } from "@vite-hub/channels"
import { getChatChannelDefaults } from "@vite-hub/channels/server/internal"
import { parseDuration } from "@vite-hub/runtime"

import { assertWebhookRegistrationNames, channelAdapter, type AgentChannelOptions } from "./channels/channel-adapter.ts"
import { customTitleEffectChannels } from "./channels/message-delivery.ts"
export { channelHasCustomTitleEffect, messageChannelSupportsTitleEffect } from "./channels/message-delivery.ts"
export { channelAdapter, defineChannelTrigger } from "./channels/channel-adapter.ts"
export type { AgentChannelOptions } from "./channels/channel-adapter.ts"
export { githubPullRequestTrigger, pullRequest } from "./channels/github-options.ts"
export type {
  ForgeChannelOptions,
  ForgejoChannelOptions,
  GitHubAppIdentity,
  GitHubAppOptions,
  GitHubChannelActivityOptions,
  GitHubChannelOptions,
  GitHubIssueCommentPayload,
  GitHubPullRequestCommand,
  GitHubPullRequestCommentEventOptions,
  GitHubPullRequestCommentMetadata,
  GitHubPullRequestContext,
  GitHubPullRequestFileMetadata,
  GitHubPullRequestFilter,
  GitHubPullRequestFilterContext,
  GitHubPullRequestFilterRules,
  GitHubPullRequestMetadata,
  GitHubPullRequestReadInvocation,
  GitHubPullRequestRefMetadata,
  GitHubPullRequestRunContext,
  GitHubPullRequestTrigger,
  GitHubPullRequestTriggerDefinition,
  GitHubPullRequestTriggerEvent,
  GitHubPullRequestTriggerEventName,
  GitHubPullRequestTriggerInput,
  GitHubPullRequestTriggerOptions,
  GitHubPullRequestTriggerResult,
  PullRequestCiMode,
  PullRequestContext,
  PullRequestFilter,
  PullRequestLifecycleEvent,
  PullRequestOptions,
  PullRequestTrigger,
} from "./channels/github-options.ts"
export { forgejo, github, gitlab } from "./channels/forge-channels.ts"
export { gmail, gmailChannelStatus, gmailClient, pollGmailChannel, syncGmailChannel } from "./channels/gmail.ts"
export type {
  GmailChannel,
  GmailChannelOptions,
  GmailChannelStatusOptions,
  GmailClientOptions,
  GmailMessageMethods,
  PollGmailChannelOptions,
  SyncGmailChannelOptions,
  SyncGmailChannelResult,
} from "./channels/gmail.ts"

export const messageChannelTitleSupportContextKey = "channel.delivery.supportsTitle"

export {
  deliveryArtifactAttachments,
  publishWorkspaceArtifacts,
  rewriteDeliveryArtifactMarkdown,
} from "./delivery-artifacts.ts"
export type { AgentChannelRetryingMessage, AgentChannelSkippedMessage, AgentChannelStatus } from "./internal/channel-status.ts"
export { createGmailOAuthClient, gmailEnvNames, gmailLabelPalette } from "./internal/gmail-channel.ts"
export type {
  GmailClient,
  GmailLabelColor,
  GmailLabelSettings,
  GmailMessage,
  GmailModifyInput,
  GmailOAuthCredentials,
  GmailRequest,
  GmailSettings,
} from "./internal/gmail-channel.ts"
export type {
  AgentDeliveryArtifactPublisher,
  AgentDeliveryArtifactPublishInput,
  AgentDeliveryArtifactPublishResult,
  PublishWorkspaceArtifactsOptions,
} from "./delivery-artifacts.ts"
export type {
  AgentActivityLink,
  AgentActivityStatus,
  AgentActivityTask,
  AgentActivityTaskStatus,
  AgentActivityTarget,
  AgentActivityUpdate,
  AgentChannelActivityContext,
  AgentChannelActivityDefinition,
  AgentChannelDeliveryEffectContext,
  AgentChannelDeliveryEffectIntent,
  AgentChannelDeliveryEffectIntentOptions,
  AgentChannelDeliveryEffectPayload,
  AgentChannelDeliveryEffectKind,
  AgentChannelDeliveryFinishEffect,
  AgentChannelDeliveryFinishEffectCallback,
  AgentChannelDeliveryFinishEffectResult,
  AgentChannelDeliveryFinishEffectContext,
  AgentChannelDeliveryReactionInput,
  AgentChannelDeliveryReactionPayload,
  AgentChannelDeliveryReplyInput,
  AgentChannelDeliveryReplyPayload,
  AgentChannelDeliveryReplyStream,
  AgentChannelDeliveryStatusInput,
  AgentChannelDeliveryStatusPayload,
  AgentChannelDeliveryStatusState,
  AgentChannelDefinition,
  AgentChannelFactory,
  AgentChannelInput,
  AgentChannelDefinitionOf,
  AgentChannelDispatchItem,
  AgentChannelDispatchOrder,
  AgentChannelDispatchOptions,
  AgentChannelHistory,
  AgentChannelHistoryCollection,
  AgentChannelHistoryQuery,
  AgentChannelInputs,
  AgentChannelMessage,
  AgentChannelMessageCalls,
  AgentChannelMessageContext,
  AgentChannelMessageDefinition,
  AgentChannelMessageMethod,
  AgentChannelMessageMethodHandler,
  AgentChannelMessageMethods,
  AgentChannelMessageOf,
  AgentChannelReplyCalls,
  AgentChannelPullOptions,
  AgentChannelPullPage,
  AgentChannelPullResult,
  AgentChannels,
  AgentChannelState,
  AgentChannelStateBinding,
  AgentChannelStateTransaction,
  AgentChannelStateTransactionOptions,
  AgentChannelTriggerContext,
  AgentChannelTriggerDefinition,
  AgentDeliveryArtifact,
  AgentDurableChannelTriggerContext,
  AgentDeliveryArtifactPlacement,
  AgentGitHubMessageCalls,
  AgentMessageChannelSettings,
  AgentTriggerAcceptedInvocation,
  AgentTriggerFailedEvent,
  AgentTriggerPrepareResult,
  AgentTriggerTask,
  PublishedAgentDeliveryArtifact,
} from "./types.ts"
export interface AgentWebChatChannelOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody,
  TAuth = unknown,
  TData = unknown,
  TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>,
  THistoryItem = unknown,
> extends AgentChannelOptions<TRuntimeConfig, TBody, TAuth, TData, TMethods, THistoryItem> {}

export type { ForgeKind }

const channelDefinitionBrand = Symbol.for("vitehub.channel.definition")
const handlerTriggerName = channelHandlerTriggerName

function isChannelDefinitionValue(value: unknown): value is ChannelDefinition {
  return isRuntimeRecord(value) && (value as Record<PropertyKey, unknown>)[channelDefinitionBrand] === true
}

function isWebhookAdapter(adapter: ChannelAdapter<never, never>): adapter is WebhookChannelAdapter {
  return isRuntimeRecord((adapter as { webhook?: unknown }).webhook)
}

function isAgentChannelAdapter(adapter: ChannelAdapter<never, never>): adapter is ChannelAdapter<never, never> & AgentChannelDefinition {
  return "messages" in adapter
}

const agentChatChannels = new WeakMap<object, AgentChannelDefinition>()

function isChatChannelValue(value: unknown): value is AgentChannelDefinition {
  return isRuntimeRecord(value) && typeof value.kind === "string" && getChatChannelDefaults(value) !== undefined
}

/**
 * Turns a Channel from `slack()`, `discord()`, `teams()` or `telegram()` in `vite-hub/channels/adapters` into an Agent
 * Channel, once per value. Other values return `undefined`.
 */
export function agentChatChannel(value: unknown): AgentChannelDefinition | undefined {
  if (!isChatChannelValue(value)) return undefined
  const known = agentChatChannels.get(value)
  if (known) return known
  const defaults = getChatChannelDefaults(value)
  const { kind, ...options } = value
  const channel: AgentChannelDefinition = channelAdapter(kind, options)
  if (defaults?.instructions) defineMessageChannelInstructions(channel, defaults.instructions)
  const defaultThreadId = defaults?.defaultThreadId
  if (defaultThreadId) withAgentChannelHistoryDefinition(channel, { resolveDefaultThreadId: (context, resolved) => defaultThreadId(context, resolved) })
  agentChatChannels.set(value, channel)
  return channel
}

function defaultSignatureHeader(signature: WebhookChannelAdapter["webhook"]["signature"]): string | undefined {
  if (signature === "github") return "x-hub-signature-256"
  if (signature === "stripe" || (isRuntimeRecord(signature) && "type" in signature && signature.type === "stripe")) return "stripe-signature"
  return undefined
}

function webhookAdapterRegistration<TRuntimeConfig extends AgentRuntimeConfig>(webhook: WebhookChannelAdapter["webhook"]): AgentChannelWebhookRegistrationDefinition<TRuntimeConfig> {
  const signature = webhook.signature
  const header = webhook.header ?? defaultSignatureHeader(signature)
  return {
    ...(webhook.path === undefined ? {} : { path: webhook.path }),
    ...(webhook.aliases === undefined ? {} : { aliases: [...webhook.aliases] }),
    ...(signature === undefined || signature === "token" ? {} : { signature }),
    ...(webhook.secret === undefined ? {} : { secret: webhook.secret as AgentWebhookSecret<TRuntimeConfig> }),
    ...(header === undefined ? {} : { secretHeader: header }),
    ...(webhook.stateScope === undefined ? {} : { stateScope: webhook.stateScope }),
    ...(webhook.durableState === undefined ? {} : { durableState: webhook.durableState }),
    ...(webhook.ackTimeout === undefined ? {} : { ackTimeoutMs: webhook.ackTimeout === false ? false : parseDuration(webhook.ackTimeout, "ackTimeout") }),
  }
}

interface ChannelWebhookTriggerInput {
  body?: string
  event?: string
  payload?: unknown
  request?: { headers?: Record<string, string>, method?: string, url?: string }
}

function channelHandlerTrigger<TRuntimeConfig extends AgentRuntimeConfig>(
  webhook: WebhookChannelAdapter["webhook"],
  handlers: Record<string, ChannelHandler>,
): AgentChannelTriggerDefinition<TRuntimeConfig> {
  const tasks: Record<string, AgentTriggerTask<AgentChannelTriggerContext<TRuntimeConfig>>> = {}
  for (const [name, handler] of Object.entries(handlers)) {
    tasks[name] = {
      async run(context, { input }) {
        // SAFETY: the Channel trigger passes the stored `ChannelEvent` as the task input data.
        await runChannelHandler(handler, context.trigger.channelId, input.data as ChannelEvent)
      },
    }
  }
  return {
    tasks,
    async invoke(context, value) {
      // SAFETY: The webhook route passes the trigger input that createAgentWebhookTriggerInput() builds.
      const input = (isRuntimeRecord(value) ? value : {}) as ChannelWebhookTriggerInput
      const request = { headers: input.request?.headers ?? {}, method: input.request?.method ?? "POST", url: input.request?.url ?? "" }
      const name = input.event ?? webhook.event?.(input.payload, request) ?? "webhook"
      if (!Object.hasOwn(handlers, name)) return ignored(`no target for event "${name}"`)
      const id = webhook.id?.(input.payload, request) || createHash("sha256").update(input.body ?? JSON.stringify(input.payload ?? null)).digest("hex")
      const mode = agentChannelDeliveryMode(context.request, context.trigger.channelId)
      const event: ChannelEvent = { name, id, data: input.payload }
      return {
        task: name,
        input: { data: event },
        run: { origin: name, runId: `${context.trigger.channelId}:${id}` },
        ...(mode === "queue" ? { webhook: { concurrencyGroup: `on:${name}`, concurrencyLimit: 1, deliveryId: id } } : {}),
        ...(mode === "dedupe" ? { webhook: { deliveryId: id } } : {}),
      }
    },
  }
}

/**
 * Turns a Channel from `defineChannel()` in `vite-hub/channels` into the Agent Channel that the webhook route and the
 * Agent runtime use. On a webhook adapter, handlers in `on` become one trigger that receives the webhook. On a chat
 * adapter, the `mention` handler answers the messages to the bot instead of the Agent. Triggers keep their names.
 */
export function agentChannelFromDefinition<TRuntimeConfig extends AgentRuntimeConfig>(definition: ChannelDefinition): AgentChannelDefinition<TRuntimeConfig> {
  const { adapter, on = {}, ...extensions } = definition
  // SAFETY: agentChatChannel() builds chat Channels that read no runtime config, so they fit every TRuntimeConfig.
  const chatChannel = agentChatChannel(adapter) as AgentChannelDefinition<TRuntimeConfig> | undefined
  const handlers: Record<string, ChannelHandler> = {}
  const triggers: Record<string, AgentChannelTriggerDefinition<TRuntimeConfig, any, any>> = {}
  for (const [name, target] of Object.entries(on)) {
    if (typeof target !== "function") assertWebhookRegistrationNames(`${adapter.kind}.${name}`, (target as AgentChannelTriggerDefinition<TRuntimeConfig>).webhooks)
    if (typeof target === "function") handlers[name] = target as ChannelHandler
    else if (isWebhookAdapter(adapter) && (target as AgentChannelTriggerDefinition<TRuntimeConfig>).webhooks === undefined) {
      let key = /^[a-z][a-z0-9-_]*$/i.test(name) ? name : `on-${Buffer.from(name).toString("hex")}`
      while (key !== name && (Object.hasOwn(on, key) || Object.hasOwn(triggers, key))) key += "-"
      const trigger = target as AgentChannelTriggerDefinition<TRuntimeConfig>
      triggers[key] = withChannelWebhookEvent({ ...trigger }, { name, webhook: adapter.webhook })
    }
    else triggers[name] = target as AgentChannelTriggerDefinition<TRuntimeConfig, any, any>
  }
  const base: AgentChannelDefinition<TRuntimeConfig> = chatChannel ?? (isWebhookAdapter(adapter)
    ? channelAdapter(adapter.kind, { messages: false, webhooks: webhookAdapterRegistration<TRuntimeConfig>(adapter.webhook) })
    : isAgentChannelAdapter(adapter)
      ? adapter as AgentChannelDefinition<TRuntimeConfig>
      : channelAdapter(adapter.kind, { messages: false, webhooks: false }))
  if (base !== adapter && !chatChannel && adapter.send) Object.assign(base, { send: adapter.send.bind(adapter) })
  const chatHandlers = !isWebhookAdapter(adapter) && (chatChannel !== undefined || isAgentChannelAdapter(adapter)) && Object.keys(handlers).length > 0
  if (Object.keys(handlers).length && isWebhookAdapter(adapter)) {
    if (Object.hasOwn(triggers, handlerTriggerName)) {
      throw agentDiagnostics.AGENT_CHANNEL_ON_TRIGGER_NAME_TAKEN({ name: handlerTriggerName })
    }
    const webhookTrigger = Object.entries(triggers).find(([, trigger]) => trigger.webhooks === undefined)
    if (webhookTrigger) {
      throw agentDiagnostics.AGENT_CHANNEL_ON_WEBHOOK_TRIGGER({ kind: adapter.kind, trigger: webhookTrigger[0] })
    }
    triggers[handlerTriggerName] = channelHandlerTrigger<TRuntimeConfig>(adapter.webhook, handlers)
  }
  const agentOptions = Object.fromEntries(Object.entries(extensions).filter(([, value]) => value !== undefined))
  if (!Object.keys(triggers).length && !Object.keys(agentOptions).length && !chatHandlers) return base
  const channel: AgentChannelDefinition<TRuntimeConfig> = {
    ...base,
    ...agentOptions,
    ...(Object.keys(triggers).length ? { triggers: { ...base.triggers, ...triggers } } : {}),
  }
  if (chatHandlers) withChatChannelHandlers(channel, handlers)
  if (customTitleEffectChannels.has(base)) customTitleEffectChannels.add(channel)
  return channel
}

/** Turns `defineAgent({ channels })` values into Agent Channels. A value that is already one stays. */
export function normalizeAgentChannelInput<TRuntimeConfig extends AgentRuntimeConfig>(value: unknown): unknown {
  return isChannelDefinitionValue(value) ? agentChannelFromDefinition<TRuntimeConfig>(value) : agentChatChannel(value) ?? value
}

export function webChat<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>, THistoryItem = unknown>(options: AgentWebChatChannelOptions<TRuntimeConfig, TBody, TAuth, TData, TMethods, THistoryItem> & { message: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods> }): AgentChannelDefinitionOf<TRuntimeConfig, "web-chat", TData, TMethods>
export function webChat<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options?: AgentWebChatChannelOptions<TRuntimeConfig, TBody, TAuth, TData, TMethods, THistoryItem>): AgentChannelDefinitionOf<TRuntimeConfig, "web-chat", TData, TMethods>
export function webChat<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig, TBody extends AgentChannelChatRouteBody = AgentChannelChatRouteBody, TAuth = unknown, TData = unknown, const TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>, THistoryItem = unknown>(options: AgentWebChatChannelOptions<TRuntimeConfig, TBody, TAuth, TData, TMethods, THistoryItem> = {}): AgentChannelDefinitionOf<TRuntimeConfig, "web-chat", TData, TMethods> {
  return channelAdapter("web-chat", {
    ...options,
    route: options.route ?? true,
  })
}

/*
 * Normalizes `defineAgent({ channels })` values into Agent Channel definitions.
 * Owns: `agentChatChannel()`, `agentChannelFromDefinition()`, and `normalizeAgentChannelInput()`.
 * Invariants: each Channels adapter value normalizes once per object identity, and `defineBaseAgent()` imports
 * only this module instead of the full public `channels.ts` barrel.
 * Does not: re-export delivery artifacts, pull request helpers, or `webChat()`. `channels.ts` owns those.
 */
import { createHash } from "node:crypto"
import { ignored, type ChannelAdapter, type ChannelDefinition, type ChannelEvent, type ChannelHandler, type WebhookChannelAdapter } from "@vite-hub/channels"
import { getChatChannelDefaults } from "@vite-hub/channels/server/internal"
import { parseDuration } from "@vite-hub/runtime"
import { assertWebhookRegistrationNames, channelAdapter } from "../channels/channel-adapter.ts"
import { agentForgeChannel } from "../channels/forge-channels.ts"
import { agentGmailChannel } from "../channels/gmail.ts"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import type {
  AgentChannelDefinition,
  AgentChannelTriggerContext,
  AgentChannelTriggerDefinition,
  AgentChannelWebhookRegistrationDefinition,
  AgentRuntimeConfig,
  AgentTriggerTask,
  AgentWebhookSecret,
} from "../types.ts"
import { agentChannelDeliveryMode, channelHandlerTriggerName } from "./channel-delivery-handlers.ts"
import { customTitleEffectChannels } from "./channel-delivery-support.ts"
import { withAgentChannelHistoryDefinition } from "./channel-history.ts"
import { withChannelWebhookEvent } from "./channel-webhook-events.ts"
import { defineMessageChannelInstructions } from "./channels.ts"
import { runChannelHandler, withChatChannelHandlers } from "./chat-channel-handlers.ts"
import { isRuntimeRecord } from "./runtime-type.ts"

const channelDefinitionBrand = Symbol.for("vitehub.channel.definition")
const handlerTriggerName = channelHandlerTriggerName

function isChannelDefinitionValue(value: unknown): value is ChannelDefinition {
  return isRuntimeRecord(value) && Reflect.get(value, channelDefinitionBrand) === true
}

function isWebhookAdapter(adapter: ChannelAdapter<never, never>): adapter is WebhookChannelAdapter {
  return isRuntimeRecord(Reflect.get(adapter, "webhook"))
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

function webhookAdapterRegistration(webhook: WebhookChannelAdapter["webhook"]): AgentChannelWebhookRegistrationDefinition {
  const signature = webhook.signature
  const header = webhook.header ?? defaultSignatureHeader(signature)
  // SAFETY: Channel webhook adapter secret definitions match AgentWebhookSecret for the default runtime config.
  const secret = webhook.secret as AgentWebhookSecret | undefined
  return {
    ...(webhook.path === undefined ? {} : { path: webhook.path }),
    ...(webhook.aliases === undefined ? {} : { aliases: [...webhook.aliases] }),
    ...(signature === undefined || signature === "token" ? {} : { signature }),
    ...(secret === undefined ? {} : { secret }),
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

function channelHandlerTrigger(
  webhook: WebhookChannelAdapter["webhook"],
  handlers: Record<string, ChannelHandler>,
): AgentChannelTriggerDefinition {
  const tasks: Record<string, AgentTriggerTask<AgentChannelTriggerContext>> = {}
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

function asChannelTriggerDefinition(target: unknown): AgentChannelTriggerDefinition {
  // SAFETY: Non-function `defineChannel({ on })` targets are validated Agent Channel trigger definitions.
  return target as AgentChannelTriggerDefinition
}

function asChannelHandlerFunction(target: (...args: never[]) => unknown): ChannelHandler {
  // SAFETY: Function `defineChannel({ on })` targets are Channel event handlers.
  return target as ChannelHandler
}

/**
 * Turns a Channel from `defineChannel()` in `vite-hub/channels` into the Agent Channel that the webhook route and the
 * Agent runtime use. On a webhook adapter, handlers in `on` become one trigger that receives the webhook. On a chat
 * adapter, the `mention` handler answers the messages to the bot instead of the Agent. Triggers keep their names.
 */
// doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The Agent that owns the Channel supplies TRuntimeConfig; ChannelDefinition carries no runtime config generic.
export function agentChannelFromDefinition<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>(definition: ChannelDefinition): AgentChannelDefinition<TRuntimeConfig> {
  const { adapter, on = {}, ...extensions } = definition
  const chatChannel = agentChatChannel(adapter) ?? agentGmailChannel(adapter) ?? agentForgeChannel(adapter)
  const handlers: Record<string, ChannelHandler> = {}
  const triggers: Record<string, AgentChannelTriggerDefinition<AgentRuntimeConfig, any, any>> = {}
  for (const [name, target] of Object.entries(on)) {
    if (typeof target === "function") {
      handlers[name] = asChannelHandlerFunction(target)
      continue
    }
    const trigger = asChannelTriggerDefinition(target)
    assertWebhookRegistrationNames(`${adapter.kind}.${name}`, trigger.webhooks)
    if (isWebhookAdapter(adapter) && trigger.webhooks === undefined) {
      let key = /^[a-z][a-z0-9-_]*$/i.test(name) ? name : `on-${Buffer.from(name).toString("hex")}`
      while (key !== name && (Object.hasOwn(on, key) || Object.hasOwn(triggers, key))) key += "-"
      triggers[key] = withChannelWebhookEvent({ ...trigger }, { name, webhook: adapter.webhook })
    }
    else {
      triggers[name] = trigger
    }
  }
  const base: AgentChannelDefinition = chatChannel ?? (isWebhookAdapter(adapter)
    ? channelAdapter(adapter.kind, { messages: false, webhooks: webhookAdapterRegistration(adapter.webhook) })
    : isAgentChannelAdapter(adapter)
      ? adapter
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
    triggers[handlerTriggerName] = channelHandlerTrigger(adapter.webhook, handlers)
  }
  const agentOptions = Object.fromEntries(Object.entries(extensions).filter(([, value]) => value !== undefined))
  const channel: AgentChannelDefinition = !Object.keys(triggers).length && !Object.keys(agentOptions).length && !chatHandlers
    ? base
    : {
        ...base,
        ...agentOptions,
        ...(Object.keys(triggers).length ? { triggers: { ...base.triggers, ...triggers } } : {}),
      }
  if (channel !== base) {
    if (chatHandlers) withChatChannelHandlers(channel, handlers)
    if (customTitleEffectChannels.has(base)) customTitleEffectChannels.add(channel)
  }
  // SAFETY: Adapter factories build Agent Channels for the default runtime config, and the caller's Agent fixes TRuntimeConfig.
  return channel as AgentChannelDefinition<TRuntimeConfig>
}

/** Turns `defineAgent({ channels })` values into Agent Channels. A value that is already one stays. */
export function normalizeAgentChannelInput<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>(value: unknown): unknown {
  return isChannelDefinitionValue(value) ? agentChannelFromDefinition<TRuntimeConfig>(value) : agentChatChannel(value) ?? agentGmailChannel(value) ?? agentForgeChannel(value) ?? value
}

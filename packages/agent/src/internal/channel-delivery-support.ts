/*
 * Leaf helpers for Channel delivery reply bodies and title-effect support detection.
 * Owns: `messageChannelTitleSupportContextKey`, `customTitleEffectChannels`, `defaultMessageChannelTitleEffects`,
 * `channelHasCustomTitleEffect()`, `messageChannelSupportsTitleEffect()`, and re-exports of the reply body helpers.
 * Invariants: stays free of Channel adapter modules (Gmail, Forge, Chat) so `invocation/channel-delivery.ts` can
 * inspect delivery support without pulling adapter chains into cold start.
 * Does not: send replies, format citations, or publish artifacts.
 */
import type { Adapter } from "chat"
import { channelDeliveryHandlers } from "./channel-delivery-handlers.ts"
import { resolveEffectOption } from "../channels/values.ts"
import type {
  AgentChannelDefinition,
  AgentChannelDeliveryEffectContext,
  AgentRuntimeConfig,
  MaybePromise,
  MaybeResolvable,
} from "../types.ts"

export { messageChannelDeliveredReplyBody, messageChannelReplyBody } from "./message-channel-delivery-body.ts"

export const messageChannelTitleSupportContextKey = "channel.delivery.supportsTitle"

export const customTitleEffectChannels: WeakSet<object> = new WeakSet<object>()
export const defaultMessageChannelTitleEffects: WeakSet<object> = new WeakSet<object>()

type ThreadTitleAdapter = Adapter & {
  setThreadTitle?: (threadId: string, title: string) => MaybePromise<unknown>
}

type AssistantTitleAdapter = Adapter & {
  setAssistantTitle?: (channelId: string, threadTs: string, title: string) => MaybePromise<unknown>
}

export function adapterSetThreadTitle(adapter: Adapter | undefined): NonNullable<ThreadTitleAdapter["setThreadTitle"]> | undefined {
  // SAFETY: The optional member is probed before it is called.
  const setThreadTitle = (adapter as ThreadTitleAdapter | undefined)?.setThreadTitle
  return typeof setThreadTitle === "function" ? setThreadTitle.bind(adapter) : undefined
}

export function adapterSetAssistantTitle(adapter: Adapter | undefined): NonNullable<AssistantTitleAdapter["setAssistantTitle"]> | undefined {
  // SAFETY: The optional setAssistantTitle member is probed before it is bound.
  const setAssistantTitle = (adapter as AssistantTitleAdapter | undefined)?.setAssistantTitle
  return typeof setAssistantTitle === "function" ? setAssistantTitle.bind(adapter) : undefined
}

export async function messageChannelTitleAdapter<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): Promise<Adapter | undefined> {
  return context.channel.adapter
    // SAFETY: Channel adapter options resolve against this delivery-effect context.
    ? await resolveEffectOption(context.channel.adapter as MaybeResolvable<Adapter, AgentChannelDeliveryEffectContext<TRuntimeConfig>>, context)
    : undefined
}

export async function messageChannelSupportsTitleEffect<TRuntimeConfig extends AgentRuntimeConfig>(
  context: AgentChannelDeliveryEffectContext<TRuntimeConfig>,
): Promise<boolean> {
  if (!context.run?.threadId) return false
  const adapter = await messageChannelTitleAdapter(context)
  return Boolean(adapterSetThreadTitle(adapter) || adapterSetAssistantTitle(adapter))
}

export function channelHasCustomTitleEffect<TRuntimeConfig extends AgentRuntimeConfig>(
  channel: AgentChannelDefinition<TRuntimeConfig>,
): boolean {
  const titleEffect = channel[channelDeliveryHandlers]?.title
  return customTitleEffectChannels.has(channel)
    || Boolean(titleEffect && !defaultMessageChannelTitleEffects.has(titleEffect))
}

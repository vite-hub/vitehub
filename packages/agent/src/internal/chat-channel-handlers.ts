import type { ChannelEvent, ChannelHandler } from "@vite-hub/channels"

import { isRuntimeRecord } from "./runtime-type.ts"

/** The `data` of the `mention` event of a chat Channel: a message that mentions the bot, or a direct message to it. */
export interface ChatMention {
  author: { id: string, isBot: boolean, name: string }
  /** Whether the message is a direct message to the bot. */
  direct: boolean
  /** The platform message ID. */
  id: string
  text: string
  /** The Chat SDK thread ID. Pass it as `recipient` to `useChannel(name).send()` to reply in the thread. */
  thread: string
}

// SAFETY: Symbol.for returns the registry symbol used by this module; the unique type prevents unrelated keys.
const chatChannelHandlers: unique symbol = Symbol.for("vitehub.agent.chatChannelHandlers") as never

/** Copies the `on` handlers of a chat Channel onto its Agent Channel. Object spread keeps them. */
export function withChatChannelHandlers<TChannel extends object>(channel: TChannel, handlers: Record<string, ChannelHandler>): TChannel {
  return Object.assign(channel, { [chatChannelHandlers]: handlers })
}

/** The `on` handler of the chat Channel `channelId` of the Agent for the event `name`. */
export function chatChannelHandler(agent: unknown, channelId: string | undefined, name: string): ChannelHandler | undefined {
  if (!channelId || !isRuntimeRecord(agent) || !isRuntimeRecord(agent.channels)) return undefined
  const channel: unknown = agent.channels[channelId]
  // SAFETY: isRuntimeRecord() checked that the channel is an object, and a symbol key reads as unknown.
  const handlers: unknown = isRuntimeRecord(channel) ? (channel as Record<PropertyKey, unknown>)[chatChannelHandlers] : undefined
  if (!isRuntimeRecord(handlers) || !Object.hasOwn(handlers, name)) return undefined
  const handler = handlers[name]
  // SAFETY: withChatChannelHandlers() stores only the function targets of `on`.
  return typeof handler === "function" ? handler as ChannelHandler : undefined
}

function failedResultError(value: unknown): unknown {
  if (!Array.isArray(value) || value.length !== 2 || value[1] !== undefined) return undefined
  const error: unknown = value[0]
  return error !== null && typeof error === "object" ? error : undefined
}

/** Runs one `on` handler. A throw, or a returned failed `Result`, throws. */
export async function runChannelHandler(handler: ChannelHandler, channel: string, event: ChannelEvent): Promise<void> {
  const error = failedResultError(await handler(event, { channel }))
  if (error !== undefined) throw error
}

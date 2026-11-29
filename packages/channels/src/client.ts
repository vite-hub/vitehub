import { defineChannel, isChannelDefinition } from "./definition.ts"

import type { Result } from "@vite-hub/runtime"

import type { ChannelAdapter, ChannelClient, ChannelDefinitionOptions, ChannelErrorCode, ChannelMessage, ChannelSendOptions, ChannelSendReceipt, ChannelSendResult } from "./types.ts"
import { channelErrors } from "./error-diagnostics.ts"

const uninspectableSendErrorMessage = "Channel send failed with an uninspectable value."

function toError(cause: unknown): Error {
  try {
    const isError = "isError" in Error && typeof Error.isError === "function"
      ? Error.isError(cause) === true
      : cause instanceof Error
    if (isError) return cause as Error
    return new Error(String(cause))
  }
  catch {
    return new Error(uninspectableSendErrorMessage)
  }
}

function unlessItThrows<T>(read: () => T): T | undefined {
  try {
    return read()
  }
  catch {
    return undefined
  }
}

function channelSendErrorMessage(error: Error): string {
  const message = unlessItThrows(() => error.message)
  return typeof message === "string" ? message.slice(0, 2_000) : uninspectableSendErrorMessage
}

function readableDelivery(event: string, deliveryId: string, channel: string, kind: string, extra: Record<string, unknown> | undefined): string | undefined {
  if (event === "outbound.completed") return `[channels] ${channel}: sent with ${kind}${typeof extra?.messageId === "string" ? `, message ${extra.messageId}` : ""} (delivery ${deliveryId})`
  if (event === "outbound.failed") return `[channels] ${channel}: ${kind} send failed (delivery ${deliveryId}): ${String(extra?.error)}`
}

function logDelivery(event: string, deliveryId: string, channel: string, kind: string, extra?: () => Record<string, unknown>): void {
  unlessItThrows(() => {
    if ((globalThis as { process?: { env?: { NODE_ENV?: string } } }).process?.env?.NODE_ENV !== "development") return console.info(JSON.stringify({ scope: "vitehub.channel.send", event, deliveryId, channel, kind, ...extra?.() }))
    const line = readableDelivery(event, deliveryId, channel, kind, extra?.())
    if (line) console.info(line.replace(/[\r\n\u2028\u2029]+/g, " "))
  })
}

function normalizeSendReceipt(result: object): ChannelSendReceipt {
  const entries: Array<[PropertyKey, unknown]> = []
  for (const key of unlessItThrows(() => Reflect.ownKeys(result)) ?? []) {
    if (key === "id") continue
    unlessItThrows(() => {
      if (Object.prototype.propertyIsEnumerable.call(result, key)) entries.push([key, Reflect.get(result, key)])
    })
  }
  const normalized: ChannelSendReceipt = Object.fromEntries(entries)
  const id = unlessItThrows(() => Reflect.get(result, "id"))
  if (typeof id === "string") normalized.id = id
  return normalized
}

/** A client that sends through the Channel's adapter. `useChannel()` returns the same client for discovered Channels. */
export function createChannel<TAdapter extends ChannelAdapter<never, never>>(
  name: string,
  definition: ChannelDefinitionOptions<TAdapter>,
): ChannelClient<ChannelSendOptions<TAdapter>, ChannelMessage<TAdapter>> {
  const { adapter } = isChannelDefinition(definition) ? definition : defineChannel(definition)

  return {
    name,
    async send(message: unknown, options?: unknown): Promise<Result<ChannelSendResult, ChannelErrorCode>> {
      const invalid = (detail: string): Result<ChannelSendResult, ChannelErrorCode> => [channelErrors.CHANNEL_INVALID_SEND({ detail }), undefined]
      if (typeof message === "string" ? message.trim().length === 0 : (!message || typeof message !== "object" || Array.isArray(message))) {
        return invalid("Channel message must be non-empty text or an object that the adapter accepts.")
      }
      if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options))) {
        return invalid(`Channel "${name}" send options must be an object.`)
      }
      const send = adapter.send
      if (typeof send !== "function") {
        return invalid(`Channel "${name}" cannot send: its "${adapter.kind}" adapter only receives messages.`)
      }

      const deliveryId = globalThis.crypto.randomUUID()
      try {
        logDelivery("outbound.started", deliveryId, name, adapter.kind)
        // SAFETY: ChannelClient types the message and options as the adapter's send arguments.
        const result: unknown = await send.call(adapter, message as never, (options ?? {}) as never)
        if (!result || typeof result !== "object") {
          const failure = channelErrors.CHANNEL_SEND_FAILED({ channel: name, kind: adapter.kind, detail: "Its send() resolved to a value that is not an object." })
          logDelivery("outbound.failed", deliveryId, name, adapter.kind, () => ({ error: channelSendErrorMessage(failure) }))
          return [failure, undefined]
        }
        const normalized = normalizeSendReceipt(result)
        logDelivery("outbound.completed", deliveryId, name, adapter.kind, () => ({ messageId: normalized.id }))
        return [undefined, { ...normalized, channel: name, deliveryId }]
      }
      catch (thrown) {
        const cause = toError(thrown)
        logDelivery("outbound.failed", deliveryId, name, adapter.kind, () => ({ error: channelSendErrorMessage(cause) }))
        return [channelErrors.CHANNEL_SEND_FAILED({ cause, channel: name, kind: adapter.kind }), undefined]
      }
    },
  } as ChannelClient<ChannelSendOptions<TAdapter>, ChannelMessage<TAdapter>>
}

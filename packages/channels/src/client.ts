import { createMemoryLeaseStore, parseDuration, type Duration, type Lease } from "@vite-hub/runtime"

import { defineChannel, isChannelDefinition } from "./definition.ts"

import type { ChannelAdapter, ChannelClient, ChannelDefinitionOptions, ChannelMessage, ChannelSendError, ChannelSendOptions, ChannelSendOutcome, ChannelSendReceipt, ChannelSendResult, ChannelStore } from "./types.ts"
import { channelErrors } from "./error-diagnostics.ts"

const idempotencyTtlSeconds = 365 * 24 * 60 * 60

const memoryKeys = new Map<string, { expiresAt: number, receipt?: ChannelSendResult }>()
const memoryLeases = createMemoryLeaseStore()

const memoryStore: ChannelStore = {
  async withIdempotency(key, fn, { ttl }) {
    const now = Date.now()
    const held = memoryKeys.get(key)
    if (held && held.expiresAt > now) {
      if (!held.receipt) return [channelErrors.CHANNEL_SEND_IN_PROGRESS({ key }), undefined]
      return [undefined, structuredClone(held.receipt)]
    }
    const claim = { expiresAt: Number.POSITIVE_INFINITY }
    memoryKeys.set(key, claim)
    try {
      const result = await fn()
      memoryKeys.set(key, { expiresAt: Date.now() + ttl * 1000, receipt: result })
      return [undefined, result]
    }
    catch (error) {
      if (memoryKeys.get(key) === claim) memoryKeys.delete(key)
      throw error
    }
  },
}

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

function replayReceipt({ channel, deliveryId, id, raw }: ChannelSendResult): ChannelSendResult {
  const json = unlessItThrows(() => JSON.stringify(raw))
  const replayRaw: unknown = json === undefined ? undefined : JSON.parse(json)
  return {
    channel,
    deliveryId,
    ...(id === undefined ? {} : { id }),
    ...(replayRaw === undefined ? {} : { raw: replayRaw }),
  }
}

function sendPacing(channel: string, ttl: number, store: ChannelStore) {
  const key = `channel:${channel}:interval`
  let lease: Lease | undefined
  let blocked: ChannelSendError | undefined
  return {
    get blocked() { return blocked },
    async beforePost() {
      try {
        const leases = store.useLeases?.() ?? memoryLeases
        const [acquireError, acquired] = await leases.acquire(key, { ttl })
        if (acquireError) throw acquireError
        lease = acquired ?? undefined
        if (lease) return
        const [lookupError, held] = await leases.get(key)
        if (lookupError) throw lookupError
        const retryAfter = Math.max(1, Math.ceil(((held?.expiresAt.getTime() ?? 0) - Date.now()) / 1000))
        blocked = Object.assign(channelErrors.CHANNEL_SEND_PACED({ channel, retryAfter }), { retryAfter })
      }
      catch (cause) {
        blocked = channelErrors.CHANNEL_STORE_FAILED({ cause, channel })
      }
      throw blocked
    },
    async release() {
      if (!lease) return
      try {
        const [error] = await lease.release()
        if (error) throw error
      }
      catch (cause) {
        unlessItThrows(() => console.warn(`[channels] ${channel}: could not release the send interval lease: ${channelSendErrorMessage(toError(cause))}`))
      }
    },
  }
}

/** A client that sends through the Channel's adapter. `useChannel()` returns the same client for discovered Channels. */
export function createChannel<TAdapter extends ChannelAdapter<never, never>>(
  name: string,
  definition: ChannelDefinitionOptions<TAdapter>,
  options: { store?: ChannelStore } = {},
): ChannelClient<ChannelSendOptions<TAdapter>, ChannelMessage<TAdapter>> {
  const { adapter } = isChannelDefinition(definition) ? definition : defineChannel(definition)
  const store = options.store ?? memoryStore

  return {
    name,
    async send(message: unknown, options?: unknown): Promise<ChannelSendOutcome> {
      const invalid = (detail: string): ChannelSendOutcome => [channelErrors.CHANNEL_INVALID_SEND({ detail }), undefined]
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
      const idempotencyKey: unknown = options === undefined ? undefined : Reflect.get(options, "idempotencyKey")
      if (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" || !idempotencyKey)) {
        return invalid(`Channel "${name}" send option \`idempotencyKey\` must be a non-empty string.`)
      }
      const interval: unknown = options === undefined ? undefined : Reflect.get(options, "interval")
      let pacing: ReturnType<typeof sendPacing> | undefined
      if (interval !== undefined) {
        try {
          // SAFETY: parseDuration checks the value before it returns milliseconds.
          const milliseconds = parseDuration(interval as Duration, "interval", "ceil")
          if (milliseconds === 0) return invalid(`Channel "${name}" send option \`interval\` must be longer than 0.`)
          pacing = sendPacing(name, milliseconds / 1000, store)
        }
        catch (error) {
          return invalid(`Channel "${name}" send option \`interval\` is invalid. ${toError(error).message}`)
        }
      }

      const deliver = async (): Promise<ChannelSendOutcome> => {
        const deliveryId = globalThis.crypto.randomUUID()
        try {
          const sendPaced = pacing && adapter.sendPaced
          if (!sendPaced) await pacing?.beforePost()
          logDelivery("outbound.started", deliveryId, name, adapter.kind)
          // SAFETY: ChannelClient types the message and options as the adapter's send arguments.
          const result: unknown = await (sendPaced && pacing
            ? sendPaced.call(adapter, message as never, (options ?? {}) as never, pacing.beforePost)
            : send.call(adapter, message as never, (options ?? {}) as never))
          if (!result || typeof result !== "object") {
            await pacing?.release()
            const failure = channelErrors.CHANNEL_SEND_FAILED({ channel: name, kind: adapter.kind, detail: "Its send() resolved to a value that is not an object." })
            logDelivery("outbound.failed", deliveryId, name, adapter.kind, () => ({ error: channelSendErrorMessage(failure) }))
            return [failure, undefined]
          }
          const normalized = normalizeSendReceipt(result)
          logDelivery("outbound.completed", deliveryId, name, adapter.kind, () => ({ messageId: normalized.id }))
          return [undefined, { ...normalized, channel: name, deliveryId }]
        }
        catch (thrown) {
          if (pacing?.blocked) return [pacing.blocked, undefined]
          await pacing?.release()
          const cause = toError(thrown)
          logDelivery("outbound.failed", deliveryId, name, adapter.kind, () => ({ error: channelSendErrorMessage(cause) }))
          return [channelErrors.CHANNEL_SEND_FAILED({ cause, channel: name, kind: adapter.kind }), undefined]
        }
      }
      if (idempotencyKey === undefined || adapter.handlesIdempotencyKey) return await deliver()

      let failed: ChannelSendOutcome | undefined
      let delivered: ChannelSendResult | undefined
      try {
        const [held, receipt] = await store.withIdempotency(`channel:${JSON.stringify([name, idempotencyKey])}`, async () => {
          const result = await deliver()
          if (result[0]) throw (failed = result)[0]
          delivered = result[1]
          return replayReceipt(delivered)
        }, { ttl: idempotencyTtlSeconds })
        if (held && delivered) return [channelErrors.CHANNEL_RECEIPT_STORE_FAILED({ cause: held, channel: name, deliveryId: delivered.deliveryId }), undefined]
        if (held) return [channelErrors.CHANNEL_SEND_IN_PROGRESS({ cause: held, key: idempotencyKey }), undefined]
        return [undefined, delivered ?? receipt]
      }
      catch (cause) {
        if (delivered) return [channelErrors.CHANNEL_RECEIPT_STORE_FAILED({ cause, channel: name, deliveryId: delivered.deliveryId }), undefined]
        return failed ?? [channelErrors.CHANNEL_STORE_FAILED({ cause, channel: name }), undefined]
      }
    },
  }
}

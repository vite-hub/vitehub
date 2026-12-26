import { createMemoryLeaseStore, parseDuration, type Duration, type Lease, type Result } from "@vite-hub/runtime"
import { defineDriverCapabilities, unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { isRecord } from "@vite-hub/internal/object"

import { defineChannel, isChannelDefinition } from "./definition.ts"

import type { ChannelCapabilities } from "./capabilities.ts"
import type { ChannelAdapter, ChannelClient, ChannelClientFor, ChannelDefinitionOptions, ChannelEvent, ChannelEventJob, ChannelFirehoseItem, ChannelFirehoseOptions, ChannelFirehoseOutcome, ChannelHandler, ChannelMessageHandle, ChannelMessageOutcome, ChannelPullOptions, ChannelPullOutcome, ChannelPullPage, ChannelReceiveOutcome, ChannelReceiveResult, ChannelSendError, ChannelSendOutcome, ChannelSendReceipt, ChannelSendResult, ChannelStore } from "./types.ts"
import { channelErrors } from "./error-diagnostics.ts"
import { isReceiveData } from "./receive-data.ts"

const idempotencyTtl = "365d"
const reconnectMin = 1_000
const reconnectMax = 30_000
const cursorPersistInterval = 30_000

/** The cursors that a Channel keeps in its store. */
export interface ChannelKeptCursors {
  firehose?: string
  pull?: string
}

const cursorReaders = new WeakMap<object, () => Promise<ChannelKeptCursors>>()

/** Reads the firehose cursor and the pull cursor that a client from `createChannel()` keeps, from the store that the client uses. */
export async function readChannelCursors(channel: object): Promise<ChannelKeptCursors> {
  return await cursorReaders.get(channel)?.() ?? {}
}

const memoryKeys = new Map<string, { done: boolean, expiresAt: number, result?: unknown }>()
const memoryLeases = createMemoryLeaseStore()

const memoryStore: ChannelStore = {
  async withIdempotency<T>(key: string, fn: () => Promise<T>, { ttl }: { ttl: Duration }): Promise<Result<T>> {
    const now = Date.now()
    const held = memoryKeys.get(key)
    if (held && held.expiresAt > now) {
      if (!held.done) return [channelErrors.CHANNEL_SEND_IN_PROGRESS({ key }), undefined]
      // SAFETY: The entry stores the result of `fn` for this key.
      return [undefined, structuredClone(held.result) as T]
    }
    const claim = { done: false, expiresAt: Number.POSITIVE_INFINITY }
    memoryKeys.set(key, claim)
    try {
      const result = await fn()
      memoryKeys.set(key, { done: true, expiresAt: Date.now() + parseDuration(ttl, "ttl"), result })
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
    if (key === "id" || key === "recipient") continue
    unlessItThrows(() => {
      if (Object.prototype.propertyIsEnumerable.call(result, key)) entries.push([key, Reflect.get(result, key)])
    })
  }
  const normalized: ChannelSendReceipt = Object.fromEntries(entries)
  const id = unlessItThrows(() => Reflect.get(result, "id"))
  if (typeof id === "string") normalized.id = id
  const recipient = unlessItThrows(() => Reflect.get(result, "recipient"))
  if (typeof recipient === "string") normalized.recipient = recipient
  return normalized
}

function replayReceipt({ channel, deliveryId, id, recipient, raw }: ChannelSendResult): ChannelSendResult {
  const json = unlessItThrows(() => JSON.stringify(raw))
  const replayRaw: unknown = json === undefined ? undefined : JSON.parse(json)
  return {
    channel,
    deliveryId,
    ...(id === undefined ? {} : { id }),
    ...(recipient === undefined ? {} : { recipient }),
    ...(replayRaw === undefined ? {} : { raw: replayRaw }),
  }
}

function sendPacing(channel: string, ttl: Duration, store: ChannelStore) {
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

function failedResultError(value: unknown): unknown {
  if (!Array.isArray(value) || value.length !== 2 || value[1] !== undefined) return undefined
  const error: unknown = value[0]
  return error !== null && typeof error === "object" ? error : undefined
}

/** Runs the `on` handler of one event. A throw, or a returned failed `Result`, throws, so the Queue retries the job. */
export async function runChannelHandler(name: string, on: Readonly<Record<string, unknown>> | undefined, event: ChannelEvent): Promise<void> {
  const handler = on && Object.hasOwn(on, event.name) ? on[event.name] : undefined
  if (typeof handler !== "function") return
  // SAFETY: An `on` function is a ChannelHandler of the Channel's event data.
  const error = failedResultError(await (handler as ChannelHandler)(event, { channel: name }))
  if (error !== undefined) throw error
}

function readEvent(value: unknown): ChannelEvent | string {
  if (!isRecord(value)) return "an object"
  const { data, id, name } = value
  if (typeof name !== "string" || !name.trim()) return "an object with a non-empty `name`"
  if (typeof id !== "string" || !id.trim()) return "an object with a non-empty `id`"
  if (!unlessItThrows(() => isReceiveData(data))) return "an object with JSON-safe `data`"
  return { name, id, data }
}

function adapterCapabilities(adapter: ChannelAdapter<never, never, never>): ChannelCapabilities {
  if (adapter.channelCapabilities) return adapter.channelCapabilities
  const missing = (method: string) => `The "${adapter.kind}" adapter has no \`${method}()\`.`
  return defineDriverCapabilities(adapter.kind, {
    send: typeof adapter.send === "function",
    pull: typeof adapter.pull === "function",
    firehose: typeof adapter.firehose === "function",
    thread: true,
    update: typeof adapter.update === "function",
    delete: typeof adapter.delete === "function",
    react: typeof adapter.react === "function",
  }, {
    send: missing("send"),
    pull: missing("pull"),
    firehose: missing("firehose"),
    thread: "Channels passes `thread` to the adapter as is.",
    update: missing("update"),
    delete: missing("delete"),
    react: missing("react"),
  })
}

type MessageOperation = "update" | "delete" | "react"

function unsupportedAdapterOperation(capabilities: ChannelCapabilities, adapter: ChannelAdapter<never, never, never>, operation: "send" | "pull" | "firehose" | MessageOperation) {
  if (!capabilities[operation]) return unsupportedOperation("CHANNEL", capabilities, operation)
  if (typeof adapter[operation] !== "function") return unsupportedOperation("CHANNEL", capabilities, operation, `The "${adapter.kind}" adapter has no \`${operation}()\`.`)
}

function messageHandle(name: string, adapter: ChannelAdapter<never, never, never>, capabilities: ChannelCapabilities, id: string, options: unknown): ChannelMessageHandle<unknown> {
  const { kind } = adapter
  const invalid = (detail: string): ChannelMessageOutcome => [channelErrors.CHANNEL_INVALID_MESSAGE({ detail }), undefined]
  const run = async (operation: MessageOperation, call: () => unknown, problem?: string): Promise<ChannelMessageOutcome> => {
    if (typeof id !== "string" || !id) return invalid(`Channel "${name}" \`message(id)\` needs a non-empty message ID.`)
    if (options !== undefined && !isRecord(options)) return invalid(`Channel "${name}" \`message(id, options)\` options must be an object.`)
    const unsupported = unsupportedAdapterOperation(capabilities, adapter, operation)
    if (unsupported) return [unsupported, undefined]
    if (problem) return invalid(problem)
    try {
      const result = await call()
      const returned = result && typeof result === "object" ? normalizeSendReceipt(result) : {}
      return [undefined, { ...(returned.raw === undefined ? {} : { raw: returned.raw }), channel: name, id: returned.id ?? id }]
    }
    catch (thrown) {
      return [channelErrors.CHANNEL_MESSAGE_FAILED({ cause: toError(thrown), channel: name, kind, operation }), undefined]
    }
  }
  // SAFETY: ChannelClient types the message and the options as the arguments of the adapter's methods.
  const adapterOptions = (options ?? {}) as never
  // SAFETY: ChannelClient types the update message as the message of the adapter's `update()`.
  return {
    id,
    update: message => run("update", () => adapter.update!.call(adapter, id, message as never, adapterOptions),
      (typeof message === "string" ? message.trim().length > 0 : isRecord(message)) ? undefined : `Channel "${name}" \`message(id).update()\` needs non-empty text or an object that the adapter accepts.`),
    delete: () => run("delete", () => adapter.delete!.call(adapter, id, adapterOptions)),
    react: emoji => run("react", () => adapter.react!.call(adapter, id, emoji, adapterOptions),
      typeof emoji === "string" && emoji.trim() ? undefined : `Channel "${name}" \`message(id).react()\` needs a non-empty emoji.`),
  }
}

/** Options of `createChannel()`. */
export interface CreateChannelOptions {
  /** Where the send keys, the received event IDs, and the interval leases live. Defaults to process memory. */
  store?: ChannelStore
  /**
   * Sends one `receive()` event to the Queue that runs its `on` handler with `runChannelEvent()`. `vitehub()` sets it
   * to the `vitehub-channels` Queue when the app has a Queue. Without it, `receive()` runs the handler in the call.
   */
  enqueue?: (job: ChannelEventJob) => Promise<unknown>
}

function sleep(ms: number, signal?: AbortSignal): Promise<undefined> {
  if (signal?.aborted) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve(undefined)
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener("abort", done, { once: true })
  })
}

/** A client that sends and receives through the Channel's adapter. `useChannel()` returns the same client for discovered Channels. */
export function createChannel<TAdapter extends ChannelAdapter<never, never>>(
  name: string,
  definition: ChannelDefinitionOptions<TAdapter>,
  options?: CreateChannelOptions,
): ChannelClientFor<TAdapter>
export function createChannel(
  name: string,
  definition: ChannelDefinitionOptions<ChannelAdapter<never, never>>,
  options: CreateChannelOptions = {},
): ChannelClient<unknown, unknown, unknown, unknown> {
  const channel = isChannelDefinition(definition) ? definition : defineChannel(definition)
  const adapter: ChannelAdapter<never, never, never> = channel.adapter
  const capabilities = adapterCapabilities(adapter)
  const store = options.store ?? memoryStore
  const memoryCursors = new Map<string, string>()
  const cursors = store.cursors ?? { get: async (key: string) => memoryCursors.get(key), set: async (key: string, value: string) => void memoryCursors.set(key, value) }
  const cursorKey = `channel-cursor:${JSON.stringify([name])}`
  const firehoseKey = `channel-firehose:${JSON.stringify([name])}`
  const enqueue = options.enqueue

  const client = {
    name,
    capabilities,
    capabilitiesLoaded: true,
    async loadCapabilities(): ReturnType<ChannelClient["loadCapabilities"]> {
      return [undefined, capabilities]
    },
    message(id: string, messageOptions?: unknown): ChannelMessageHandle<unknown> {
      return messageHandle(name, adapter, capabilities, id, messageOptions)
    },
    async receive(raw: unknown): Promise<ChannelReceiveOutcome> {
      const invalid = (detail: string, cause?: unknown): ChannelReceiveOutcome => [channelErrors.CHANNEL_INVALID_RECEIVE({ cause, detail }), undefined]
      let value: unknown
      try {
        // SAFETY: ChannelClient types `raw` as the argument of the adapter's `receive()`.
        value = adapter.receive ? await adapter.receive.call(adapter, raw as never) : raw
      }
      catch (cause) {
        return invalid(`The "${adapter.kind}" adapter of Channel "${name}" could not read the event: ${channelSendErrorMessage(toError(cause))}`, cause)
      }
      if (value === undefined && adapter.receive) return [undefined, { channel: name, status: "ignored" }]
      const event = readEvent(value)
      if (typeof event === "string") {
        return invalid(adapter.receive
          ? `The "${adapter.kind}" adapter of Channel "${name}" must read the event into ${event}, or \`undefined\` to skip it.`
          : `Channel "${name}" receives ${event}, because its "${adapter.kind}" adapter has no \`receive()\`.`)
      }
      const received = { channel: name, id: event.id, name: event.name }
      const handler: unknown = channel.on && Object.hasOwn(channel.on, event.name) ? channel.on[event.name] : undefined
      if (handler === undefined) return [undefined, { ...received, status: "ignored" }]
      if (typeof handler !== "function") {
        return invalid(`The \`on\` target "${event.name}" of Channel "${name}" is a trigger. Use \`sendChannelTrigger()\` for a trigger, or make the target a function.`)
      }

      let ran = false
      let failed = false
      try {
        const [held, result] = await store.withIdempotency(`channel-event:${JSON.stringify([name, event.id])}`, async (): Promise<ChannelReceiveResult> => {
          ran = true
          try {
            if (enqueue) {
              const error = failedResultError(await enqueue({ channel: name, event }))
              if (error !== undefined) throw error
            }
            else await runChannelHandler(name, channel.on, event)
          }
          catch (cause) {
            failed = true
            throw cause
          }
          return { ...received, status: enqueue ? "queued" : "handled" }
        }, { ttl: idempotencyTtl })
        if (held && ran) return [channelErrors.CHANNEL_STORE_FAILED({ cause: held, channel: name }), undefined]
        if (held) return [channelErrors.CHANNEL_RECEIVE_IN_PROGRESS({ cause: held, channel: name, id: event.id }), undefined]
        return [undefined, ran ? result : { ...received, status: "duplicate" }]
      }
      catch (cause) {
        if (failed) return [channelErrors.CHANNEL_RECEIVE_FAILED({ cause, channel: name, name: event.name }), undefined]
        return [channelErrors.CHANNEL_STORE_FAILED({ cause, channel: name }), undefined]
      }
    },
    async pull(options: ChannelPullOptions = {}): Promise<ChannelPullOutcome> {
      const unsupported = unsupportedAdapterOperation(capabilities, adapter, "pull")
      if (unsupported) return [unsupported, undefined]
      const pull = adapter.pull!
      let kept: unknown
      if (options.cursor === undefined) {
        try {
          kept = await cursors.get(cursorKey)
        }
        catch (cause) {
          return [channelErrors.CHANNEL_STORE_FAILED({ cause, channel: name }), undefined]
        }
      }
      const since = typeof kept === "string" ? kept : options.cursor
      let page: ChannelPullPage
      try {
        page = await pull.call(adapter, since === undefined ? options : { ...options, cursor: since })
      }
      catch (cause) {
        return [channelErrors.CHANNEL_PULL_FAILED({ cause, channel: name, kind: adapter.kind }), undefined]
      }
      const results: ChannelReceiveResult[] = []
      for (const raw of page.events) {
        const [error, result] = await client.receive(raw)
        if (error) return [error, undefined]
        results.push(result)
      }
      if (options.cursor === undefined && page.cursor !== undefined && page.cursor !== kept) {
        try {
          await cursors.set(cursorKey, page.cursor)
        }
        catch (cause) {
          return [channelErrors.CHANNEL_STORE_FAILED({ cause, channel: name }), undefined]
        }
      }
      return [undefined, { channel: name, ...(page.cursor === undefined ? {} : { cursor: page.cursor }), results }]
    },
    async firehose(options: ChannelFirehoseOptions): Promise<ChannelFirehoseOutcome> {
      const unsupported = unsupportedAdapterOperation(capabilities, adapter, "firehose")
      if (unsupported) return [unsupported, undefined]
      const firehose = adapter.firehose!
      const { collections, onEvents, signal = new AbortController().signal, batchSize = 100 } = options
      const invalid = (detail: string): ChannelFirehoseOutcome => [channelErrors.CHANNEL_INVALID_FIREHOSE({ detail }), undefined]
      if (collections.length === 0) return invalid(`The firehose of Channel "${name}" needs at least one collection in \`collections\`.`)
      if (!Number.isSafeInteger(batchSize) || batchSize < 1) return invalid(`The \`batchSize\` of the firehose of Channel "${name}" must be a positive integer.`)
      const batchWait = parseDuration(options.batchWait ?? "1s", "batchWait")
      let cursor: string | undefined
      try {
        const kept = await cursors.get(firehoseKey)
        if (typeof kept === "string") cursor = kept
      }
      catch (cause) {
        return [channelErrors.CHANNEL_STORE_FAILED({ cause, channel: name }), undefined]
      }
      let persistedCursor = cursor
      let lastPersistedAt = Date.now()
      const persistCursor = async (force = false): Promise<ChannelFirehoseOutcome | undefined> => {
        if (cursor === undefined || cursor === persistedCursor) return
        const now = Date.now()
        if (!force && persistedCursor !== undefined && now - lastPersistedAt < cursorPersistInterval) return
        try {
          await cursors.set(firehoseKey, cursor)
        }
        catch (cause) {
          return [channelErrors.CHANNEL_STORE_FAILED({ cause, channel: name }), undefined]
        }
        persistedCursor = cursor
        lastPersistedAt = now
      }
      const flushCursorOnError = async (): Promise<void> => {
        if (cursor === undefined || cursor === persistedCursor) return
        try {
          await cursors.set(firehoseKey, cursor)
          persistedCursor = cursor
          lastPersistedAt = Date.now()
        }
        catch (cause) {
          console.warn(`[vitehub] Could not keep the firehose cursor of Channel "${name}" after a handler failure.`, cause)
        }
      }

      const startedAt = Date.now()
      let backoff = reconnectMin
      type FirehoseReadResult = { step: IteratorResult<ChannelFirehoseItem>, error?: undefined } | { error: unknown, step: undefined }
      while (!signal.aborted) {
        const connection = new AbortController()
        let batchTimer: ReturnType<typeof setTimeout> | undefined
        let checkpointTimer: ReturnType<typeof setTimeout> | undefined
        let batchDue = false
        let nextResult: FirehoseReadResult | undefined
        let nextWake: ((result: FirehoseReadResult | undefined) => void) | undefined
        const clearBatchTimer = () => {
          if (batchTimer !== undefined) {
            clearTimeout(batchTimer)
            batchTimer = undefined
          }
          batchDue = false
        }
        const clearCheckpointTimer = () => {
          if (checkpointTimer !== undefined) {
            clearTimeout(checkpointTimer)
            checkpointTimer = undefined
          }
        }
        const close = () => {
          const wake = nextWake
          clearBatchTimer()
          clearCheckpointTimer()
          nextWake = undefined
          wake?.(undefined)
          connection.abort()
        }
        signal.addEventListener("abort", close, { once: true })
        let iterator: AsyncIterator<ChannelFirehoseItem> | undefined
        let batch: unknown[] = []
        let batchCursor: string | undefined
        const flush = async (): Promise<ChannelFirehoseOutcome | undefined> => {
          if (batch.length === 0 || batchCursor === undefined) return
          clearCheckpointTimer()
          const events = batch
          const nextCursor = batchCursor
          batch = []
          batchCursor = undefined
          // A slow handler must not delay the previous successful batch's checkpoint.
          let checkpoint: ReturnType<typeof persistCursor> | undefined
          const timer = cursor === persistedCursor ? undefined : setTimeout(() => {
            checkpoint = persistCursor(true)
          }, Math.max(0, lastPersistedAt + cursorPersistInterval - Date.now()))
          try {
            await onEvents(events)
          }
          catch (cause) {
            clearTimeout(timer)
            if (checkpoint) await checkpoint
            await flushCursorOnError()
            return [channelErrors.CHANNEL_FIREHOSE_HANDLER_FAILED({ cause, channel: name }), undefined]
          }
          clearTimeout(timer)
          if (checkpoint) {
            const failed = await checkpoint
            if (failed) return failed
          }
          cursor = nextCursor
          return await persistCursor()
        }
        const startRead = () => {
          nextResult = undefined
          let pending: Promise<IteratorResult<ChannelFirehoseItem>>
          try {
            iterator ??= firehose.call(adapter, { collections, startedAt, ...(cursor === undefined ? {} : { cursor }), signal: connection.signal })[Symbol.asyncIterator]()
            pending = iterator.next()
          }
          catch (error) {
            nextResult = { error, step: undefined }
            return
          }
          pending.then(
            (step) => {
              const result: FirehoseReadResult = { step }
              if (nextWake) {
                const wake = nextWake
                nextWake = undefined
                wake(result)
              }
              else nextResult = result
            },
            (error: unknown) => {
              const result: FirehoseReadResult = { error, step: undefined }
              if (nextWake) {
                const wake = nextWake
                nextWake = undefined
                wake(result)
              }
              else nextResult = result
            },
          )
        }
        let dropped: unknown
        try {
          startRead()
          while (!signal.aborted) {
            if (cursor !== persistedCursor && checkpointTimer === undefined && !batchDue) {
              const deadline = lastPersistedAt + cursorPersistInterval
              const remaining = deadline - Date.now()
              if (remaining <= 0) {
                const failed = await persistCursor(true)
                if (failed) return failed
                continue
              }
              if (nextResult === undefined) {
                checkpointTimer = setTimeout(() => {
                  checkpointTimer = undefined
                  const wake = nextWake
                  nextWake = undefined
                  wake?.(undefined)
                }, remaining)
              }
            }
            let result: FirehoseReadResult | undefined
            if (!batchDue) {
              if (nextResult !== undefined) {
                result = nextResult
                nextResult = undefined
              }
              else {
                result = await new Promise<FirehoseReadResult | undefined>((resolve) => {
                  nextWake = resolve
                })
              }
            }
            if (signal.aborted) break
            if (result === undefined) {
              if (!batchDue) continue
              batchDue = false
              const failed = await flush()
              if (failed) return failed
              continue
            }
            const { step } = result
            if (!step) {
              dropped = result.error
              break
            }
            if (step.done) break
            startRead()
            const item = step.value
            if (!("event" in item)) {
              if (batch.length > 0 || item.cursor === cursor) continue
              cursor = item.cursor
              const failed = await persistCursor()
              if (failed) return failed
              if (cursor === persistedCursor) clearCheckpointTimer()
              continue
            }
            batch.push(item.event)
            batchCursor = item.cursor
            backoff = reconnectMin
            if (batch.length >= batchSize) {
              clearBatchTimer()
              const failed = await flush()
              if (failed) return failed
            }
            else if (batchTimer === undefined) {
              batchDue = false
              batchTimer = setTimeout(() => {
                batchTimer = undefined
                batchDue = true
                const wake = nextWake
                nextWake = undefined
                wake?.(undefined)
              }, batchWait)
            }
          }
        }
        finally {
          clearBatchTimer()
          clearCheckpointTimer()
          nextWake = undefined
          signal.removeEventListener("abort", close)
          connection.abort()
          try {
            await iterator?.return?.()
          }
          catch (cause) {
            console.warn(`[vitehub] Could not close the firehose iterator of Channel "${name}".`, cause)
          }
        }
        if (signal.aborted) break
        const failed = await flush()
        if (failed) return failed
        const persistFailed = await persistCursor(true)
        if (persistFailed) return persistFailed
        if (signal.aborted) break
        console.warn(`[vitehub] The firehose of Channel "${name}" closed. It reconnects in ${backoff} ms.`, ...(dropped === undefined ? [] : [dropped]))
        await sleep(backoff, signal)
        backoff = Math.min(backoff * 2, reconnectMax)
      }
      const persistFailed = await persistCursor(true)
      if (persistFailed) return persistFailed
      return [undefined, { channel: name, ...(cursor === undefined ? {} : { cursor }) }]
    },
    async send(message: unknown, options?: unknown): Promise<ChannelSendOutcome> {
      const invalid = (detail: string): ChannelSendOutcome => [channelErrors.CHANNEL_INVALID_SEND({ detail }), undefined]
      if (!(typeof message === "string" ? message.trim().length > 0 : isRecord(message))) {
        return invalid("Channel message must be non-empty text or an object that the adapter accepts.")
      }
      if (options !== undefined && !isRecord(options)) {
        return invalid(`Channel "${name}" send options must be an object.`)
      }
      const unsupported = unsupportedAdapterOperation(capabilities, adapter, "send")
      if (unsupported) return [unsupported, undefined]
      const send = adapter.send!
      const thread: unknown = options === undefined ? undefined : Reflect.get(options, "thread")
      if (thread !== undefined && !capabilities.thread) return [unsupportedOperation("CHANNEL", capabilities, "thread"), undefined]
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
          pacing = sendPacing(name, `${milliseconds}ms`, store)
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
          const error = channelErrors.CHANNEL_SEND_FAILED({ cause, channel: name, kind: adapter.kind })
          if ("isRetryable" in cause && cause.isRetryable === false) Object.assign(error, { isRetryable: false })
          return [error, undefined]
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
        }, { ttl: idempotencyTtl })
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
  cursorReaders.set(client, async () => {
    const [pull, firehose] = await Promise.all([cursors.get(cursorKey), cursors.get(firehoseKey)])
    return { ...(typeof firehose === "string" ? { firehose } : {}), ...(typeof pull === "string" ? { pull } : {}) }
  })
  return client
}

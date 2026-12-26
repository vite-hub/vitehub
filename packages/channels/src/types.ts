import type { Duration, LeaseStore, Result, ResultError } from "@vite-hub/runtime"
import type { OperationUnsupportedData } from "@vite-hub/runtime/capabilities"

import type { channelDefinitionBrand } from "./brand.ts"
import type { ChannelCapabilities } from "./capabilities.ts"

type MaybePromise<T> = T | Promise<T>

/** What an adapter's `send()` returns. */
export interface ChannelSendReceipt {
  /** The provider's message ID. Pass it to `message(id)`. */
  id?: string
  /** Where the adapter posted, such as a Chat SDK thread ID. Pass it to `message(id, { recipient })`. */
  recipient?: string
  raw?: unknown
}

/** What `send()` returns on success. */
export interface ChannelSendResult extends ChannelSendReceipt {
  channel: string
  /** A new ID for each send attempt, for logs. It does not deduplicate sends. */
  deliveryId: string
}

/** Codes of the errors that `send()` returns. */
export type ChannelErrorCode = "CHANNEL_DEFINITION_FAILED" | "CHANNEL_INVALID_SEND" | "CHANNEL_OPERATION_UNSUPPORTED" | "CHANNEL_RECEIPT_STORE_FAILED" | "CHANNEL_SEND_FAILED" | "CHANNEL_SEND_IN_PROGRESS" | "CHANNEL_SEND_PACED" | "CHANNEL_STORE_FAILED"

/** Codes of the errors that `receive()` and `pull()` return. */
export type ChannelReceiveErrorCode = "CHANNEL_DEFINITION_FAILED" | "CHANNEL_INVALID_RECEIVE" | "CHANNEL_OPERATION_UNSUPPORTED" | "CHANNEL_PULL_FAILED" | "CHANNEL_RECEIVE_FAILED" | "CHANNEL_RECEIVE_IN_PROGRESS" | "CHANNEL_STORE_FAILED"

/** Codes of the errors that the methods of `message(id)` return. */
export type ChannelMessageErrorCode = "CHANNEL_DEFINITION_FAILED" | "CHANNEL_INVALID_MESSAGE" | "CHANNEL_MESSAGE_FAILED" | "CHANNEL_OPERATION_UNSUPPORTED"

/** The error of an operation that the Channel's adapter cannot run. `data.reason` says why. */
export type ChannelOperationUnsupportedError = ResultError<"CHANNEL_OPERATION_UNSUPPORTED", OperationUnsupportedData>

/** What `receive()` returns on success. */
export interface ChannelReceiveResult {
  channel: string
  /** The event ID. Absent when the adapter skipped the event. */
  id?: string
  /** The event name. Absent when the adapter skipped the event. */
  name?: string
  /**
   * `queued`: the `vitehub-channels` Queue runs the `on` handler, and retries it when it throws. `handled`: the handler
   * ran in the call, because the app has no Queue. `duplicate`: an earlier `receive()` took the same event ID.
   * `ignored`: the adapter skipped the event, or no `on` handler takes its name.
   */
  status: "duplicate" | "handled" | "ignored" | "queued"
}

/** What `receive()` returns: `[undefined, result]` or `[error, undefined]`. */
export type ChannelReceiveOutcome = Result<ChannelReceiveResult, ChannelReceiveErrorCode>

/** The options of `pull()`. */
export interface ChannelPullOptions {
  /** The `cursor` that the last `pull()` returned. Without it, the Channel reads the cursor that it kept, and keeps the next one. */
  cursor?: string
  /** The most events that the adapter reads in one page. */
  limit?: number
}

/** What an adapter's `pull()` reads: raw events, oldest first, as the adapter's `receive()` takes them. */
export interface ChannelPullPage {
  events: unknown[]
  /** Pass it to the next `pull()`. It stays the same when the adapter found no new events. */
  cursor?: string
}

/** What `pull()` returns on success. */
export interface ChannelPullResult {
  channel: string
  /** Pass it to the next `pull()`. */
  cursor?: string
  /** One result for each pulled event, in the order that the adapter read them. */
  results: ChannelReceiveResult[]
}

/** What `pull()` returns: `[undefined, result]` or `[error, undefined]`. */
export type ChannelPullOutcome = Result<ChannelPullResult, ChannelReceiveErrorCode>

/** What an adapter's `firehose()` takes for one connection. */
export interface ChannelFirehoseConnectOptions {
  /** Unix time in milliseconds when this run started. It stays the same across reconnects. */
  startedAt?: number
  /** The record collections to read, such as `"app.bsky.feed.post"`. */
  collections: readonly string[]
  /** Start after this cursor. Without it, start at the live tail. */
  cursor?: string
  /** Close the connection and end the iteration when it aborts. */
  signal: AbortSignal
}

/**
 * One event of an adapter's `firehose()`, with the cursor to resume after it. An item without `event` is a start
 * position: the Channel keeps it before the first batch, so a failed first batch comes again.
 */
export type ChannelFirehoseItem<TEvent = unknown> = { cursor: string, event: TEvent } | { cursor: string }

/** The options of `firehose()`. */
export interface ChannelFirehoseOptions<TEvent = unknown> {
  /** The record collections to read, such as `["app.bsky.feed.post"]`. */
  collections: readonly string[]
  /**
   * Takes each batch of events, oldest first. The Channel keeps the cursor of the batch only after it resolves. When it
   * throws, `firehose()` returns `CHANNEL_FIREHOSE_HANDLER_FAILED`, and the next run reads the batch again.
   */
  onEvents: (events: TEvent[]) => unknown
  /**
   * Stops the firehose. Pass the `signal` of a Daemon. Events that no batch took yet come again on the next run. Without
   * it, `firehose()` runs until the handler or the store fails.
   */
  signal?: AbortSignal
  /** The most events in one batch. Defaults to `100`. */
  batchSize?: number
  /** How long a batch waits for more events before `onEvents` takes it, such as `"500ms"`. Defaults to `"1s"`. */
  batchWait?: Duration
}

/** What `firehose()` returns when its `signal` aborts. */
export interface ChannelFirehoseResult {
  channel: string
  /** The cursor of the last batch that `onEvents` took. */
  cursor?: string
}

/** Codes of the errors that `firehose()` returns. */
export type ChannelFirehoseErrorCode = "CHANNEL_DEFINITION_FAILED" | "CHANNEL_FIREHOSE_HANDLER_FAILED" | "CHANNEL_INVALID_FIREHOSE" | "CHANNEL_OPERATION_UNSUPPORTED" | "CHANNEL_STORE_FAILED"

/** What `firehose()` returns: `[undefined, result]` after `signal` aborts, or `[error, undefined]`. */
export type ChannelFirehoseOutcome = Result<ChannelFirehoseResult, ChannelFirehoseErrorCode>

/** The Queue job that runs one `on` handler. `runChannelEvent()` runs it. */
export interface ChannelEventJob {
  channel: string
  event: ChannelEvent
}

/** Options of `send()` that every Channel accepts, next to the options of its adapter. The adapter also receives them. */
export interface ChannelDeliveryOptions {
  /**
   * Channels-managed keys replay the first receipt for one year without calling the adapter. A failed send frees
   * the key. Adapters with `handlesIdempotencyKey: true` manage their own keys and receive a separate call for
   * each send, with a new `deliveryId` in the Channel receipt even if the adapter reuses a provider receipt.
   */
  idempotencyKey?: string
  /** Spaces new sends through this Channel, such as `"15m"`. A failed send frees the lease. */
  interval?: Duration
}

/** A new send blocked by the interval of an earlier send. */
export interface ChannelSendPacedError extends ResultError<"CHANNEL_SEND_PACED"> {
  /** Seconds until the interval ends. For Queue retries, cap each delay at 3600 seconds. */
  readonly retryAfter: number
}

/** The error that `send()` returns. Check `error.code` to read `retryAfter` on `CHANNEL_SEND_PACED`. */
export type ChannelSendError = ResultError<Exclude<ChannelErrorCode, "CHANNEL_OPERATION_UNSUPPORTED" | "CHANNEL_SEND_PACED">> | ChannelOperationUnsupportedError | ChannelSendPacedError

/** What `send()` returns: `[undefined, receipt]` or `[error, undefined]`. */
export type ChannelSendOutcome<TReceipt extends ChannelSendReceipt = ChannelSendReceipt> = [error: ChannelSendError, data: undefined] | [error: undefined, data: ChannelSendResult & TReceipt]

/**
 * Where Channels keeps send keys, received event IDs, pull cursors, and interval leases. With a Database, servers share them.
 * Otherwise, they live in memory.
 */
export interface ChannelStore {
  /**
   * Runs `fn` once for `key` and stores its JSON result for `ttl`. A repeat gets the stored result. A repeat
   * while `fn` runs gets an error. When `fn` throws, the key is free again. `withIdempotency()` of
   * `vite-hub/database` has this contract.
   */
  withIdempotency: <T>(key: string, fn: () => Promise<T>, options: { ttl: Duration }) => Promise<Result<T>>
  /** The leases that space sends, such as `useLeases()` from `vite-hub/database`. Defaults to memory. */
  useLeases?: () => LeaseStore
  /** Keeps the cursor of each `pull()`, such as `useScheduleStorage()` from `vite-hub/database`. Defaults to memory. */
  cursors?: { get: (key: string) => Promise<unknown>, set: (key: string, value: string) => Promise<void> }
}

/**
 * The connection of a Channel to one platform, such as Slack, Teams, Stripe, or your own API.
 * `send` sends one outbound message. Adapters that receive messages carry more data that the Agent package reads.
 */
export interface ChannelAdapter<TSendOptions = never, TMessage = string, TMessageOptions = never, TUpdateMessage = TMessage> {
  /** The platform, such as `"slack"` or `"stripe"`. Logs and the Console show it. */
  readonly kind: string
  /**
   * What the adapter can do, from `defineDriverCapabilities()`. `useChannel(name).capabilities` returns it. Without it,
   * each flag tells whether the adapter has the method of the same name, and `thread` is `true`, because Channels then
   * passes `thread` to the adapter as is.
   */
  readonly channelCapabilities?: ChannelCapabilities
  /**
   * Sends one message: text, or any object that the adapter accepts, such as a card. Without it,
   * `useChannel(name).send()` returns `CHANNEL_OPERATION_UNSUPPORTED`.
   */
  send?: (message: TMessage, options: TSendOptions) => MaybePromise<ChannelSendReceipt>
  /**
   * The adapter deduplicates `idempotencyKey` itself, as the chat adapters do. Channels then passes the key to the
   * adapter and does not store it.
   */
  readonly handlesIdempotencyKey?: boolean
  /** For adapters that own idempotency: await `beforePost` once before a new post, and skip it on receipt replays. */
  sendPaced?: (message: TMessage, options: TSendOptions, beforePost: () => Promise<void>) => MaybePromise<ChannelSendReceipt>
  /**
   * Reads one raw platform event that server code gives to `useChannel(name).receive(raw)`, such as a post from a
   * firehose. Return `{ name, id, data }`, or `undefined` to skip the event. Without it, `receive()` takes
   * `{ name, id, data }` as is. In both cases `data` must use JSON values that round-trip without loss.
   */
  receive?: (raw: never) => MaybePromise<ChannelEvent | undefined>
  /**
   * Reads the raw events that the platform has kept since `cursor`, such as a notification list, for a Schedule that
   * reconciles what a live feed missed. `useChannel(name).pull()` gives each event to `receive()`.
   */
  pull?: (options: ChannelPullOptions) => MaybePromise<ChannelPullPage>
  /**
   * Opens one live connection to the platform's event stream and yields its events after `cursor`, oldest first. The
   * iteration ends or throws when the connection closes. `useChannel(name).firehose()` reconnects and keeps the cursor.
   */
  firehose?: (options: ChannelFirehoseConnectOptions) => AsyncIterable<ChannelFirehoseItem>
  /** Edits the message `id` to `message`. `useChannel(name).message(id, options).update(message)` calls it. */
  update?: (id: string, message: TUpdateMessage, options: TMessageOptions) => MaybePromise<ChannelSendReceipt>
  /** Removes the message `id`. A message that the platform no longer has counts as removed. */
  delete?: (id: string, options: TMessageOptions) => MaybePromise<void>
  /** Adds the reaction `emoji`, such as `"thumbs_up"` or `"👍"`, to the message `id`. */
  react?: (id: string, emoji: string, options: TMessageOptions) => MaybePromise<void>
}

/** The request of an inbound webhook, as the adapter's `event` and `id` functions receive it. */
export interface ChannelWebhookRequest {
  /** Header names are lowercase. */
  headers: Record<string, string>
  method: string
  url: string
}

/**
 * A secret that verifies inbound webhooks. A string is the name of the server variable that holds the secret, such as
 * `"STRIPE_WEBHOOK_SECRET"`, as in Webhooks. A function returns the value and runs for each request. When it returns
 * `false`, that request is not verified. When the variable or the function has no secret, the webhook answers with an
 * error and does not run the target.
 */
export type ChannelWebhookSecret =
  | string
  | { unseal: () => string }
  | (() => MaybePromise<string | { unseal: () => string } | false | undefined>)

/** How an inbound webhook proves that the provider sent it. The names follow `defineWebhook({ signature })`. */
export type ChannelWebhookSignature =
  /** `Authorization: Bearer <secret>`, compared in constant time. */
  | "bearer"
  /** `header` carries the secret itself, compared in constant time. Set `header`. */
  | "token"
  /** `X-Hub-Signature-256: sha256=<HMAC-SHA256 of the body>`. */
  | "github"
  /** `Stripe-Signature: t=<time>,v1=<HMAC-SHA256 of "<time>.<body>">`, at most 5 minutes old. */
  | "stripe"
  | {
    /** `header` carries `prefix` followed by the HMAC-SHA256 of the raw body. */
    type: "hmac-sha256"
    /** Digest encoding in the header. Defaults to `"hex"`. */
    encoding?: "hex" | "base64"
    /** Text before the digest, such as `"sha256="`. */
    prefix?: string
    /** How `secret` encodes the key. Defaults to `"utf8"`. */
    secretEncoding?: "utf8" | "base64"
  }
  | {
    type: "stripe"
    /** Maximum age of the signed timestamp, such as `"10m"`. Defaults to `"5m"`. */
    tolerance?: Duration
  }
  | {
    verify: (input: { header: string, rawBody: Uint8Array, request: Request, secret: string }) => MaybePromise<boolean>
  }

/** The options of `webhook()` that are not about verification. */
export interface WebhookAdapterBaseOptions<TData = unknown> {
  /**
   * The provider name that logs and the Console show. Defaults to `"webhook"`.
   */
  kind?: string
  /**
   * Another route for the webhook, next to `/_vitehub/channels/<name>`. ViteHub reads it from the source, so it
   * must be a string literal.
   */
  path?: string
  /** More routes, such as an old URL that the provider still calls. String literals. */
  aliases?: string[]
  /** The name of the event in a request, which selects the `on` target. Defaults to `"webhook"`. */
  event?: (payload: TData, request: ChannelWebhookRequest) => string | undefined
  /** The provider's delivery ID, which deduplicates retries. Defaults to the SHA-256 of the body. */
  id?: (payload: TData, request: ChannelWebhookRequest) => string | undefined
  /**
   * The State and queue scope of the webhook. Set it to an old scope to keep queued deliveries, cursors, and Channel
   * State when a Channel moves. Needs `@vite-hub/agent`.
   */
  stateScope?: string
  /** Rejects requests with 503 unless the Agent State is durable. Needs `@vite-hub/agent`, or the build fails. */
  durableState?: boolean
  /**
   * How long the route can take to answer, such as `"10s"`. Defaults to `"5s"`. `false` waits for admission. Needs
   * `@vite-hub/agent`, or the build fails.
   */
  ackTimeout?: Duration | false
}

/**
 * How `webhook()` checks that the provider sent a request. Set `signature` and `secret` together. To accept
 * requests that anyone can send, set `secret: false` and no `signature`.
 */
export type WebhookAdapterVerification =
  | {
    signature: Exclude<ChannelWebhookSignature, "token">
    secret: ChannelWebhookSecret
    /** The header that carries the signature. Each `signature` has a default. */
    header?: string
  }
  | {
    signature: "token"
    secret: ChannelWebhookSecret
    /** The header that carries the secret. */
    header: string
  }
  | {
    signature?: undefined
    /** Accepts requests without verification. Anyone who knows the URL can send events. */
    secret: false
    header?: undefined
  }

/** Options of `webhook()`. */
export type WebhookAdapterOptions<TData = unknown> = WebhookAdapterBaseOptions<TData> & WebhookAdapterVerification

declare const channelEventData: unique symbol

/** An adapter that receives webhooks from an HTTP sender, from `webhook()` or `stripe()`. */
export interface WebhookChannelAdapter<TData = unknown> extends ChannelAdapter {
  readonly webhook: Readonly<Omit<WebhookAdapterBaseOptions<TData>, "kind"> & WebhookAdapterVerification>
  /** Carries the payload type to `on` handlers. Never set at runtime. */
  readonly [channelEventData]?: TData
}

/** One inbound event, as an `on` handler receives it. */
export interface ChannelEvent<TData = unknown> {
  /** The event name, such as `"checkout.session.completed"`. */
  name: string
  /** The provider's event or delivery ID. A second event with this ID is a duplicate. */
  id: string
  /** The parsed JSON body of a webhook, or the data that the adapter's `receive()` returns. */
  data: TData
}

/** The second argument of an `on` handler. */
export interface ChannelHandlerContext {
  /** The Channel name. */
  channel: string
}

/**
 * Handles one inbound event after ViteHub stored the delivery. A throw or a returned failed `Result`, such as the
 * result of `useQueue(name).send()`, retries the delivery.
 */
export type ChannelHandler<TData = unknown> = (event: ChannelEvent<TData>, context: ChannelHandlerContext) => unknown

/**
 * A trigger from `defineChannelTrigger()` in `vite-hub/channels`. It decides the delivery ID, `serialize`,
 * `debounce`, and the task or Agent that runs each delivery.
 */
export interface ChannelTrigger {
  invoke: (...args: never[]) => unknown
}

/** The target of one inbound event. */
export type ChannelTarget<TData = unknown> = ChannelHandler<TData> | ChannelTrigger

type AdapterEventData<TAdapter> = ChannelAdapter<never, never> extends TAdapter ? never : TAdapter extends WebhookChannelAdapter<infer TData>
  ? TData
  : TAdapter extends { receive?: (raw: never) => MaybePromise<ChannelEvent<infer TData> | undefined> } ? TData : unknown

/**
 * More Channel options from other packages. `@vite-hub/agent` adds the options that Agents read, such as
 * `instructions`.
 */
export interface ChannelExtensionOptions {}

export interface ChannelDefinitionOptions<TAdapter extends ChannelAdapter<never, never> = ChannelAdapter<never, never>> extends ChannelExtensionOptions {
  /** The connection, such as `stripe()`, `webhook()`, or `slack()` from `vite-hub/channels/adapters`, or `{ kind, send }`. */
  adapter: TAdapter
  /** Inbound targets by event name: a handler, or a trigger from `defineChannelTrigger()`. */
  on?: Record<string, ChannelTarget<AdapterEventData<TAdapter>>>
}

/** A Channel from `defineChannel()`. */
export type ChannelDefinition<TAdapter extends ChannelAdapter<never, never> = ChannelAdapter<never, never>> = ChannelDefinitionOptions<TAdapter> & {
  readonly [channelDefinitionBrand]: true
}

/** Channel modules by name. Each entry loads a module whose default export is a Channel Definition. */
export interface ChannelDefinitionRegistry {
  [name: string]: () => Promise<unknown>
}

/**
 * Returns the Channel adapter, or the Channel Definition, that an Agent defines inline under this name, or
 * `undefined`. `@vite-hub/agent` generates it from the discovered Agents.
 */
export type AgentChannelLoader = (name: string) => Promise<unknown>

export interface DiscoveredChannelDefinition {
  handler: string
  name: string
  source: "server-channels" | "vite-suffix"
}

/** What `receive()` takes: the argument of the adapter's `receive()`, or else `{ name, id, data }`. */
export type ChannelInboundEvent<TAdapter> = TAdapter extends { receive?: infer TReceive }
  ? NonNullable<TReceive> extends (raw: infer TRaw) => unknown ? [TRaw] extends [never] ? unknown : TRaw : ChannelEvent
  : ChannelEvent

/** The options of the adapter's `send()`. */
export type ChannelSendOptions<TAdapter> = TAdapter extends { send?: (message: never, options: infer TOptions) => unknown } ? TOptions : never

/** The message of the adapter's `send()`: text, or what else the adapter accepts, such as a Chat SDK card. */
export type ChannelMessage<TAdapter> = TAdapter extends { send?: infer TSend }
  ? NonNullable<TSend> extends (message: infer TMessage, options: never) => unknown ? TMessage : string
  : string

type SendArguments<TOptions> = [TOptions] extends [never]
  ? [options?: Record<string, unknown> & ChannelDeliveryOptions]
  : undefined extends TOptions ? [options?: TOptions & ChannelDeliveryOptions] : [options: TOptions & ChannelDeliveryOptions]

/** The options of `message(id)`: what the adapter's `update`, `delete`, and `react` take, such as `{ recipient }`. */
export type ChannelMessageOptions<TAdapter> = MessageOperationOptions<TAdapter, "update", "2">
  & MessageOperationOptions<TAdapter, "delete", "1">
  & MessageOperationOptions<TAdapter, "react", "2">

type MessageOperationOptions<TAdapter, TOperation extends PropertyKey, TIndex extends string> = TOperation extends keyof TAdapter
  ? NonNullable<TAdapter[TOperation]> extends (...args: infer TArguments) => unknown
    ? TIndex extends keyof TArguments ? TArguments[TIndex] : unknown
    : unknown
  : unknown

type ChannelUpdateMessage<TAdapter> = TAdapter extends { update?: (id: string, message: infer TUpdate, options: never) => unknown } ? TUpdate : ChannelMessage<TAdapter>

type ReceiptOf<TAdapter, TMethod extends PropertyKey> = TMethod extends keyof TAdapter
  ? NonNullable<TAdapter[TMethod]> extends (...args: never[]) => infer TReceipt ? Awaited<TReceipt> : never
  : never

type GuaranteedReceipt<TReceipt> = {
  [TKey in "id" | "recipient" as [TReceipt] extends [never] ? never : [TReceipt] extends [Record<TKey, string>] ? TKey : never]: string
}

type ChannelFirehoseEvent<TAdapter> = TAdapter extends { firehose?: (options: never) => AsyncIterable<infer TItem> } ? TItem extends { event: infer TEvent } ? TEvent : never : unknown

export type ChannelClientFor<TAdapter> = ChannelClient<ChannelSendOptions<TAdapter>, ChannelMessage<TAdapter>, ChannelInboundEvent<TAdapter>, ChannelMessageOptions<TAdapter>, ChannelUpdateMessage<TAdapter>, GuaranteedReceipt<ReceiptOf<TAdapter, "send"> | ReceiptOf<TAdapter, "sendPaced">>, ChannelFirehoseEvent<TAdapter>>

type MessageArguments<TOptions> = [TOptions] extends [never]
  ? [options?: Record<string, unknown>]
  : undefined extends TOptions ? [options?: TOptions] : [options: TOptions]

/** What the methods of `message(id)` return on success. */
export interface ChannelMessageResult {
  channel: string
  /** The provider's message ID. */
  id: string
  raw?: unknown
}

/** The error that the methods of `message(id)` return. */
export type ChannelMessageError = ResultError<Exclude<ChannelMessageErrorCode, "CHANNEL_OPERATION_UNSUPPORTED">> | ChannelOperationUnsupportedError

/** What the methods of `message(id)` return: `[undefined, result]` or `[error, undefined]`. */
export type ChannelMessageOutcome = [error: ChannelMessageError, data: undefined] | [error: undefined, data: ChannelMessageResult]

/** One sent message. `capabilities.update`, `delete`, and `react` tell which methods the adapter supports. */
export interface ChannelMessageHandle<TMessage = string> {
  readonly id: string
  /** Edits the message to `message`. */
  update: (message: TMessage) => Promise<ChannelMessageOutcome>
  /** Removes the message. A message that the platform no longer has counts as removed. */
  delete: () => Promise<ChannelMessageOutcome>
  /** Adds the reaction `emoji`, such as `"thumbs_up"` or `"👍"`. */
  react: (emoji: string) => Promise<ChannelMessageOutcome>
}

/** The built-in adapters whose flags the build knows before the Channel loads. */
export type KnownChannelAdapter = "bluesky" | "stripe" | "webhook"

export interface ChannelClient<TSendOptions = never, TMessage = string, TEvent = ChannelEvent, TMessageOptions = never, TUpdateMessage = TMessage, TReceipt extends ChannelSendReceipt = ChannelSendReceipt, TFirehoseEvent = unknown> {
  readonly name: string
  /**
   * What the Channel's adapter can do. An operation whose flag is `false` returns `CHANNEL_OPERATION_UNSUPPORTED` with
   * the reason. It is right on the first read for a Channel that calls `webhook()`, `stripe()` or `bluesky()`. For
   * another adapter, each flag is `false` until the Channel loads: `await loadCapabilities()` reads the real flags.
   */
  readonly capabilities: ChannelCapabilities
  /** `false` while `capabilities` is the placeholder, `true` when it reports the adapter. */
  readonly capabilitiesLoaded: boolean
  /** Loads the adapter's capabilities without calling an operation. */
  loadCapabilities: () => Promise<Result<ChannelCapabilities, "CHANNEL_DEFINITION_FAILED">>
  /**
   * The message `id` from the receipt of `send()`. Chat adapters also need `{ recipient }`, the `recipient` of the
   * receipt.
   *
   * ```ts
   * const [error, sent] = await channel.send("Drafting…", { recipient })
   * if (error) throw error
   * if (sent.id) await channel.message(sent.id, { recipient: sent.recipient }).update("Done")
   * ```
   */
  message: (id: string, ...options: MessageArguments<TMessageOptions>) => ChannelMessageHandle<TUpdateMessage>
  send: (message: TMessage, ...options: SendArguments<TSendOptions>) => Promise<ChannelSendOutcome<TReceipt>>
  /**
   * Gives the Channel one inbound event from server code, such as a Daemon that reads a firehose or a Schedule that
   * pulls notifications. The adapter reads it, and a second event with the same ID is a `duplicate`. The `on` handler
   * runs through the `vitehub-channels` Queue when configured. The normalized event's `data` must be JSON-safe,
   * whether the handler runs inline or through the Queue.
   */
  receive: (event: TEvent) => Promise<ChannelReceiveOutcome>
  /**
   * Reads the events that the adapter's `pull()` finds since `cursor`, and gives each one to `receive()`. Keep the
   * returned `cursor` for the next call. Events that an earlier `receive()` took are `duplicate`. Without a `pull()` on
   * the adapter, it returns `CHANNEL_OPERATION_UNSUPPORTED`.
   */
  pull: (options?: ChannelPullOptions) => Promise<ChannelPullOutcome>
  /**
   * Reads the adapter's live event stream until `signal` aborts, for a Daemon. It gives batches to `onEvents` and advances
   * the in-memory cursor after each successful batch. It saves progress every 30 seconds and before reconnecting
   * or stopping. Make handlers safe to replay because a crash can repeat batches since the last checkpoint.
   * It reconnects with backoff when the connection drops. Without a `firehose()` on the
   * adapter, it returns `CHANNEL_OPERATION_UNSUPPORTED`.
   *
   * ```ts
   * export default defineDaemon({
   *   run: async ({ signal }) => {
   *     const [error] = await useChannel('bluesky').firehose({ collections: ['app.bsky.feed.post'], onEvents: savePosts, signal })
   *     if (error) throw error
   *   },
   * })
   * ```
   */
  firehose: (options: ChannelFirehoseOptions<TFirehoseEvent>) => Promise<ChannelFirehoseOutcome>
}

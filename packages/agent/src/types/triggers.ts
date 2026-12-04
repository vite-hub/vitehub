/**
 * Trigger, webhook, channel dispatch, channel state, and channel pull types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { AgentPublicError } from "../agent-error.ts"
import type { ReplayChannelResult } from "../channel-replay.ts"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { MaybePromise, MaybeResolvable, Duration } from "@vite-hub/runtime"
import type { WorkspaceName } from "@vite-hub/workspace"
import type { StateAdapter } from "chat"
import type { AgentCapabilityDefinition } from "./capabilities.ts"
import type { AgentChannelDeliveryEffectIntent, AgentChannelDeliveryFinishEffect } from "./channel-delivery.ts"
import type { AgentChannelDefinition } from "./chat.ts"
import type { AgentInput } from "./definition.ts"
import type { AgentCallbackContext, AgentHealthDescriptor, AgentInvoker, AgentRunInput, AgentRuntimeConfig } from "./runtime.ts"
import type { AgentRunMetadata } from "./telemetry.ts"

export interface AgentTriggerRunInvokeResult<CALL_OPTIONS = unknown> {
  delivery?: {
    effects?: AgentChannelDeliveryEffectIntent | readonly AgentChannelDeliveryEffectIntent[]
    finishEffects?: AgentChannelDeliveryFinishEffect | readonly AgentChannelDeliveryFinishEffect[]
  }
  input: AgentRunInput<CALL_OPTIONS>
  /**
   * JSON data that identifies the triggering Channel message.
   * Message methods receive it as `context.message`; hooks read it as `event.message.data`.
   */
  message?: unknown
  metadata?: Record<string, unknown>
  run?: AgentRunMetadata
  /**
   * Key of one of the trigger's `tasks`. The task runs instead of the Agent that owns the trigger.
   * The webhook queue stores the key with the accepted input, so a restart runs the same task.
   */
  task?: string
  webhook?: AgentWebhookInvocationOwnership<CALL_OPTIONS>
}

interface AgentWebhookInvocationOwnershipBase {
  concurrencyGroup?: string
  concurrencyTtlMs?: number
  /**
   * Waits `delayMs` before the queued delivery runs. A later delivery with the same `key` replaces a
   * queued one that has not started, and its own wait starts again. Not available with `busy: "steer"`.
   */
  debounce?: { delayMs: number, key: string }
  /**
   * Provider delivery ID. It deduplicates retried deliveries. On a Channel trigger, an unset `run.runId` defaults to it
   * and an unset `run.channelId` to the Channel.
   *
   * When a webhook route runs the trigger, it defaults to the SHA-256 (hex) of the raw request body, so a retried
   * identical body is the same delivery. Set it when the provider sends an event ID, or when two different events can
   * have the same body.
   */
  deliveryId?: string
  /**
   * The HTTP answer for an accepted, queued, steered or duplicate delivery, sent after the delivery is admitted.
   * Defaults to the JSON receipt. Busy and error answers keep their own. Never persisted with a queued delivery.
   */
  response?: Response
}

export type AgentWebhookInvocationOwnership<CALL_OPTIONS = unknown> = AgentWebhookInvocationOwnershipBase & (
  | { busy: "steer", concurrencyKey: string, concurrencyLimit: number, rehydrate?: () => MaybePromise<AgentWebhookRehydrateResult<CALL_OPTIONS>>, serialize?: undefined }
  | { busy?: undefined, concurrencyKey?: string, concurrencyLimit: number, rehydrate?: () => MaybePromise<AgentWebhookRehydrateResult<CALL_OPTIONS>>, serialize?: undefined }
  | { busy?: undefined, concurrencyKey?: string, concurrencyLimit?: undefined, rehydrate?: never, serialize?: undefined }
  | {
    busy?: "steer"
    concurrencyKey?: undefined
    concurrencyLimit?: undefined
    rehydrate?: () => MaybePromise<AgentWebhookRehydrateResult<CALL_OPTIONS>>
    /** Queues the delivery and runs it only when no other delivery with this key runs. Same as `{ concurrencyKey: key, concurrencyLimit: 1 }`. */
    serialize: string
  }
)

type AgentWebhookRehydrateResult<CALL_OPTIONS = unknown> =
  | (Omit<AgentTriggerRunInvokeResult<CALL_OPTIONS>, "webhook"> & { webhook: AgentWebhookInvocationOwnership<CALL_OPTIONS> })
  | Response

export type AgentTriggerInvokeResult<CALL_OPTIONS = unknown> =
  | AgentTriggerRunInvokeResult<CALL_OPTIONS>
  | Response

/**
 * The secret of a webhook registration. A string is the name of the server variable that holds the secret, such as
 * `"GITHUB_WEBHOOK_SECRET"`, as in Webhooks and Channels. A callback, or an object with its own `resolve` method,
 * returns the secret for each request. Inherited `resolve` methods, including class prototype methods, are rejected.
 * Use an object literal or a class field such as `resolve = (context) => secret`. Resolvers must return a string, a
 * sealed Server Env secret (`{ unseal() }`), `false` to disable verification, or `undefined`. `false` accepts unsigned
 * requests on purpose.
 */
export type AgentWebhookSecret<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  MaybeResolvable<string | { unseal: () => string } | false | undefined, AgentCallbackContext<TRuntimeConfig>>

export interface AgentWebhookRegistrationDefinition<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  /**
   * How long the route can take to answer, in milliseconds from the request's arrival. Defaults to 5000.
   * `false` waits for admission. Chat message webhooks always wait.
   *
   * With durable webhook State, the route stores the verified request at `<scope>inbox:<delivery ID or body SHA-256>`
   * before `invoke` runs. If admission still runs at the budget, the route answers
   * `202 { accepted: true, deferred: true, ok: true }` and admission finishes in the background. The provider then
   * does not get the trigger's own answer, such as `ignored()` or a returned `Response`. The row is removed when
   * admission settles. At startup, the next process sends a row that did not settle, or that ended in a 5xx, through
   * the route again with its signature checked again, for at most 3 admissions in total.
   */
  ackTimeoutMs?: number | false
  adapter?: string
  /**
   * More paths that reach this registration, such as an old URL that a provider still calls. In a Channel module
   * in `server/channels`, ViteHub reads them from the source, so they must be string literals.
   */
  aliases?: string[]
  channelId?: string
  durableState?: boolean
  id?: string
  method?: "POST" | (string & {})
  /**
   * The webhook route. In a Channel module in `server/channels`, a `path` makes the Channel serve its own webhooks
   * without an Agent Definition. ViteHub reads it from the source, so it must be a string literal there.
   */
  path?: string
  provider: string
  /**
   * The webhook State and queue scope, used instead of `webhook:<agent>:<origin>:<registration>:`. Set it to the old
   * scope to keep accepted deliveries, cursors, and Channel State when a Channel moves to another owner, such as a
   * Channel module in `server/channels`. Trailing colons are optional. Give each registration its own scope: two
   * registrations with the same scope share one queue and one Channel State.
   */
  stateScope?: string
  /**
   * How the request proves that the provider sent it. The names follow `defineWebhook({ signature })`. `"bearer"`
   * compares `Authorization: Bearer <secret>` in constant time, and `secretHeader` defaults to `"authorization"`.
   * Without `signature`, `secretHeader` carries the secret itself.
   */
  signature?: "bearer" | "github" | "stripe" | (string & {}) | {
    /**
     * `secretHeader` carries `prefix` followed by the HMAC-SHA256 of the raw body.
     * `"github"` is `{ type: "hmac-sha256", prefix: "sha256=" }`.
     */
    type: "hmac-sha256"
    /** Digest encoding in the header. Defaults to `"hex"`, compared case-insensitively. */
    encoding?: "hex" | "base64"
    /** Text before the digest, such as `"sha256="`. Defaults to no prefix. */
    prefix?: string
    /** How `secret` encodes the key. Use `"base64"` for a provider that issues a base64 key. Defaults to `"utf8"`. */
    secretEncoding?: "utf8" | "base64"
  } | {
    type: "stripe"
    /** Maximum age of the signed `t` timestamp, such as `"10m"`. Defaults to `"5m"`. Future timestamps pass the age check. */
    tolerance?: Duration
  } | {
    verify: (input: {
      context?: AgentCallbackContext<TRuntimeConfig>
      header: string
      rawBody: Uint8Array
      request: Request
      secret: string
    }) => boolean | Promise<boolean>
  }
  secretHeader?: string
  /**
   * The name of the server variable that holds the secret, or a function that returns the secret. A secret that
   * resolves to nothing is a configuration error (HTTP 500) that names the Channel.
   */
  secret?: AgentWebhookSecret<TRuntimeConfig>
  url?: string
}

export type AgentChannelWebhookRegistrationDefinition<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  Omit<AgentWebhookRegistrationDefinition<TRuntimeConfig>, "provider"> & { provider?: string }

export interface AgentTriggerContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentCallbackContext<TRuntimeConfig> {
  invoker?: AgentInvoker
  capability: AgentCapabilityDefinition<TRuntimeConfig, Name>
  trigger: {
    capabilityId: string
    id: `${string}.${string}`
    name: string
    source: "capability"
  }
}

/** One message that `AgentChannelTriggerContext.dispatch()` sends through a Channel trigger. */
export interface AgentChannelDispatchItem {
  /** Trigger input. */
  input: unknown
  /** Stable key, such as the provider message ID. The Invocation ID derives from it. */
  key: string
  /**
   * Queued dispatch only. The item is skipped with reason `"stale"`, before the trigger runs, unless `version` is
   * greater than the last version admitted or answered for `key` through the same trigger. The new version commits
   * with the item's admission. An item whose trigger throws or answers 400 or above does not advance it.
   */
  order?: AgentChannelDispatchOrder
}

/** The position of a dispatch item in the stream of changes to one entity, such as one record. */
export interface AgentChannelDispatchOrder {
  /** The entity, such as a record ID. */
  key: string
  /** A finite number that grows with each change of `key`, such as a provider sequence number. */
  version: number
}

export interface AgentChannelDispatchOptions {
  /** Record Channel message writes in the trace instead of calling the provider. Not available with `queue`. */
  dryRun?: boolean
  /**
   * Admit each item to the webhook queue instead of running it now, as if it arrived as its own webhook delivery.
   * The trigger must answer with `webhook.deliveryId` and a concurrency limit (or `serialize`). Items are admitted in
   * order, and the first item that cannot be admitted throws. Available while the Channel's webhook route runs the
   * calling trigger with a queue-capable State, such as SQLite or libSQL.
   */
  queue?: boolean
  /** Trigger of the same Channel that receives each item. */
  trigger: string
}

/** Durable state of one Channel. Keys that start with `keyPrefix` belong to the Channel. */
export interface AgentChannelStateBinding {
  keyPrefix: string
  state: StateAdapter
}

/** One key of a Channel's State while `channelState.transaction()` holds its lock. */
export interface AgentChannelStateTransaction<T = unknown> {
  /** The full State key: the Channel's `keyPrefix` followed by the transaction key. */
  readonly key: string
  /** The saved value when the lock was taken, or `null`. */
  readonly value: T | null
  /** Stage a new value. Nothing is written until the transaction commits. */
  set(value: T): void
  /** Stage the removal of the key. */
  delete(): void
}

export interface AgentChannelStateTransactionOptions {
  /** Lock lease in milliseconds. Defaults to 60 000. The commit fails, and writes nothing, after the lease expires. */
  ttlMs?: number
  /** How long to wait for another holder of the key, in milliseconds. Defaults to 10 000. Then the transaction throws. */
  waitMs?: number
}

/** The State of a Channel inside its trigger callbacks. */
export interface AgentChannelState extends AgentChannelStateBinding {
  /**
   * Reads, decides, and writes one key under its lock. `run` gets the saved `value` and stages `set()` or `delete()`.
   * `key` is relative to `keyPrefix`. A thrown error, or a returned `Response` with status 400 or above, writes nothing.
   *
   * Inside `invoke` on the Channel's webhook route, the staged write commits with the queue admission of the returned
   * invocation. On SQLite and libSQL State this is one transaction, so a crash before admission keeps the old value and
   * the retried delivery decides again. The write commits at once when the trigger answers below 400 without a queued
   * delivery, such as with `ignored()`, or when the delivery runs inline. In other places, it commits when `run` returns.
   * Run at most one transaction per key in one trigger call.
   *
   * `T` types the saved value. `R` is inferred from `run`; when `T` is given explicitly, `R` defaults to a trigger result.
   *
   * @example
   * durableState: true,
   * invoke: (context, change) => context.channelState.transaction<{ version: number }>(`record:${change.id}`, (record) => {
   *   if (record.value && record.value.version >= change.version) return ignored("stale_update")
   *   record.set({ version: change.version })
   *   return { input: { prompt: change.text }, webhook: { deliveryId: change.eventId, serialize: change.id } }
   * })
   */
  transaction<T = unknown, R = AgentTriggerInvokeResult>(
    key: string,
    run: (state: AgentChannelStateTransaction<T>) => MaybePromise<R>,
    options?: AgentChannelStateTransactionOptions,
  ): Promise<R>
}

/** One page that a `context.pull()` fetch returns. */
export interface AgentChannelPullPage<TCursor extends string | number = string | number> {
  /** The items of the page in provider order. An async iterable loads each item just before its admission. */
  items: Iterable<AgentChannelDispatchItem> | AsyncIterable<AgentChannelDispatchItem>
  /** The cursor after this page. It is saved after every item of the page is admitted. */
  next: TCursor
  /** The provider has more items after `next`, so the pull fetches again. */
  more: boolean
  /**
   * The cursor of the first item of the page, for providers that number their log. A value other than the requested
   * cursor is a gap, such as expired history, and the pull throws before it admits the page.
   */
  first?: TCursor
}

export interface AgentChannelPullOptions<TCursor extends string | number = string | number> {
  /** State key of the saved cursor, relative to `channelState.keyPrefix`. The raw cursor value is stored there. */
  key: string
  /** The cursor of the first pull, when no cursor is saved. */
  initialCursor: TCursor
  /** Fetches the page that starts at `cursor`. */
  fetch: (cursor: TCursor, signal?: AbortSignal) => MaybePromise<AgentChannelPullPage<TCursor>>
  /** Trigger of this Channel that admits each item, as `dispatch(items, { trigger, queue: true })` does. */
  trigger: string
  /** Checked before each fetch, before each item, and before the cursor is saved. An abort keeps the saved cursor. */
  signal?: AbortSignal
}

export interface AgentChannelPullResult<TCursor extends string | number = string | number> {
  /** The saved cursor after the pull. */
  cursor: TCursor
  /** Pages fetched and saved. */
  pages: number
  /** Items newly queued. */
  queued: number
  /** Items answered without a queued delivery, already queued, or stale. */
  skipped: number
}

export interface AgentChannelTriggerContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
> extends AgentCallbackContext<TRuntimeConfig> {
  /**
   * The accepted Invocation when a durable webhook delivery is replayed for rehydration.
   * `acceptedAt` is when the queue accepted the delivery, in milliseconds since the epoch.
   */
  queuedInvocation?: Pick<AgentTriggerRunInvokeResult, "input" | "run" | "task"> & { acceptedAt?: number, agentName?: string }
  invoker?: AgentInvoker
  agentCapabilities: readonly AgentCapabilityDefinition<TRuntimeConfig>[]
  agentName?: string
  channel: AgentChannelDefinition<TRuntimeConfig>
  /** The Channel's State Adapter. Present when a webhook route runs the trigger. Declare `durableState: true` on the trigger to require it. */
  channelState?: AgentChannelState
  /**
   * Starts one Invocation per item through another trigger of this Channel, for a webhook that carries several messages.
   * Items use the same Invocation IDs as `replayChannel()`, so an item that already has an Invocation is skipped.
   * With `queue: true`, each item is admitted to the webhook queue instead, and `order` applies.
   */
  dispatch: (items: readonly AgentChannelDispatchItem[], options: AgentChannelDispatchOptions) => Promise<ReplayChannelResult>
  /**
   * Drains a provider's change log from the saved cursor. The items of each page are admitted in order through
   * `trigger` with queued dispatch, so `order` applies. The `next` cursor of the page is saved only after every item
   * of the page is admitted. A failure or an abort keeps the saved cursor, so the next pull fetches the page again.
   * A lock on the cursor key serializes pulls. Needs the Channel's State and a queue-capable State.
   *
   * @example
   * invoke: async (context) => {
   *   await context.pull({
   *     key: "log-cursor",
   *     initialCursor: 1,
   *     trigger: "change",
   *     async fetch(cursor, signal) {
   *       const page = await provider.changes({ cursor, signal })
   *       return {
   *         items: page.changes.map(change => ({ key: change.id, input: change, order: { key: change.recordId, version: change.sequence } })),
   *         next: page.cursor,
   *         more: page.hasMore,
   *       }
   *     },
   *   })
   *   return ignored("pulled")
   * }
   */
  pull: {
    (options: AgentChannelPullOptions<number>): Promise<AgentChannelPullResult<number>>
    (options: AgentChannelPullOptions<string>): Promise<AgentChannelPullResult<string>>
  }
  trigger: {
    channelId: string
    id: `${string}.${string}`
    name: string
    source: "channel"
  }
}

/** The context of a Channel trigger with `durableState: true`. `channelState` is always present. */
export interface AgentDurableChannelTriggerContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> extends AgentChannelTriggerContext<TRuntimeConfig> {
  channelState: AgentChannelState
}

export type AgentChannelTriggerDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TInput = unknown,
  CALL_OPTIONS = unknown,
> =
  | (AgentTriggerDefinition<TRuntimeConfig, WorkspaceName, TInput, CALL_OPTIONS, AgentChannelTriggerContext<TRuntimeConfig>> & { durableState?: false })
  | (AgentTriggerDefinition<TRuntimeConfig, WorkspaceName, TInput, CALL_OPTIONS, AgentDurableChannelTriggerContext<TRuntimeConfig>> & { durableState: true })

/** The accepted input, run metadata and Invocation reference that `prepare` and a task's `run` receive. */
export type AgentTriggerAcceptedInvocation<CALL_OPTIONS = unknown> = Pick<AgentTriggerRunInvokeResult<CALL_OPTIONS>, "input" | "run"> & {
  /**
   * Present when the delivery has a run ID. It is the Invocation that the accepted input starts:
   * the task Agent's Invocation for a task with `agent`, otherwise the Invocation of the Agent that owns the trigger.
   */
  invocation?: AgentInvocationReference
}

/**
 * What `prepare` returns: new input to run, nothing to keep the accepted input, or a handled `Response`.
 * In the webhook queue, a 2xx or 4xx `Response` such as `ignored()` settles the delivery without an Invocation,
 * and a 5xx `Response` retries it.
 */
export type AgentTriggerPrepareResult<CALL_OPTIONS = unknown> = AgentRunInput<CALL_OPTIONS> | Response | void

/** One task that a trigger's `invoke` selects with `task: name`. Declare exactly one of `agent` or `run`. */
export interface AgentTriggerTask<
  TContext = unknown,
  CALL_OPTIONS = unknown,
> {
  /**
   * The Agent that runs the accepted input. It needs a stable `name`, because the queue stores it with the delivery.
   * A resolver can return an Agent or its default-export module, such as `() => import('./agent')`, to avoid an import cycle.
   * An unset `run.origin` of the Invocation defaults to the task key.
   */
  agent?: AgentInput | (() => MaybePromise<AgentInput | { default: AgentInput }>)
  /**
   * Replaces the trigger's `failed` for this task's queued deliveries, with the same event.
   * The trigger's `failed` stays the fallback for tasks without one.
   */
  failed?: (event: AgentTriggerFailedEvent<CALL_OPTIONS>) => MaybePromise<void>
  /** Replaces the trigger's `prepare` for this task. A task never runs the trigger's `prepare`. */
  prepare?: (context: TContext, invocation: AgentTriggerAcceptedInvocation<CALL_OPTIONS>) => MaybePromise<AgentTriggerPrepareResult<CALL_OPTIONS>>
  /**
   * Runs the accepted input without an Agent Invocation. A returned `Response` is the handled answer;
   * any other value completes the delivery. Do not set `agent` with `run`.
   */
  run?: (context: TContext, invocation: AgentTriggerAcceptedInvocation<CALL_OPTIONS>) => MaybePromise<unknown>
}

export interface AgentTriggerDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TInput = unknown,
  CALL_OPTIONS = unknown,
  TContext extends AgentCallbackContext<TRuntimeConfig> = AgentTriggerContext<TRuntimeConfig, Name>,
> {
  /**
   * Dispatched at most once when the webhook queue stops retrying a delivery:
   * the last attempt failed, or the delivery used all its execution leases.
   * An error from this callback is logged and does not change the delivery outcome.
   * A process exit after dispatch leaves an uncertain outcome; the callback is not replayed.
   */
  failed?: (event: AgentTriggerFailedEvent<CALL_OPTIONS>) => MaybePromise<void>
  health?: AgentHealthDescriptor
  input?: string | StandardSchemaV1<unknown, TInput>
  invoke: (context: TContext, input: TInput) => MaybePromise<AgentTriggerInvokeResult<CALL_OPTIONS>>
  output?: "events" | "ui-message-stream" | (string & {})
  /**
   * Runs on the accepted input of an invocation without a task, just before the Agent starts.
   * The webhook queue runs it after it stores the delivery, on every attempt, so `invoke` can stay fast and side-effect free.
   * A returned `Response` settles the delivery without an Invocation: see `AgentTriggerPrepareResult`.
   */
  prepare?: (context: TContext, invocation: AgentTriggerAcceptedInvocation<CALL_OPTIONS>) => MaybePromise<AgentTriggerPrepareResult<CALL_OPTIONS>>
  /**
   * Named units of work that `invoke` selects with `task: name`. A task runs another Agent or a plain `run` function.
   * The webhook queue stores the task key, the selected Agent name and the accepted JSON input before `prepare`,
   * so a restart runs the same task without calling `invoke` again.
   */
  tasks?: Record<string, AgentTriggerTask<TContext, CALL_OPTIONS>>
  webhooks?: AgentWebhookRegistrationDefinition<TRuntimeConfig>[]
}

/** A trigger task with its context bound. */
export interface ResolvedAgentTriggerTask<CALL_OPTIONS = unknown> {
  agent?: AgentInput
  failed?: (event: AgentTriggerFailedEvent<CALL_OPTIONS>) => MaybePromise<void>
  prepare?: (invocation: AgentTriggerAcceptedInvocation<CALL_OPTIONS>) => MaybePromise<AgentTriggerPrepareResult<CALL_OPTIONS>>
  run?: (invocation: AgentTriggerAcceptedInvocation<CALL_OPTIONS>) => MaybePromise<unknown>
}

/** One Agent Invocation, as the Console shows it. */
export interface AgentInvocationReference {
  /** The Console URL of the Invocation. Present when the Agent has a public URL. */
  consoleUrl?: string
  id: string
}

/** The terminal failure of one queued webhook delivery. */
export interface AgentTriggerFailedEvent<CALL_OPTIONS = unknown> {
  /** The number of execution attempts, including the last one. */
  attempts: number
  deliveryId: string
  error: unknown
  /** Present when the queue stored the Invocation input. */
  input?: AgentRunInput<CALL_OPTIONS>
  /** Present when the delivery has a run ID. */
  invocation?: AgentInvocationReference
  publicError: AgentPublicError
  run?: AgentRunMetadata
}

export interface ResolvedAgentTriggerDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TInput = unknown,
  CALL_OPTIONS = unknown,
> {
  capabilityId?: string
  channelId?: string
  definition: AgentTriggerDefinition<TRuntimeConfig, WorkspaceName, TInput, CALL_OPTIONS>
  id: `${string}.${string}`
  input?: string | StandardSchemaV1<unknown, TInput>
  invoke: (input: TInput) => MaybePromise<AgentTriggerInvokeResult<CALL_OPTIONS>>
  name: string
  output?: "events" | "ui-message-stream" | (string & {})
  prepare?: (invocation: AgentTriggerAcceptedInvocation<CALL_OPTIONS>) => MaybePromise<AgentTriggerPrepareResult<CALL_OPTIONS>>
  source: "capability" | "channel"
  tasks?: Record<string, ResolvedAgentTriggerTask<CALL_OPTIONS>>
  webhooks?: AgentWebhookRegistrationDefinition<TRuntimeConfig>[]
}

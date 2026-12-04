/**
 * Chat and channel message types: chat hooks, platforms, message channel settings, channel messages, history, and channel definitions.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { AgentPublicError } from "../agent-error.ts"
import type { channelDeliveryHandlers } from "../internal/channel-delivery-handlers.ts"
import type { AgentInvocationRecord } from "../invocations.ts"
import type { Message } from "../messages.ts"
import type { StandardSchemaV1 } from "@standard-schema/spec"
import type { ChannelDefinition } from "@vite-hub/channels"
import type { MaybePromise, MaybeResolvable } from "@vite-hub/runtime"
import type { ReadonlyWorkspaceFacade, WritableWorkspaceFacade } from "@vite-hub/workspace"
import type { Adapter, StateAdapter, AdapterPostableMessage, IdentityResolver, TranscriptsConfig } from "chat"
import type { AgentCapabilityDefinition } from "./capabilities.ts"
import type { AgentChannelDeliveryEffects, AgentChannelDeliveryReactionInput, AgentChannelDeliveryReplyInput, AgentChannelDeliveryReplyStream, AgentChannelDeliveryStatusInput, PublishedAgentDeliveryArtifact } from "./channel-delivery.ts"
import type { AgentDriver } from "./drivers.ts"
import type { AgentToolStepItem } from "./options.ts"
import type { AgentCallbackContext, AgentInvocationContextStore, AgentRunInput, AgentRuntimeConfig } from "./runtime.ts"
import type { AgentActivityLink, AgentActivityStatus, AgentActivityTarget, AgentActivityTask, AgentRunMetadata } from "./telemetry.ts"
import type { AgentChannelTriggerDefinition, AgentChannelWebhookRegistrationDefinition, AgentInvocationReference } from "./triggers.ts"

export interface AgentChatAgentBindingOptions {
  event?: "directMessage"
}

export type AgentChatTriggerHistory = "none" | {
  maxAgeMs?: number
  /** Send this many of the newest history images to the model again. Only images sent within `maxAgeMs` of the current message count. Defaults to 4 for Codex and Claude Code Drivers, and to 0 for other Drivers. */
  maxImages?: number
  maxMessages: number
  source: "thread"
}

export interface AgentChatSessionOptions {
  idleTimeoutMs?: number
  metadataKey?: string
  strategy?: "manual" | "idle-timeout" | "hybrid"
}

export interface AgentChatMessageHookArgs {
  id?: string
  metadata?: Record<string, unknown>
  text: string
}

export interface AgentChatAgentHookArgs<_TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> extends Record<string, unknown> {
  history: Message[]
  message: AgentChatMessageHookArgs
  run?: AgentRunMetadata
  session?: {
    action?: "continue" | "new" | "switch"
    id?: string
  }
  thread: { post: (message: unknown) => MaybePromise<unknown> }
}

export interface AgentChatErrorHookArgs<_TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> extends AgentChatAgentHookArgs<_TRuntimeConfig> {
  error: unknown
  /** The failed Invocation, when the error belongs to a run. */
  invocation?: AgentInvocationReference
  publicError: AgentPublicError
  toolResults: AgentToolStepItem[]
}

export interface AgentChatEventHookArgs<_TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> extends Record<string, unknown> {
}

export interface AgentChatEventHooks<_TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> extends Record<string, unknown> {
  onDirectMessage?: (args: { message: { text: string } } & AgentChatEventHookArgs<_TRuntimeConfig>) => MaybePromise<void>
}

type AgentChatVersionBoundAdapterMethod =
  | "fetchChannelMessages"
  | "fetchMessage"
  | "fetchMessages"
  | "initialize"
  | "listThreads"
  | "parseMessage"

// Chat SDK messages and instances carry private state, so keep version-bound values opaque at this boundary.
export type AgentChatPlatformAdapter = Omit<Adapter, AgentChatVersionBoundAdapterMethod> & {
  fetchChannelMessages?: (...args: Parameters<NonNullable<Adapter["fetchChannelMessages"]>>) => Promise<unknown>
  fetchMessage?: (...args: Parameters<NonNullable<Adapter["fetchMessage"]>>) => Promise<unknown>
  fetchMessages: (...args: Parameters<Adapter["fetchMessages"]>) => Promise<unknown>
  initialize: (chat: never) => Promise<void>
  listThreads?: (...args: Parameters<NonNullable<Adapter["listThreads"]>>) => Promise<unknown>
  parseMessage: (raw: never) => unknown
}

export type AgentChatPlatformResolver<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  MaybeResolvable<AgentChatPlatformAdapter, AgentCallbackContext<TRuntimeConfig>>

export type AgentChatPlatformsResolver<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  MaybeResolvable<Record<string, AgentChatPlatformResolver<TRuntimeConfig>>, AgentCallbackContext<TRuntimeConfig>>

export interface AgentChatStateContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends AgentCallbackContext<TRuntimeConfig> {
  chat: {
    agentName: string
    stateKeyPrefix: string
  }
}

/** A resolver that returns undefined gives the conversation an in-memory State. */
export type AgentChatStateResolver<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  MaybeResolvable<StateAdapter | undefined, AgentChatStateContext<TRuntimeConfig>>

export interface AgentWebhookStateContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends AgentCallbackContext<TRuntimeConfig> {
  webhook: {
    agentName: string
    channelId?: string
    provider: string
    stateKeyPrefix: string
  }
}

/** A resolver that returns undefined gives the webhook no queue, and its conversation uses the chat State. */
export type AgentWebhookStateResolver<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  MaybeResolvable<StateAdapter | undefined, AgentWebhookStateContext<TRuntimeConfig>>

export type AgentChatMessage =
  | AdapterPostableMessage
  | AgentChannelDeliveryReplyStream
  | { text: string }
  | ((Exclude<AdapterPostableMessage, string> | { text: string }) & {
    artifacts?: readonly PublishedAgentDeliveryArtifact[]
  })

export type AgentChatSendMessage = (message: AgentChatMessage) => Promise<void>

export type AgentMessageConcurrency = "drop" | "parallel" | "queue" | "reject" | "serial" | "steer" | (string & {})

export type AgentMessageDeliveryKind = "direct" | "mention" | "subscribed"

export type AgentMessageLockScope = "agent" | "channel" | "thread" | (string & {})

export interface AgentMessageFilterContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends AgentCallbackContext<TRuntimeConfig> {
  deliveryKind: AgentMessageDeliveryKind
  message: Message
  thread: {
    post: AgentChatSendMessage
  }
}

export type AgentMessageFilter<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  (context: AgentMessageFilterContext<TRuntimeConfig>) => MaybePromise<boolean>

export interface AgentChatFinishExtension {
  provider?: string
  run?: Partial<AgentRunMetadata>
  sendMessage: AgentChatSendMessage
}

export interface AgentChatWrapUpOptions {
  /** How long before `timeout` to steer the Invocation. Defaults to 120000 (2 minutes). */
  beforeMs?: number
  /** The steering text. Defaults to a time check that asks for the final reply now. */
  prompt?: string
}

export interface AgentMessageChannelSettings<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  commentary?: "hidden" | "message"
  concurrency?: AgentMessageConcurrency
  /**
   * With `concurrency: "steer"`, wait this many milliseconds after the first message of a burst,
   * then start one handler with every message received in that window. Unset keeps the default behavior.
   */
  debounceMs?: number
  /**
   * With inline `concurrency: "steer"`, a message from another human in the same thread steers the active
   * Agent Invocation. The Invocation keeps the invoker of the first message. Defaults to false.
   */
  steerFromParticipants?: boolean
  dedupeTtlMs?: number
  delivery?: "automatic" | "manual"
  durable?: boolean
  /**
   * Link the Invocation in the Console, for internal users. Error replies get `Details: <Console URL>`,
   * and an inline loading message gets a `[Details](<Console URL>)` link that stays through commentary updates.
   * Off by default, because the link shows internal details to the people in the conversation.
   */
  consoleLink?: boolean
  errorFallbackText?: string | null | ((context: AgentChatErrorHookArgs<TRuntimeConfig> & {
    /** The text ViteHub sends when `errorFallbackText` is not set. */
    defaultText: string
  }) => MaybePromise<string | null | undefined>)
  fallbackStreamingPlaceholderText?: string | readonly string[] | null | ((context: AgentChatAgentHookArgs<TRuntimeConfig>) => MaybePromise<string | null | undefined>)
  final?: {
    delivery: "new-message" | "placeholder"
  }
  /** Admit messages from other bots. Chat Channels ignore bot authors by default. The Agent's own messages are always ignored. */
  allowBots?: boolean
  /**
   * Give the Agent a `skip_reply` tool. When the Agent calls it, the Invocation finishes without the final reply
   * and the loading message is removed. Errors and messages that the Agent sent explicitly are still delivered.
   * Requires `loading` without `delivery: "manual"`.
   */
  allowSilentReply?: boolean
  filter?: AgentMessageFilter<TRuntimeConfig>
  identity?: IdentityResolver
  loading?: {
    intervalMs?: number
    text: string | readonly string[] | null | ((context: AgentChatAgentHookArgs<TRuntimeConfig>) => MaybePromise<string | null | undefined>)
    updates?: "commentary"
  }
  lockScope?: AgentMessageLockScope
  messageHistory?: unknown
  /** Accept human replies without a mention only in threads subscribed through this Agent's chat state. Defaults to false. */
  replyToSubscribedThreads?: boolean
  meta?: StandardSchemaV1<unknown, Record<string, unknown>>
  metaRevision?: string
  sessions?: boolean | AgentChatSessionOptions
  state?: AgentChatStateResolver<TRuntimeConfig>
  stream?: boolean
  streamingUpdateIntervalMs?: number
  threadHistory?: unknown
  timeout?: number
  /**
   * Before `timeout` cancels a chat Invocation, steer it to send its final reply with what it found.
   * On by default for timeouts of 5 minutes or more, 2 minutes before the timeout. `false` turns it off.
   * Drivers that cannot be steered mid-turn keep only the hard timeout.
   */
  wrapUp?: false | AgentChatWrapUpOptions
  /** IANA time zone for the send time in each message header that the model reads. Defaults to `"UTC"`. An invalid value uses UTC. */
  timeZone?: string
  /**
   * Keep every inbound and outbound message of the Channel in Chat SDK's transcript store. It is on when the Agent State
   * is durable, and `false` turns it off. A config sets `maxPerUser`, `retention`, and `storeFormatted`.
   */
  transcripts?: false | TranscriptsConfig
  triggerHistory?: AgentChatTriggerHistory
  userName?: string
  [key: string]: unknown
}

export interface AgentActivityUpdate {
  /** ISO timestamp when execution began, excluding admission delay. */
  startedAt?: string
  /** ISO timestamp of the latest lifecycle transition. */
  updatedAt?: string
  agentName?: string
  error?: string
  links: readonly AgentActivityLink[]
  runId: string
  status: AgentActivityStatus
  summary?: string
  tasks: readonly AgentActivityTask[]
}

export interface AgentChannelActivityContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends AgentCallbackContext<TRuntimeConfig> {
  activity: AgentActivityUpdate
  /** Stop activity publication and provider I/O when this signal aborts. */
  abortSignal?: AbortSignal
  channel: AgentChannelDefinition<TRuntimeConfig>
  target: AgentActivityTarget
}

export interface AgentChannelActivityDefinition<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  update(context: AgentChannelActivityContext<TRuntimeConfig>): MaybePromise<void>
}

export interface AgentChannelMessageContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TData = unknown,
> extends AgentCallbackContext<TRuntimeConfig> {
  channel: AgentChannelDefinition<TRuntimeConfig>
  context: AgentInvocationContextStore
  input: AgentRunInput
  /** Message data returned by the Channel trigger. */
  message: TData
  request?: Request
  run?: AgentRunMetadata
  trigger?: {
    channelId: string
    id?: string
    name?: string
  }
  workspace?: ReadonlyWorkspaceFacade | WritableWorkspaceFacade
}

export type AgentChannelMessageMethodHandler<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TData = unknown,
> = {
  bivarianceHack(context: AgentChannelMessageContext<TRuntimeConfig, TData>, ...args: never[]): unknown
}["bivarianceHack"]

/**
 * A function is a write method. A dry run records its call instead of running it.
 * Use `{ read: true, handler }` for a method that only reads provider state.
 */
export type AgentChannelMessageMethod<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TData = unknown,
> =
  | AgentChannelMessageMethodHandler<TRuntimeConfig, TData>
  | { read: true, handler: AgentChannelMessageMethodHandler<TRuntimeConfig, TData> }

/** `channel`, `data`, `kind`, and `then` are reserved for the handle's own properties and Promise protocol. */
export type AgentChannelMessageMethods<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TData = unknown,
> = Record<string, AgentChannelMessageMethod<TRuntimeConfig, TData>> & { [TName in "channel" | "data" | "kind" | "then"]?: never }

export interface AgentChannelMessageDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TData = unknown,
  TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = AgentChannelMessageMethods<TRuntimeConfig, TData>,
> {
  /** Standard Schema for the message data that Channel triggers return. */
  data?: StandardSchemaV1<unknown, TData>
  methods?: TMethods
}

type AgentChannelMessageMethodArgs<TMethod> =
  TMethod extends { handler: (context: never, ...args: infer TArgs) => unknown } ? TArgs
    : TMethod extends (context: never, ...args: infer TArgs) => unknown ? TArgs
      : never

type AgentChannelMessageMethodResult<TMethod> =
  TMethod extends { handler: (...args: never[]) => infer TResult } ? TResult
    : TMethod extends (...args: never[]) => infer TResult ? TResult
      : never

/** Callable form of Channel message methods, without the Channel context argument. */
export type AgentChannelMessageCalls<TMethods> = {
  readonly [TName in keyof TMethods]: (...args: AgentChannelMessageMethodArgs<TMethods[TName]>) => Promise<Awaited<AgentChannelMessageMethodResult<TMethods[TName]>> | (TMethods[TName] extends { read: true } ? never : undefined)>
}

/** Message methods available when Discord, Slack, Teams, or Telegram has an adapter and messages are enabled. */
export interface AgentChannelReplyCalls {
  /** Present when the Channel has a delivery adapter. */
  readonly reply?: (input: AgentChannelDeliveryReplyInput) => Promise<void>
}

/** Message methods that the GitHub Channel provides. They exist only when the Channel has a GitHub App. */
export interface AgentGitHubMessageCalls {
  readonly reaction?: (input: AgentChannelDeliveryReactionInput) => Promise<void>
  /** Present when the Channel has a GitHub App. */
  readonly reply?: (input: AgentChannelDeliveryReplyInput) => Promise<void>
  readonly status?: (input: AgentChannelDeliveryStatusInput) => Promise<void>
}

type AgentMessageChannelKind = "discord" | "slack" | "teams" | "telegram"

type AgentBuiltInChannelMessageCalls<TKind extends string> =
  string extends TKind ? Record<never, never>
    : TKind extends "github" ? AgentGitHubMessageCalls
      : TKind extends AgentMessageChannelKind ? AgentChannelReplyCalls
        : Record<never, never>

/**
 * Handle for the Channel message that started an Invocation.
 * `channel` is the name in the Agent's `channels` map; it discriminates Agents with several Channels.
 */
export type AgentChannelMessage<
  TChannel extends string = string,
  TKind extends string = string,
  TData = unknown,
  TCalls = Record<never, never>,
> = {
  readonly channel: TChannel
  /** Message data returned by the Channel trigger. */
  readonly data: TData
  readonly kind: TKind
} & TCalls

/** A Channel Definition that keeps its kind, message data, and message methods in its type. */
export type AgentChannelDefinitionOf<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TKind extends string = string,
  TData = unknown,
  TMethods extends AgentChannelMessageMethods<TRuntimeConfig, TData> = Record<never, never>,
> = Omit<AgentChannelDefinition<TRuntimeConfig>, "kind" | "message"> & {
  readonly kind: TKind extends "portal" ? string : TKind
  readonly message?: AgentChannelMessageDefinition<TRuntimeConfig, TData, TMethods>
}

type AgentChannelInputKind<TName extends string> =
  TName extends "webChat" ? "web-chat" : TName extends "discord" | "github" | "http" | "slack" | "teams" | "telegram" ? TName : string

type AgentChannelMessageDefinitionOf<TInput> = TInput extends { message?: infer TMessage } ? NonNullable<TMessage> : never

type AgentChannelMessageData<TInput> =
  AgentChannelMessageDefinitionOf<TInput> extends { data?: infer TSchema }
    ? NonNullable<TSchema> extends StandardSchemaV1<unknown, infer TData> ? TData : unknown
    : unknown

/** Declared methods only. The index signature of the base Channel type declares none. */
type AgentChannelDeclaredMethods<TInput> =
  AgentChannelMessageDefinitionOf<TInput> extends { methods?: infer TMethods }
    ? string extends keyof NonNullable<TMethods> ? Record<never, never> : NonNullable<TMethods>
    : Record<never, never>

type AgentChannelMessageFromInput<TName extends string, TInput> =
  TInput extends (...args: never[]) => infer TDefinition
    ? AgentChannelMessageFromInput<TName, TDefinition>
    : TInput extends { kind: infer TKind extends string }
      ? AgentChannelMessage<
        TName,
        TKind,
        AgentChannelMessageData<TInput>,
        Omit<AgentBuiltInChannelMessageCalls<TKind>, keyof AgentChannelDeclaredMethods<TInput>> & AgentChannelMessageCalls<AgentChannelDeclaredMethods<TInput>>
      >
      : AgentChannelMessage<
        TName,
        AgentChannelInputKind<TName>,
        AgentChannelMessageData<TInput>,
        Omit<AgentBuiltInChannelMessageCalls<AgentChannelInputKind<TName>>, keyof AgentChannelDeclaredMethods<TInput>> & AgentChannelMessageCalls<AgentChannelDeclaredMethods<TInput>>
      >

/** Hook `event.message` type for an Agent's `channels` option. */
export type AgentChannelMessageOf<TChannels> =
  [TChannels] extends [undefined]
    ? undefined
    : { [TName in keyof TChannels & string]: AgentChannelMessageFromInput<TName, NonNullable<TChannels[TName]>> }[keyof TChannels & string] | undefined

/** Request query for a Channel history Collection: one string or repeated strings per key. */
export type AgentChannelHistoryQuery = Record<string, string | readonly string[] | undefined>

/**
 * The part of a `@vite-hub/source` Collection that Channel replay uses.
 * A Collection from `defineCollection()` satisfies it.
 */
export interface AgentChannelHistoryCollection<TItem = unknown> {
  page(options: { cursor?: string, limit?: number, query: object, signal?: AbortSignal }): Promise<{ items: TItem[], nextCursor: string | null }>
  parseQuery(input: AgentChannelHistoryQuery): Promise<object>
  readonly querySchema?: StandardSchemaV1
}

/** Past Channel messages that `replayChannel()` sends through a Channel trigger. */
export interface AgentChannelHistory<TItem = unknown> {
  /** Collection of past messages. Each item is the input of `trigger`. */
  collection: AgentChannelHistoryCollection<TItem>
  /** Returns a stable key for an item, such as the provider message ID. Replay derives the Invocation ID from it. */
  key(item: TItem): string
  /** Conversation that the item belongs to. Used to group exports and filter them by thread. */
  thread?(item: TItem): string
  /** Recover a history item from a retained Invocation without vitehub.channel.key. The journal does not retain raw trigger input or input.context. Return undefined when its identity cannot be recovered. */
  invocationItem?(invocation: AgentInvocationRecord): MaybePromise<TItem | undefined>
  /** Channel trigger that receives each item. Optional when the Channel has exactly one trigger. */
  trigger?: string
}

export interface AgentChannelDefinition<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  /** Internal delivery handlers for built-in Channels. */
  [channelDeliveryHandlers]?: AgentChannelDeliveryEffects<TRuntimeConfig>
  activity?: AgentChannelActivityDefinition<TRuntimeConfig>
  adapter?: AgentChatPlatformResolver<TRuntimeConfig>
  capabilities?: readonly AgentCapabilityDefinition<TRuntimeConfig>[]
  /**
   * The Driver that runs the Invocations this Channel starts, such as `claudeCodeDriver({ model })`.
   * A Driver of the same kind merges with the Agent Driver. A different kind replaces it and inherits instructions if it accepts them.
   */
  driver?: AgentDriver<TRuntimeConfig>
  /** Past messages that `replayChannel()` and `vitehub channels replay` send through a trigger. */
  history?: AgentChannelHistory
  identity?: IdentityResolver
  /**
   * Trusted Markdown that ViteHub adds to the Agent instructions for each Invocation that this Channel starts.
   * It is read from code when the Invocation runs, so a queued delivery uses the current text.
   */
  instructions?: string
  kind: string
  listener?: { kind: "telegram-polling" }
  /** Methods that hooks call through `event.message`. */
  message?: AgentChannelMessageDefinition<TRuntimeConfig>
  messages?: false | AgentMessageChannelSettings<TRuntimeConfig>
  route?: unknown
  /** Same as `messages.transcripts`, for this Channel. */
  transcripts?: false | TranscriptsConfig
  triggers?: Record<string, AgentChannelTriggerDefinition<TRuntimeConfig, any, any>>
  webhooks?: boolean | AgentChannelWebhookRegistrationDefinition<TRuntimeConfig> | AgentChannelWebhookRegistrationDefinition<TRuntimeConfig>[]
}

export type AgentChannelFactory<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  () => AgentChannelDefinition<TRuntimeConfig>

/** A Channel from `defineChannel()` in `vite-hub/channels`, or an adapter from `vite-hub/channels/adapters`. */
export type AgentChannelInput<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  AgentChannelDefinition<TRuntimeConfig> | AgentChannelFactory<TRuntimeConfig> | ChannelDefinition

export type AgentChannelInputs<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  Record<string, AgentChannelInput<TRuntimeConfig>>

export type AgentChannels<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  Record<string, AgentChannelDefinition<TRuntimeConfig>>

interface AgentChatBaseOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends AgentMessageChannelSettings<TRuntimeConfig> {
  adapters?: never
  agent?: never
  event?: AgentChatAgentBindingOptions["event"]
  execution?: never
  hooks?: AgentChatEventHooks<TRuntimeConfig>
  identity?: IdentityResolver
  lifecycleHooks?: Record<string, unknown>
  webhooks?: Record<string, false | AgentChannelWebhookRegistrationDefinition<TRuntimeConfig> | AgentChannelWebhookRegistrationDefinition<TRuntimeConfig>[]>
  workflow?: never
  [key: string]: unknown
}

export interface AgentChatCapabilityOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends AgentChatBaseOptions<TRuntimeConfig> {
  meta?: never
  metaRevision?: never
  platforms?: never
  webhooks?: never
}

export interface AgentChatOptions<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends AgentChatBaseOptions<TRuntimeConfig> {
  platforms?: AgentChatPlatformsResolver<TRuntimeConfig>
}

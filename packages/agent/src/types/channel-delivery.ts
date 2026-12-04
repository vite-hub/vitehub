/**
 * Channel delivery events, effects, artifacts, and finish effects.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { MaybePromise } from "@vite-hub/runtime"
import type { ReadonlyWorkspaceFacade, WritableWorkspaceFacade } from "@vite-hub/workspace"
import type { CardElement } from "chat"
import type { AgentChannelDefinition } from "./chat.ts"
import type { AgentFinishEvent, AgentFinishExtensions, AgentRunCallbackContext, AgentRunResult } from "./hooks.ts"
import type { AgentCallbackContext, AgentInvocationContextStore, AgentRunInput, AgentRuntimeConfig } from "./runtime.ts"
import type { AgentRunMetadata } from "./telemetry.ts"

export interface AgentChannelDelivery {
  agentName: string
  channelId?: string
  id: string
  provider: string
  receivedAt: string
  scope: string
  sourceId: string
}

export type AgentChannelDeliveryEventType =
  | "accepted"
  | "acknowledged"
  | "completed"
  | "duplicate"
  | "failed"
  | "invocation.completed"
  | "invocation.failed"
  | "invocation.started"
  | "outbound.completed"
  | "outbound.failed"
  | "outbound.started"
  | "queued"
  | "received"
  | "rejected"
  | "retrying"
  | "steer.deferred"
  | "superseded"
  | "trigger.completed"
  | "trigger.failed"
  | "trigger.started"

export interface AgentChannelDeliveryEventInput {
  attempt?: number
  error?: string
  messageId?: string
  /** `trigger.completed`: `"response"` when the trigger answered without an Invocation, `"input"` when it started one. */
  outcome?: "input" | "response"
  /**
   * A `rejected` chat message has one of `AgentChannelDeliveryRejection`. A trigger's answer has its own reason, such
   * as `ignored(reason)`. On `steer.deferred`, this is why the message could not steer the active run `runId`, such as
   * `attachments` or `not-invoker`.
   */
  reason?: AgentChannelDeliveryRejection | (string & {})
  runId?: string
  /** The HTTP status of a trigger's answer, or of the answer that acknowledged the webhook. */
  status?: number
  /** The trigger that the `trigger.*` event is about. */
  trigger?: string
  type: AgentChannelDeliveryEventType
}

/**
 * Why a chat message started no work:
 * - `not-addressed`: a group message that does not mention the Agent, in a thread it does not follow.
 * - `bot-author`: another bot wrote it, and the Channel does not set `allowBots`.
 * - `unauthorized`: the Channel's `access({ chat })` refused its author.
 * - `no-chat-access`: the Agent writes or uses Connections on this Channel and has no `access({ chat })`, so the Channel
 *   refuses every author. The server logs `AGENT_CHANNELS_REFUSE_ALL_AUTHORS` once per Channel.
 * - `empty`: it has no text or attachment for the Agent.
 * - `filtered`: the Channel's `filter` returned false.
 * - `edit-without-mention`, `edit-already-mentioned`, `edit-in-direct-message`: an edit that does not add the first mention.
 * - `unhandled`: Chat acknowledged the webhook but called no message handler, such as for an activity that is not a message.
 */
export type AgentChannelDeliveryRejection =
  | "bot-author"
  | "edit-already-mentioned"
  | "edit-in-direct-message"
  | "edit-without-mention"
  | "empty"
  | "filtered"
  | "no-chat-access"
  | "not-addressed"
  | "unauthorized"
  | "unhandled"

export interface AgentChannelDeliveryEvent extends AgentChannelDeliveryEventInput {
  at: string
  deliveryId: string
  id: string
}

/** `acknowledged`: the provider got its answer, and the outcome of the message comes later. */
export type AgentChannelDeliveryStatus = "accepted" | "acknowledged" | "completed" | "failed" | "queued" | "received" | "rejected" | "retrying" | "running"

export interface AgentChannelDeliveryInspection extends AgentChannelDelivery {
  events: AgentChannelDeliveryEvent[]
  /** The Invocation that the delivery started or steered, when it reached one. */
  invocationId?: string
  status: AgentChannelDeliveryStatus
}

export type AgentChannelDeliveryEffectKind = "reaction" | "reply" | "status" | (string & {})

export type AgentDeliveryArtifactPlacement = "inline" | "attachment" | "link"

export interface AgentDeliveryArtifact {
  alt?: string
  mediaType?: string
  path: string
  placement?: AgentDeliveryArtifactPlacement
}

export interface PublishedAgentDeliveryArtifact extends AgentDeliveryArtifact {
  channelAttachmentId?: string
  url?: string
}

export interface AgentChannelDeliveryEffectIntent<
  TKind extends AgentChannelDeliveryEffectKind = AgentChannelDeliveryEffectKind,
  TPayload = AgentChannelDeliveryEffectPayload<TKind>,
> {
  artifacts?: readonly PublishedAgentDeliveryArtifact[]
  intent?: string
  kind: TKind
  metadata?: Record<string, unknown>
  payload?: TPayload
}

export interface AgentChannelDeliveryEffectIntentOptions {
  artifacts?: readonly PublishedAgentDeliveryArtifact[]
  intent?: string
  metadata?: Record<string, unknown>
}

export interface AgentChannelDeliveryReplyPayload {
  artifacts?: readonly PublishedAgentDeliveryArtifact[]
  body?: string
  /** A Chat SDK card, such as a card with buttons. Chat Channels post it, with the text as the fallback text. */
  card?: CardElement
  markdown?: string
}

export type AgentChannelDeliveryReplyStream = AsyncIterable<string>

export type AgentChannelDeliveryReplyInput = string | AgentChannelDeliveryReplyPayload | AgentChannelDeliveryReplyStream

export interface AgentChannelDeliveryReactionPayload {
  action?: "remove" | (string & {})
  content?: string
  emoji?: string
}

export type AgentChannelDeliveryReactionInput = string | AgentChannelDeliveryReactionPayload

export type AgentChannelDeliveryStatusState = "error" | "failure" | "pending" | "success" | (string & {})

export interface AgentChannelDeliveryStatusPayload {
  context?: string
  description?: string
  sha?: string
  state?: AgentChannelDeliveryStatusState
  target_url?: string
}

export type AgentChannelDeliveryStatusInput = AgentChannelDeliveryStatusState | AgentChannelDeliveryStatusPayload

export type AgentChannelDeliveryEffectPayload<TKind extends AgentChannelDeliveryEffectKind> =
  TKind extends "reaction" ? AgentChannelDeliveryReactionInput
    : TKind extends "reply" ? AgentChannelDeliveryReplyInput
      : TKind extends "status" ? AgentChannelDeliveryStatusInput
        : unknown

export interface AgentChannelDeliveryEffectContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
> extends AgentCallbackContext<TRuntimeConfig> {
  channel: AgentChannelDefinition<TRuntimeConfig>
  context: AgentInvocationContextStore
  effect: AgentChannelDeliveryEffectIntent
  finish?: AgentFinishEvent<TRuntimeConfig>
  input: AgentRunInput
  request?: Request
  run?: AgentRunMetadata
  trigger?: {
    channelId: string
    id?: string
    name?: string
  }
  workspace?: ReadonlyWorkspaceFacade | WritableWorkspaceFacade
}

export interface AgentChannelDeliveryFinishEffectContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> extends AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS> {
  channel?: AgentChannelDefinition<any>
  error?: unknown
  errorMessage?: string
  event: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>
  extensions: AgentFinishExtensions
  invocation: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>["invocation"]
  output?: unknown
  reaction: (input: AgentChannelDeliveryReactionInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reaction">
  reply: (input: AgentChannelDeliveryReplyInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reply">
  result?: AgentRunResult
  request?: Request
  status: (input: AgentChannelDeliveryStatusInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"status">
  text?: string
  workspace?: ReadonlyWorkspaceFacade
}

export type AgentChannelDeliveryEffectHandler<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
> = (context: AgentChannelDeliveryEffectContext<TRuntimeConfig>) => MaybePromise<void>

export type AgentChannelDeliveryEffects<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
> = Partial<Record<AgentChannelDeliveryEffectKind, AgentChannelDeliveryEffectHandler<TRuntimeConfig> | readonly AgentChannelDeliveryEffectHandler<TRuntimeConfig>[]>>
export type AgentChannelDeliveryFinishEffectResult =
  AgentChannelDeliveryEffectIntent | readonly AgentChannelDeliveryEffectIntent[] | false | null | undefined
export type AgentChannelDeliveryFinishEffectCallback<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> = {
  (context: AgentChannelDeliveryFinishEffectContext<TRuntimeConfig, CALL_OPTIONS>, event?: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>): MaybePromise<AgentChannelDeliveryFinishEffectResult>
  active?: (context: AgentChannelDeliveryFinishEffectContext<TRuntimeConfig, CALL_OPTIONS>) => boolean
  kind?: AgentChannelDeliveryEffectKind
}
export type AgentChannelDeliveryFinishEffect<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> =
  | AgentChannelDeliveryEffectIntent
  | readonly AgentChannelDeliveryEffectIntent[]
  | AgentChannelDeliveryFinishEffectCallback<TRuntimeConfig, CALL_OPTIONS>

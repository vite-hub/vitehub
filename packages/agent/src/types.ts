import type { ChannelDefinition } from "@vite-hub/channels"
import type { EnvVariableDeclaration } from "@vite-hub/env"
import type { ChatGPTGateway } from "@vite-hub/gateways"
import type { AgentActivity, Message, StreamEvent } from "./messages.ts"
import type { AiGateway, AskAnswerType, AskQuestion } from "@vite-hub/gateways"
import type { AgentRunEventPublisher, AgentRunEvents } from "./run-events.ts"
import type { AgentInvocationAnnotationValue, AgentInvocationRecord, AgentInvocations } from "./invocations.ts"
import type { AgentInvocationsSetting } from "./invocations/app.ts"
import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"
import type { AgentPublicError } from "./agent-error.ts"
import type { JSONSchema7 } from "json-schema"
import type { Adapter, AdapterPostableMessage, CardElement, IdentityResolver, StateAdapter, TranscriptsConfig } from "chat"
import type { LanguageModel } from "ai"
import type {
  Duration,
  MaybePromise,
  MaybeResolvable,
  ExecutionAuthority,
  ExecutionBudget,
  ExecutionBudgetOptions,
  Resolvable,
  RuntimeCapabilities,
  RuntimeCapabilityHandle,
  RuntimeDiagnosticError,
  RuntimeHostContext,
  RuntimeWaitUntil,
  OpenTelemetryLogRecordView,
  OpenTelemetrySpanView,
} from "@vite-hub/runtime"

import type {
  ReadonlyWorkspaceFacade,
  WritableWorkspaceFacade,
  WorkspaceDefinition,
  WorkspaceDefinitionInput,
  WorkspaceMaterializeMode,
  WorkspaceName,
  WorkspaceRules,
  WorkspaceSourceInput,
} from "@vite-hub/workspace"
import type { SandboxDefinition, SandboxToolchain } from "@vite-hub/sandbox"
import type { channelDeliveryHandlers } from "./internal/channel-delivery-handlers.ts"
import type { ProviderAgentRuntimeLoader, providerAgentRuntime } from "./internal/provider-driver-runtime.ts"
import type { ProviderHarness } from "./internal/provider-profiles.ts"
import type { ReplayChannelResult } from "./channel-replay.ts"

export type {
  ExecutionBudget,
  ExecutionBudgetOptions,
  MaybePromise,
  MaybeResolvable,
  Resolvable,
}

export type AgentRuntimeName = "cloudflare-agents" | "deno" | "unknown" | "vercel" | "vite"
export type AgentRuntime = "auto" | AgentRuntimeName
export type AgentExecution = "inline" | "sandbox" | "workflow"
export type AgentRuntimeBinding = false | AgentWorkflowRuntimeBinding

export interface AgentWorkflowRuntimeBinding {
  kind: "workflow"
  name?: string
}
export type AgentWaitUntil = RuntimeWaitUntil
export interface AgentHealthDescriptor {
  handler?: (request: Request, options?: Record<string, unknown>) => MaybePromise<Response>
}
export type AgentCapabilityHandle<TKind extends string = string, TValue = unknown> = RuntimeCapabilityHandle<TKind, TValue>
export type AgentCapabilities = RuntimeCapabilities

export interface AgentRuntimeConfig {}

/** Sandbox used by a built-in provider Driver. Callbacks resolve once per invocation. */
export type AgentSandboxDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
> = SandboxDefinition<AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS, TContextValues>>

export interface AgentHostIdentity {
  readonly name: string
  readonly workspace?: WorkspaceName
}

export interface AgentRuntimeContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends Omit<RuntimeHostContext<TRuntimeConfig>, "cloudflare" | "platform" | "runtime"> {
  agentIdentity?: AgentHostIdentity
  channelDelivery?: AgentChannelDelivery
  cloudflare?: RuntimeHostContext<TRuntimeConfig>["cloudflare"]
  toolStepReporter?: (step: AgentToolStep) => MaybePromise<void>
  run?: AgentRunMetadata
  runtime: AgentRuntimeName
}

/**
 * Runtime Context that a caller passes as `runtimeContext` to `runAgent()` and `streamAgent()`, and to `startAgentInvocation()`.
 * ViteHub creates a fresh memo cache for the Invocation when `memo` is absent.
 */
export type AgentRuntimeContextInput<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  Omit<AgentRuntimeContext<TRuntimeConfig>, "memo"> & Partial<Pick<AgentRuntimeContext<TRuntimeConfig>, "memo">>

export type ResolvedAgentRuntimeContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  AgentRuntimeContext<TRuntimeConfig> & {
    capabilities: RuntimeCapabilities
    runtimeConfig: TRuntimeConfig
  }

export type AgentCallbackContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  Omit<ResolvedAgentRuntimeContext<TRuntimeConfig>, "runtimeConfig"> & {
    runEvents?: AgentRunEventPublisher
  }

export type AgentInvokerMeta = Record<string, unknown>

export interface AgentInvoker<TMeta extends AgentInvokerMeta = AgentInvokerMeta> {
  email?: {
    address: string
    domain: string
  }
  id: string
  kind?: "anonymous" | "chat" | (string & {})
  label?: string
  meta?: TMeta
}


export interface AgentAccessWorkspaceScopeContext<TScopeName extends string = string> {
  all: boolean
  paths: string[]
  role: "viewer" | "admin" | (string & {})
  scope: TScopeName
  sources: string[]
}

export interface AgentAccessInvocationContextValue<TScopeName extends string = string> {
  workspaceScope?: AgentAccessWorkspaceScopeContext<TScopeName>
}

declare global {
  interface ViteHubAgentInvocationContextValues {
    "agent.colocatedSkills": Record<string, WorkspaceSourceInput>
    "agent.invocation.traceId": string
    "agent.output.eventObserver": (event: StreamEvent) => void
    "agent.output.progressSummary": boolean
    "agent.trigger": { channelId?: string, id?: string, name?: string, source?: "capability" | "channel" }
    "channel.delivery.titleDelivered": boolean
    "chat.channelState": { adapterName?: string, keyPrefix: string, state: StateAdapter }
    "chat.finish": AgentChatFinishExtension
    /** The page that `page()` works, when the run has no request that names it with the `x-vitehub-page` header. */
    page: { id: string }
    "vitehub.channel.final-output": boolean
    "vitehub.title.response-fallback": boolean
    "workspace.sourceResolution.definition": WorkspaceDefinition
  }
  interface ViteHubAgentFinishExtensions {}
  interface ViteHubAgentOutputExtensions {}
}

export interface AgentInvocationContextValues extends ViteHubAgentInvocationContextValues {
  access: AgentAccessInvocationContextValue
  "agent.errorHook": boolean
  "agent.finishHook": boolean
  "agent.inspection.configurationUpdated": () => Promise<void>
  "chat.sessionId": string
  "channel.delivery.effects": AgentChannelDeliveryEffectIntent[]
  "channel.delivery.finishEffects": AgentChannelDeliveryFinishEffect[]
  "channel.delivery.supportsTitle": boolean
  "channel.message": unknown
  invoker: AgentInvoker
}

type AgentInvocationCallbackContextKey = {
  [Key in keyof ViteHubAgentInvocationContextValues]: Key extends string
    ? Key extends "chat" | "invoker" | `agent.${string}` | `channel.delivery.${string}` | `chat.${string}` | `workspace.${string}`
      ? never
      : Key
    : never
}[keyof ViteHubAgentInvocationContextValues]

interface AgentInvocationCallbackContextValues extends Partial<Pick<ViteHubAgentInvocationContextValues, AgentInvocationCallbackContextKey>> {
  access?: AgentAccessInvocationContextValue
}

export type AgentRunInputContextValues = Partial<AgentInvocationContextValues> & Record<string, unknown>

export interface AgentInvocationContextStore<TValues extends object = AgentInvocationContextValues> {
  entries: () => IterableIterator<[string, unknown]>
  get: {
    <TKey extends keyof TValues & string>(id: TKey): TValues[TKey] | undefined
    (id: string): unknown
  }
  has: (id: string) => boolean
  set: {
    <TKey extends keyof TValues & string>(id: TKey, value: TValues[TKey], options?: { overwrite?: boolean }): void
    (id: string, value: unknown, options?: { overwrite?: boolean }): void
  }
  toJSON: () => Record<string, unknown>
}

export interface AgentInvokerResolveContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
> extends AgentCallbackContext<TRuntimeConfig> {
  context: AgentInvocationContextStore<TContextValues>
  defaultInvoker: AgentInvoker
  input: AgentRunInput<CALL_OPTIONS>
  profiles: readonly TProfile[]
  run?: AgentRunMetadata
  selectedProfile?: TProfile
}

export interface AgentInvokerOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
> {
  profiles?: readonly TProfile[]
  resolve?: (context: AgentInvokerResolveContext<TRuntimeConfig, CALL_OPTIONS, TProfile, TContextValues>) => MaybePromise<AgentInvoker | null | undefined>
}

export interface AgentRunInput<
  CALL_OPTIONS = unknown,
  TContext extends object = AgentRunInputContextValues,
  TData = unknown,
> {
  abortSignal?: AbortSignal
  /** Invocation-owned execution limits. The runtime creates one shared budget for the run. */
  executionBudget?: Omit<ExecutionBudgetOptions, "signal">
  context?: TContext
  /**
   * Structured Invocation input. `defineAgent({ data })` validates it before Capabilities, hooks, and the Driver run.
   * Model and provider Drivers do not read it; use `prompt` or `messages` for model text.
   */
  data?: TData
  message?: string | Message
  messages?: Message[]
  /**
   * Record Channel message writes in the trace instead of calling the provider.
   * Read methods still run.
   */
  dryRun?: boolean
  options?: CALL_OPTIONS
  prompt?: string | Message[]
  timeout?: number
}

export interface AgentScheduleInvocationInput {
  id: string
  kind: "schedule"
  runId?: string
  scheduleId?: string
  scheduledAt: Date
  target?: string
}

export interface AgentActivityLink {
  label: string
  url: string
}

export type AgentActivityStatus = "cancelled" | "completed" | "failed" | "queued" | "running" | "waiting"

export type AgentActivityTaskStatus = "completed" | "in-progress" | "pending"

export type AgentActivityTarget =
  | boolean
  | number
  | string
  | null
  | readonly AgentActivityTarget[]
  | { readonly [key: string]: AgentActivityTarget }

export interface AgentActivityTask {
  status: AgentActivityTaskStatus
  title: string
}

export interface AgentRunActivity {
  links?: readonly AgentActivityLink[]
  runId?: string
  target: AgentActivityTarget
}

export interface AgentRunMetadata<TOrigin extends string = string> {
  activity?: AgentRunActivity
  annotations?: Record<string, AgentInvocationAnnotationValue>
  channelId?: string
  messageId?: string
  origin?: TOrigin
  runId: string
  threadId?: string
}

interface AgentTelemetryExportContextBase<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  agent: {
    name?: string
    version?: string
  }
  run?: AgentRunMetadata
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>
}

export interface AgentTelemetryLogsExportContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> extends AgentTelemetryExportContextBase<TRuntimeConfig> {
  records: readonly OpenTelemetryLogRecordView[]
  signal: "logs"
}

export interface AgentTelemetryTracesExportContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> extends AgentTelemetryExportContextBase<TRuntimeConfig> {
  signal: "traces"
  spans: readonly OpenTelemetrySpanView[]
}

export type AgentTelemetryExportContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  | AgentTelemetryLogsExportContext<TRuntimeConfig>
  | AgentTelemetryTracesExportContext<TRuntimeConfig>

export type AgentTelemetry<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> = {
  bivarianceHack(context: AgentTelemetryExportContext<TRuntimeConfig>): MaybePromise<void>
}["bivarianceHack"]

export interface AgentTelemetryContentOptions {
  inputs?: boolean
  instructions?: boolean
  outputs?: boolean
}

export interface AgentTelemetryRegistration<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> {
  content?: AgentTelemetryContentOptions
  exporter: AgentTelemetry<TRuntimeConfig>
  /** Export append-only LogRecords while the invocation is still running. */
  live?: boolean
}

export interface AgentCapabilityTelemetryContext {
  metadata: (metadata: Record<string, unknown>) => void
}

export type AgentCapabilityInspectionBinding = { $state: string } | { $item: string }

export type AgentCapabilityInspectionElement = {
  children?: string[]
  repeat?: { statePath: string, key?: string }
} & (
  | { type: "Stack", props: Record<string, never> }
  | { type: "Section", props: { title: string | AgentCapabilityInspectionBinding } }
  | { type: "Text", props: { text: string | AgentCapabilityInspectionBinding } }
  | { type: "KeyValue", props: { label: string | AgentCapabilityInspectionBinding, value: AgentInspectionValue } }
  | { type: "Tools", props: { names?: string[] | AgentCapabilityInspectionBinding, mcpServer?: string | AgentCapabilityInspectionBinding } }
)

/** Read-only JSON Render spec. The inspector owns the component catalog. */
export interface AgentCapabilityInspectionView {
  root: string
  elements: Record<string, AgentCapabilityInspectionElement>
}

export interface AgentCapabilityInspectionDefinition {
  label: string
  view?: AgentCapabilityInspectionView
}

export interface AgentCapabilityInspection extends AgentCapabilityInspectionDefinition {
  truncated?: boolean
  state?: Record<string, AgentInspectionValue>
}

export interface AgentTelemetryCapabilityMetadata {
  id: string
  inspection?: AgentCapabilityInspection
  metadata?: Record<string, AgentInspectionValue>
}

export interface AgentToolInspection {
  /** Capability that registered this tool, when known. */
  capabilityId?: string;
  description?: string
  /** The tool's declared `icon`. Kept when content capture is off. */
  icon?: string
  inputSchema?: AgentInspectionValue
  name: string
  mcp?: { server: string, name: string }
  /** The tool's declared `title`. Kept when content capture is off, like Capability inspection labels. */
  label?: string
  outputSchema?: AgentInspectionValue
}

export interface AgentTelemetryConfiguration {
  agent?: {
    name?: string
    version?: string
  }
  capabilities?: AgentTelemetryCapabilityMetadata[]
  channels?: Array<{
    id: string
    kind: string
  }>
  driver: {
    kind: AgentDriverKind
    model?: {
      /** `emulate` when `VITEHUB_MODELS=emulate` sends the model requests to the AI emulator. */
      gateway?: string
      id?: string
      provider?: string
    }
    provider?: string
  }
  /** Stable SHA-256 of the resolved behavior-relevant configuration. */
  fingerprint?: string
  instructions?: string[]
  runtime: {
    name: string
  }
  tools?: AgentToolInspection[]
  workspace?: {
    mode: AgentCapabilityMode
    name?: string
    /** Retained Workspace head resolved before the Driver starts. */
    revision?: string
    ref?: string
    sources?: Array<string | { id: string, repository?: string }>
  }
}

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

export interface AgentRunCallbackContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TData = unknown,
> extends AgentCallbackContext<TRuntimeConfig> {
  context: AgentInvocationContextStore<TContextValues>
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, TData>
  invoker: AgentInvoker
  run?: AgentRunMetadata
}

export interface AgentInterceptContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TData = unknown,
> extends AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData> {
  /** Invocation `data` after `defineAgent({ data })` validation. */
  data: TData
}

/**
 * Handles an Invocation before the Driver runs.
 * Return `undefined` to continue to the Driver. Return another value to finish the Invocation with that value as its output.
 */
export type AgentInterceptHandler<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TData = unknown,
  TIntercept = unknown,
> = (context: AgentInterceptContext<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData>) => MaybePromise<TIntercept | undefined>

export interface AgentRunResult<TOutput = unknown> {
  artifacts?: readonly PublishedAgentDeliveryArtifact[]
  finishReason?: unknown
  /**
   * Output of the Invocation after `runAgent()` consumes its streams: the `driver.output` schema value, the
   * `driver.ask` answers, the `intercept` value, or the value that a `run` Driver returns.
   */
  output?: TOutput
  raw?: unknown
  /** The provider runtime event log that `driver.sessionLog` named. It outlives the Invocation. */
  sessionLog?: string
  text?: string
  usage?: unknown
  usageRecord?: AgentUsageRecord
  warnings?: unknown
}

export interface AgentFinishExtensionValues extends ViteHubAgentFinishExtensions {}
export interface AgentOutputExtensionValues extends ViteHubAgentOutputExtensions {}

export interface AgentInvocationExtensions<TValues extends object = Record<string, unknown>> {
  entries: () => Array<[string, unknown]>
  get<TKey extends keyof TValues & string>(capabilityId: TKey): TValues[TKey] | undefined
  get<TKey extends keyof TValues & string, TField extends keyof NonNullable<TValues[TKey]> & string>(
    capabilityId: TKey,
    key: TField
  ): NonNullable<TValues[TKey]>[TField] | undefined
  get(capabilityId: string): unknown
  get(capabilityId: string, key: string): unknown
  toJSON: () => Record<string, unknown>
}

export type AgentFinishExtensions = AgentInvocationExtensions<AgentFinishExtensionValues>
export type AgentOutputExtensions = AgentInvocationExtensions<AgentOutputExtensionValues>

export interface AgentOutputExtensionEvent {
  extensions: AgentOutputExtensions
  result: unknown
}

export interface AgentFinishEvent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TData = unknown,
> {
  error?: unknown
  errorMessage?: string
  extensions: AgentFinishExtensions
  input: AgentRunInput<CALL_OPTIONS, AgentRunInputContextValues, TData>
  invoker: AgentInvoker
  invocation: {
    /** True when output consumption was cancelled instead of completed. */
    cancelled?: boolean
    durationMs: number
    resultKind?: string
    run?: AgentRunMetadata
    /** The `traceId` of the stored invocation record. Present when the Agent has an invocation journal. */
    traceId?: string
    usage?: AgentUsageRecord
  }
  result?: TOutput
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig> & { runEvents?: AgentRunEventPublisher }
  text?: string
  toolResults: AgentToolStepItem[]
}

export type AgentFinishHookEvent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = Omit<AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS, TOutput, TData>, "error" | "errorMessage"> & {
  /** The Channel message that started this Invocation, or `undefined` without a Channel. */
  message: TMessage
  reaction: (input: AgentChannelDeliveryReactionInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reaction">
  reply: (input: AgentChannelDeliveryReplyInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reply">
  status: (input: AgentChannelDeliveryStatusInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"status">
}

export type AgentErrorHookEvent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = Omit<AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS, unknown, TData>, "error" | "errorMessage" | "result" | "text"> & {
  error: unknown
  errorMessage: string
  /** The Channel message that started this Invocation, or `undefined` without a Channel. */
  message: TMessage
  publicError: AgentPublicError
  reaction: (input: AgentChannelDeliveryReactionInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reaction">
  reply: (input: AgentChannelDeliveryReplyInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"reply">
  status: (input: AgentChannelDeliveryStatusInput, options?: AgentChannelDeliveryEffectIntentOptions) => AgentChannelDeliveryEffectIntent<"status">
}

export type AgentErrorHook<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = {
  bivarianceHack(event: AgentErrorHookEvent<TRuntimeConfig, CALL_OPTIONS, TMessage, TData>): MaybePromise<void | AgentChannelDeliveryFinishEffectResult>
}["bivarianceHack"]

export type AgentFinishHook<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = {
  bivarianceHack(event: AgentFinishHookEvent<TRuntimeConfig, CALL_OPTIONS, TOutput, TMessage, TData>): MaybePromise<void | AgentChannelDeliveryFinishEffectResult>
}["bivarianceHack"]

export type AgentInputHook<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TData = unknown,
> = {
  bivarianceHack(context: AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData>): MaybePromise<void>
}["bivarianceHack"]

export interface AgentInvocationHooks<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> {
  "agent:error"?: AgentErrorHook<TRuntimeConfig, CALL_OPTIONS, TMessage, TData>
  "agent:finish"?: AgentFinishHook<TRuntimeConfig, CALL_OPTIONS, TOutput, TMessage, TData>
  "agent:input"?: AgentInputHook<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData>
}

export type AgentHookOwner = "agent" | "capability" | "channel" | "runtime" | "integration" | (string & {})
export type AgentHookOutcome = "error" | "success"

export interface AgentHookObserverEvent {
  durationMs: number
  error?: RuntimeDiagnosticError
  ids?: Record<string, string | undefined>
  metadata?: Record<string, unknown>
  name: string
  outcome: AgentHookOutcome
  owner: AgentHookOwner
  phase?: string
}

export type AgentHookObserver = (event: Readonly<AgentHookObserverEvent>) => MaybePromise<void>

export interface AgentHookObserverHooks {
  "hook:observe"?: AgentHookObserver | readonly AgentHookObserver[]
}

export interface AgentRunContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  Name extends WorkspaceName = WorkspaceName,
  TContextValues extends object = AgentInvocationContextValues,
> extends AgentCallbackContext<TRuntimeConfig> {
  adapter?: AgentAdapter<CALL_OPTIONS>
  context: AgentInvocationContextStore<TContextValues>
  /** Shared limits owned by the enclosing Agent Invocation. */
  executionBudget?: ExecutionBudget
  input: AgentRunInput<CALL_OPTIONS>
  invoker: AgentInvoker
  messages: Message[]
  prompt?: string
  providerTools?: AgentProviderToolContribution[]
  tools?: AgentToolSet
  workspace?: ReadonlyWorkspaceFacade<Name> | WritableWorkspaceFacade<Name>
}

export type AgentRunHandler<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
> = (context: AgentRunContext<TRuntimeConfig, CALL_OPTIONS, WorkspaceName, TContextValues>) => MaybePromise<Response | AgentRunResult | AsyncIterable<StreamEvent> | unknown>

export type AgentToolResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
> = MaybeResolvable<AgentToolSet | undefined, AgentCallbackContext<TRuntimeConfig>>

export type AgentToolResolverWithWorkspace<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | Record<string, unknown>
  | undefined
  | ((context: AgentAdapterMetadataContext<TRuntimeConfig, Name>) => MaybePromise<unknown>)

export type AgentCapabilityMode = "read" | "write"
export type AgentDriverKind = "ask" | "external" | "model" | "provider" | "run"

export interface AgentCapabilityCliStandardSchemaResultSuccess<T = unknown> {
  issues?: undefined
  value: T
}

export interface AgentCapabilityCliStandardSchemaResultFailure {
  issues: readonly unknown[]
}

export interface AgentCapabilityCliStandardSchemaV1<T = unknown> {
  "~standard": {
    validate: (input: unknown) => AgentCapabilityCliStandardSchemaResultSuccess<T> | AgentCapabilityCliStandardSchemaResultFailure | Promise<AgentCapabilityCliStandardSchemaResultSuccess<T> | AgentCapabilityCliStandardSchemaResultFailure>
  }
}

export type AgentCapabilityCliOutputFormat = "json" | "text"

export interface AgentCapabilityCliOutputDefinition<TOutput = unknown> {
  format?: AgentCapabilityCliOutputFormat
  schema?: AgentCapabilityCliStandardSchemaV1<TOutput>
}

export interface AgentCapabilityCliRunContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TInput = unknown,
> {
  argv: readonly string[]
  context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>
  input: TInput
  json: boolean
}

export interface AgentCapabilityCliCommand<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TInput = unknown,
  TOutput = unknown,
> {
  commands?: Record<string, AgentCapabilityCliCommand<TRuntimeConfig, Name>>
  description?: string
  effects?: readonly string[]
  examples?: readonly string[]
  input?: AgentCapabilityCliStandardSchemaV1<TInput>
  output?: AgentCapabilityCliStandardSchemaV1<TOutput> | AgentCapabilityCliOutputDefinition<TOutput>
  rest?: true
  run?: {
    bivarianceHack(context: AgentCapabilityCliRunContext<TRuntimeConfig, Name, TInput>): MaybePromise<TOutput>
  }["bivarianceHack"]
}

export interface AgentCapabilityCliContribution<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  commands: Record<string, AgentCapabilityCliCommand<TRuntimeConfig, Name>>
  description?: string
  name: string
}

export type AgentCapabilityCliResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | AgentCapabilityCliContribution<TRuntimeConfig, Name>
  | ((context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<AgentCapabilityCliContribution<TRuntimeConfig, Name> | undefined>)

export interface AgentCapabilityCliExecutionInput {
  argv?: readonly string[]
  input?: unknown
  json?: boolean
}

export interface AgentCapabilityCliExecutionResult<TOutput = unknown> {
  argv: string[]
  capability: string
  cli: string
  command: string
  durationMs: number
  exitCode: number
  json?: TOutput
  outputTruncated: false
  stderr: string
  stdout: string
}

export interface AgentCapabilityRequirement {
  primitive?: "workspace-shell" | "blob" | "db" | "kv" | "mcp" | "sandbox" | "skills" | "workspace" | (string & {})
  workspace?: {
    mode?: AgentCapabilityMode
    paths?: string[]
    required?: boolean
  }
}

export interface AgentCapabilityContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentAdapterMetadataContext<TRuntimeConfig, Name> {
  abortSignal?: AbortSignal
  /** Shared limits owned by the enclosing Agent Invocation. */
  executionBudget?: ExecutionBudget
  invocation?: { input: AgentCapabilityInputContext, kind?: "run" | "stream" }
  mode?: AgentCapabilityMode
  runtimeContext?: ResolvedAgentRuntimeContext
  /** The enclosing normalized driver, available to capabilities for inheritance. */
  agentDriver?: unknown
  /** The Driver of the Agent Definition, set only when a Channel Driver runs the Invocation. Capabilities that start their own Driver call, such as `title()`, inherit this one. */
  definitionDriver?: unknown
  workspaceDefinition?: WorkspaceDefinition
}

export interface AgentCapabilityInputContext {
  get: () => AgentRunInput
  messages: () => Message[]
  set: (input: AgentRunInput) => void
  setMessages: (messages: Message[]) => void
}

export type AgentCapabilityToolResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | Record<string, unknown>
  | ((context: AgentCapabilityContext<TRuntimeConfig, Name>) => MaybePromise<Record<string, unknown> | undefined>)

export interface AgentCapabilityWorkspaceContribution {
  rules?: WorkspaceRules
  sources?: Record<string, WorkspaceSourceInput>
}

export interface AgentCapabilityWorkspaceContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentCapabilityContext<TRuntimeConfig, Name> {
  /** Workspace paths that the Invocation's Driver materializes. */
  workspaceMaterializationPaths?: readonly string[]
}

export type AgentCapabilityWorkspaceContributionResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | AgentCapabilityWorkspaceContribution
  | ((context: AgentCapabilityWorkspaceContext<TRuntimeConfig, Name>) => MaybePromise<AgentCapabilityWorkspaceContribution | false | null | undefined>)

export type AgentCapabilityPhase = "configure" | "prepare" | "bind" | "input" | "resolve" | "output" | "close"
export type AgentCapabilityHookName = `capability:${AgentCapabilityPhase}` | `capability:${AgentCapabilityPhase}:after`

export type AgentDriverContributionKind = "Capability tools" | "provider tools"

export interface AgentDriverContribution {
  capabilityId: string
  kind: AgentDriverContributionKind
  names?: string[]
}

/**
 * Each callback receives copies of tool definitions, one per key, preserving prototypes, property flags, and accessor behavior.
 * Accessors and executors use bound functions to retain their contributed instance as receiver. Their function identities can change.
 * Rename non-MCP tools using the supplied definitions to retain Capability ownership.
 * MCP renames must retain metadata.mcpServer and metadata.originalName. Same-key replacements inherit them.
 */
export type AgentToolTransform = (tools: AgentToolSet | undefined) => MaybePromise<AgentToolSet | undefined>
export interface AgentProviderToolContribution {
  args?: Record<string, unknown>
  id: `${string}.${string}`
  name: string
}
export type AgentOutputRenderer = (
  result: unknown,
  context: AgentCapabilityRuntimeContext,
) => MaybePromise<unknown>
export type AgentOutputExtensionProvider = (event: AgentOutputExtensionEvent) => MaybePromise<unknown>
export type AgentFinishExtensionProvider<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> = {
  bivarianceHack(event: AgentFinishEvent<TRuntimeConfig, CALL_OPTIONS>): MaybePromise<unknown>
}["bivarianceHack"]

export interface AgentCapabilityStateRequirement {
  name: string
  optional?: boolean
}

export type AgentCapabilityHooks<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = Partial<Record<AgentCapabilityHookName, (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>>>

export interface AgentCapabilityRuntimeContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentCapabilityContext<TRuntimeConfig, Name> {
  capability: AgentCapabilityDefinition<TRuntimeConfig, Name>
  inspection: {
    /** Replace this Capability's captured state without running inspection-time work. */
    set: (state: Record<string, AgentInspectionValue>) => Promise<void>
  }
  input: AgentCapabilityInputContext
  invocation: { input: AgentCapabilityInputContext, kind: "run" | "stream" }
  delivery: {
    effect: (intent: AgentChannelDeliveryEffectIntent) => void
    finishEffect: (effect: AgentChannelDeliveryFinishEffect) => void
  }
  model: {
    resolve: (model?: AgentModelResolver<TRuntimeConfig, Name>, options?: { abortSignal?: AbortSignal, source?: "definition" }) => Promise<unknown>
  }
  modelExecution: {
    instrument: (instrumentation: AgentModelExecutionInstrumentation<TRuntimeConfig>) => void
  }
  output: {
    extensions: AgentOutputExtensions
    final: (renderer: AgentOutputRenderer, options?: { order?: "last" }) => void
    provide: (value: unknown | AgentOutputExtensionProvider) => void
    render: (renderer: AgentOutputRenderer) => void
  }
  providerTools: {
    add: (tool: AgentProviderToolContribution) => void
  }
  finish: {
    provide: (value: unknown | AgentFinishExtensionProvider) => void
  }
  state: {
    require: (name: string, options?: { optional?: boolean }) => void
  }
  telemetry: AgentCapabilityTelemetryContext
  tools: {
    add: (tools: AgentToolSet | undefined) => void
    transform: (transform: AgentToolTransform) => void
  }
}

export interface AgentCapabilityTypeContract {
  inputContext?: object
  invocationContext?: object
  workspaceSources?: string
}

export interface AgentCapabilityDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TTypeContract extends AgentCapabilityTypeContract = AgentCapabilityTypeContract,
> {
  readonly __vitehubTypeContract?: TTypeContract
  bind?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  capabilities?: readonly AgentCapabilityDefinition<TRuntimeConfig, Name>[]
  cli?: AgentCapabilityCliResolver<TRuntimeConfig, Name>
  close?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  configure?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  /**
   * Combine this Capability with the parent's Capability of the same `id` when an Agent uses
   * `defineAgent({ extends })`. Return the Capability that the child uses; it must keep the same `id`.
   * Without `extend`, the child's Capability replaces the parent's.
   */
  extend?: (inherited: AgentCapabilityDefinition<TRuntimeConfig, Name>) => AgentCapabilityDefinition<TRuntimeConfig, Name>
  finish?: AgentFinishExtensionProvider<TRuntimeConfig>
  hooks?: AgentCapabilityHooks<TRuntimeConfig, Name>
  id: string
  inspection?: AgentCapabilityInspectionDefinition
  /** Set to false when the Capability has no model-facing behavior to explain in Agent Driver Instructions. */
  instructionCoverage?: boolean
  input?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<Response | void>
  metadata?: Record<string, unknown>
  mode?: AgentCapabilityMode
  output?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  prepare?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  requires?: AgentCapabilityRequirement[]
  resolve?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  telemetry?: AgentTelemetryRegistration<TRuntimeConfig>
  tools?: AgentCapabilityToolResolver<TRuntimeConfig, Name>
  triggers?: Record<string, AgentTriggerDefinition<TRuntimeConfig, Name, any, any>>
  workspaceSources?: WorkspaceDefinition["sources"]
  workspace?: AgentCapabilityWorkspaceContributionResolver<TRuntimeConfig, Name>
}

export type AgentCapabilityInput<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = AgentCapabilityDefinition<TRuntimeConfig, Name>

declare const agentStaticCapabilitiesListBrand: unique symbol

export type AgentCapabilitiesList<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = readonly AgentCapabilityInput<TRuntimeConfig, Name>[]

export type AgentStaticCapabilitiesList<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = readonly AgentCapabilityInput<TRuntimeConfig, Name>[] & {
  readonly [agentStaticCapabilitiesListBrand]?: true
}

export type IsTypedAgentStaticCapabilitiesList<T> =
  typeof agentStaticCapabilitiesListBrand extends keyof T ? true : false

export interface AgentCapabilitiesResolverContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> extends AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS>, AgentInvocationCallbackContextValues {
  abortSignal?: AbortSignal
  driver: {
    kind: AgentDriverKind
  }
}

export type AgentCapabilitiesResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  CALL_OPTIONS = unknown,
  TCapabilities extends AgentCapabilitiesList<TRuntimeConfig, Name> = AgentCapabilitiesList<TRuntimeConfig, Name>,
> = (
  context: AgentCapabilitiesResolverContext<TRuntimeConfig, CALL_OPTIONS>,
) => MaybePromise<TCapabilities>

export type AgentCapabilitiesInput<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  CALL_OPTIONS = unknown,
> = AgentStaticCapabilitiesList<TRuntimeConfig, Name> | AgentCapabilitiesResolver<TRuntimeConfig, Name, CALL_OPTIONS>

export type AgentAdapterInstructionsValue = string | string[]

export type AgentAdapterInstructions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | AgentInstructionsContent<TRuntimeConfig, Name>
  | {
    /** Markdown with exactly one {{{ instructions }}} slot outside code. */
    template: AgentInstructionsContent<TRuntimeConfig, Name>
    /** Default slot content. Extending instructions replaces this content. */
    content?: AgentInstructionsContent<TRuntimeConfig, Name>
  }
  | {
    /** Discard an inherited template and use this document. */
    mode: "replace"
    value: AgentInstructionsContent<TRuntimeConfig, Name>
  }
  | {
    /**
     * Receive the inherited instructions as one document and return the new document.
     * Without a parent, `inherited` is an empty string.
     */
    extend: (inherited: string) => string
  }

export type AgentInstructionsContent<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | AgentAdapterInstructionsPart<TRuntimeConfig, Name>
  | Array<AgentAdapterInstructionsPart<TRuntimeConfig, Name>>

export type AgentAdapterInstructionsPart<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> =
  | AgentAdapterInstructionsValue
  | ((context: AgentAdapterMetadataContext<TRuntimeConfig, Name>) => MaybePromise<AgentAdapterInstructionsValue | undefined>)

export interface AgentGatewayModel {
  apiKey?: string | { unseal: () => string }
  id: string
}

export type AgentModelInput = AgentGatewayModel | LanguageModel | string

export interface AgentModelResolverContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentAdapterMetadataContext<TRuntimeConfig, Name> {
  abortSignal?: AbortSignal
  runtimeConfig: TRuntimeConfig
}

export type AgentModelResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = AgentModelInput | {
  bivarianceHack(context: AgentModelResolverContext<TRuntimeConfig, Name>): MaybePromise<AgentModelInput>
}["bivarianceHack"]

export interface AgentModelInstrumentationContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends AgentCallbackContext<TRuntimeConfig> {
  context: AgentInvocationContextStore
  invoker: AgentInvoker
  model: unknown
  run?: AgentRunMetadata
}

export type AgentModelInstrumentation<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  (context: AgentModelInstrumentationContext<TRuntimeConfig>) => MaybePromise<unknown>

export interface AgentCallSettingsInstrumentationContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> extends AgentCallbackContext<TRuntimeConfig> {
  callSettings: Readonly<Record<string, unknown>>
  context: AgentInvocationContextStore
  input: AgentRunInput<CALL_OPTIONS>
  invoker: AgentInvoker
  model: unknown
  run?: AgentRunMetadata
  tools?: AgentToolSet
}

export type AgentCallSettingsInstrumentation<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> =
  (context: AgentCallSettingsInstrumentationContext<TRuntimeConfig, CALL_OPTIONS>) => MaybePromise<Record<string, unknown> | void>

export interface AgentModelExecutionInstrumentation<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> {
  callSettings?: AgentCallSettingsInstrumentation<TRuntimeConfig, CALL_OPTIONS>
  model?: AgentModelInstrumentation<TRuntimeConfig>
}

export interface AgentDriverCapacityQueueOptions {
  maxPending: number
  timeout?: number
}

export interface AgentDriverCapacitySampleContext {
  active: number
  concurrency: number
  pending: number
  signal: AbortSignal
}

export interface AgentDriverCapacitySample {
  concurrency: number
  reason?: string
}

export interface AgentDriverAdaptiveCapacityOptions {
  fallbackConcurrency?: number
  intervalMs?: number
  rampUp?: number
  sample: (context: AgentDriverCapacitySampleContext) => MaybePromise<AgentDriverCapacitySample>
  sampleTimeoutMs?: number
}

export interface AgentDriverCapacityOptions {
  adaptive?: AgentDriverAdaptiveCapacityOptions
  concurrency: number
  queue?: AgentDriverCapacityQueueOptions
}

export interface AgentAttachmentExecutionOptions {
  maxBytes?: number
}

export interface AgentModelExecutionOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
> {
  attachments?: AgentAttachmentExecutionOptions
  callSettings?: Record<string, unknown>
  instrumentation?: AgentModelExecutionInstrumentation<TRuntimeConfig, CALL_OPTIONS>
  repairToolCall?: boolean
  stepLimit?: number
  workspaceFallback?: boolean | {
    enabled?: boolean
    maxToolResults?: number
  }
}

export type AgentProviderPermissions = "allow-all" | "allow-edits" | "allow-edits-unattended" | "ask"

type SingleAttemptAgentOutputDefinition<TOutput> = Omit<AgentOutputDefinition<TOutput>, "maxAttempts"> & {
  maxAttempts?: never
}

export interface AgentProviderUsageLimits {
  checkedAt: string
  windows: readonly {
    id: string
    kind: "session" | "weekly" | "monthly" | "other"
    label: string
    usedPercent: number
    resetsAt?: string
    windowDurationMins?: number
  }[]
  unavailable?: { reason: "unsupported" | "probeFailed" }
}

/** A provider-owned readiness dimension. Unknown means the provider did not expose evidence. */
export interface AgentProviderReadinessCheck {
  status: "ready" | "unavailable" | "unknown" | "unsupported"
  reason?: string
}

export interface AgentProviderStatus {
  /** Opaque scope for deduplicating shared limits. Never contains the credential itself. */
  account?: { id: string, kind: "credential" | "account" }
  agent: string
  provider?: BuiltInAgentDriverName
  readiness: "ready" | "unavailable" | "unknown" | "unsupported"
  checkedAt: string
  stale: boolean
  /**
   * Set when `VITEHUB_MODELS=emulate` is on and the Driver of this Agent runs on the AI emulator. Under the switch, the
   * check reads no credentials. A Driver that the emulator cannot run is `unavailable` with a `code` instead.
   */
  emulated?: { url: string }
  /** The diagnostic code that an Invocation fails with, when the check knows it, such as `AGENT_MODELS_EMULATE_ASK_UNSUPPORTED`. */
  code?: string
  installed?: boolean
  authenticated?: boolean
  /** Commands from `driver.requirements` that the Driver shell cannot find. Present when requirements are checked. */
  missingCommands?: string[]
  reason?: string
  usageLimits?: AgentProviderUsageLimits
  /** Evidence for the configured model, when the provider reports its model catalogue. */
  modelCompatibility?: AgentProviderReadinessCheck
  /** Evidence for workspace or project spending capacity, when the provider reports it. */
  workspaceCapacity?: AgentProviderReadinessCheck
}

export interface AgentProviderDriverOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TOutput = unknown,
> {
  capacity?: AgentDriverCapacityOptions
  /**
   * Existing directory where the provider runs. The driver does not copy, snapshot, write back, or remove it.
   * Workspace Sources still materialize, but no Workspace session starts. Title and progress summary runs ignore it.
   */
  cwd?: AgentProviderWorkingDirectoryResolver<TRuntimeConfig>
  /** Provider process environment. Every resolved value is treated as a credential in persisted diagnostics. */
  env?: AgentProviderEnvironmentResolver<TRuntimeConfig>
  execution?: {
    attachments?: AgentAttachmentExecutionOptions
  }
  /**
   * Send model requests to an LLM proxy or gateway, such as `cliproxy({ url })` from `vite-hub/gateways`.
   * ViteHub writes the provider configuration and passes the key and headers in the provider environment.
   * A gateway replaces Codex `credentials`.
   */
  gateway?: AiGateway | ChatGPTGateway
  instructions?: AgentAdapterInstructions<TRuntimeConfig>
  launch?: AgentProviderLaunchResolver<TRuntimeConfig>
  model?: string
  output?: SingleAttemptAgentOutputDefinition<TOutput>
  /** Provider approval policy. Defaults to `"ask"`. `"allow-edits-unattended"` denies escalation without prompting; `"allow-all"` removes provider restrictions. */
  permissions?: AgentProviderPermissions
  providerSettings?: Record<string, unknown>
  /**
   * Commands the Driver shell needs, such as `git`, `gh`, or `unzip`.
   * `status()` checks them where the Driver runs. With `driver.launch`, a resolver is required
   * and each inspection probe checks commands in its shell before starting the provider.
   *
   * In `defineAgent({ extends })`, an array replaces the parent's list and a function receives it:
   * `requirements: inherited => [...inherited, 'kubectl']`. Without a parent the function receives `[]`.
   */
  requirements?: readonly string[] | ((inherited: readonly string[]) => readonly string[])
  /**
   * File for the Driver's NDJSON event log: one meta line, then the events read for the Invocation's turns.
   * Use a distinct path per Invocation. ViteHub resolves it once, appends to it, and never deletes it.
   * The result reports it as `sessionLog`. Without it, the log is temporary.
   */
  sessionLog?: AgentProviderWorkingDirectoryResolver<TRuntimeConfig>
  /** SQLite file used to persist provider session cursors across process restarts. */
  sessionStorePath?: string
  /**
   * Node.js and package manager pinned by the prepared checkout, with the same declaration as
   * `sandbox.toolchain`. ViteHub provisions them on this host and puts them first on the PATH of the
   * provider and every command it starts. With `defineAgent({ sandbox })`, declare `sandbox.toolchain` instead.
   */
  toolchain?: SandboxToolchain
}

export interface AgentProviderSealedCredential {
  unseal(): string
}

export type AgentProviderCredentialValue = string | AgentProviderSealedCredential

export interface AgentProviderCredentialContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
> extends Omit<AgentAdapterMetadataContext<TRuntimeConfig>, "invoker" | "workspace" | "fs"> {
  /** Inspection has no invocation, Invoker, or mounted Workspace. */
  purpose?: "invocation" | "inspection"
  invoker?: AgentAdapterMetadataContext<TRuntimeConfig>["invoker"]
  workspace?: AgentAdapterMetadataContext<TRuntimeConfig>["workspace"]
  fs?: AgentAdapterMetadataContext<TRuntimeConfig>["fs"]
  abortSignal?: AbortSignal
}

export type AgentProviderEnvironment = Record<string, string | undefined>

export type AgentProviderEnvironmentResolver<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  MaybeResolvable<AgentProviderEnvironment, AgentProviderCredentialContext<TRuntimeConfig>>

export type AgentProviderWorkingDirectoryResolver<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  MaybeResolvable<string, AgentProviderCredentialContext<TRuntimeConfig>>

export interface AgentProviderExitContext {
  /** Provider working directory, still available during this callback. It is temporary unless `driver.cwd` is set. */
  cwd: string
  /** Independent teardown deadline. Stop all I/O when this signal aborts. */
  abortSignal: AbortSignal
}

export interface AgentProviderLaunchCommand {
  /** Prepare the transport before inspection or launch. Runs outside provider probe deadlines; honor cancellation. */
  prepare?: (context: { abortSignal?: AbortSignal }) => MaybePromise<void>
  /** Host callback after provider shutdown, before Workspace cleanup. Not called by inspection or auxiliary runs. */
  onExit?: (context: AgentProviderExitContext) => MaybePromise<void>
  args?: readonly string[]
  command: string
}

export interface AgentProviderLaunchContext<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig>
  extends AgentProviderCredentialContext<TRuntimeConfig> {
  /** Executable the wrapper must start. Requirement inspection starts `sh`; invocations start the provider. */
  command: string
  /** Original provider executable. Use this to select a provider-specific runner. */
  providerCommand: string
  cwd: string
  environment: Readonly<AgentProviderEnvironment>
  /** Framework-owned environment names injected when the provider process starts. Filtered executors must forward them. */
  requiredEnvironment: readonly string[]
}

export type AgentProviderLaunchResolver<TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig> =
  MaybeResolvable<AgentProviderLaunchCommand, AgentProviderLaunchContext<TRuntimeConfig>>

export type AgentProviderCredentialResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
> = MaybeResolvable<AgentProviderCredentialValue, AgentProviderCredentialContext<TRuntimeConfig>>

export type { AiGateway } from "@vite-hub/gateways"

type KnownCodexReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
/** A non-empty reasoning effort advertised by the selected Codex model. */
export type CodexReasoningEffort = KnownCodexReasoningEffort | (string & Record<never, never>)
export type CodexReasoningSummary = "auto" | "concise" | "detailed" | "none"

/**
 * Access that Codex's `workspace-write` sandbox adds for `permissions: "allow-edits"` and `"allow-edits-unattended"`.
 * Without it, sandboxed commands have no network and can write only inside the working directory.
 */
export interface CodexWorkspaceWriteAccess {
  /** Let sandboxed commands use the network, for example to download packages. Defaults to `false`. */
  network?: boolean
  /**
   * Let sandboxed commands write the package manager store and caches where the provider runs:
   * `npm_config_store_dir`, `npm_config_cache_dir`, `~/.local/share/pnpm`, `~/.cache/pnpm`,
   * `~/.cache/node/corepack`, and `~/.npm`. ViteHub creates missing directories. Defaults to `false`.
   */
  packageCaches?: boolean
}

export interface CodexDriverOptions<TOutput = unknown> extends AgentProviderDriverOptions<AgentRuntimeConfig, TOutput> {
  credentialProfile?: string
  credentials?: AgentProviderCredentialResolver
  /** A gateway with a `codex` URL, such as `cliproxy()` or `openrouter()`, or `chatgpt()`. */
  gateway?: AiGateway<{ routes: "codex" }> | ChatGPTGateway
  /** Advanced Codex runtime settings passed to the provider runtime. */
  providerSettings?: Record<string, unknown>
  reasoningEffort?: CodexReasoningEffort
  reasoningSummary?: CodexReasoningSummary
  /** Network and package cache access for Codex's `workspace-write` sandbox. Other permissions ignore it. */
  workspaceWrite?: CodexWorkspaceWriteAccess
}
export interface ClaudeCodeDriverOptions<TOutput = unknown> extends Omit<AgentProviderDriverOptions<AgentRuntimeConfig, TOutput>, "gateway"> {
  /** A gateway with a `claude-code` URL, such as `cliproxy()` or `anthropic()`. */
  gateway?: AiGateway<{ routes: "claude-code" }>
}

/** Options of a Driver whose harness takes no gateway, because it signs in to its own service. */
export interface SignInAgentDriverOptions<TOutput = unknown> extends Omit<AgentProviderDriverOptions<AgentRuntimeConfig, TOutput>, "gateway"> {
  gateway?: never
}

export interface GeminiDriverOptions<TOutput = unknown> extends Omit<AgentProviderDriverOptions<AgentRuntimeConfig, TOutput>, "gateway"> {
  /** A gateway with a `gemini` URL, such as `cliproxy()` or `google()`. Gemini CLI then runs in a ViteHub Home and never reads its own sign-in. */
  gateway?: AiGateway<{ routes: "gemini" }>
}

/** Options of a Driver whose harness reaches a gateway through its `openai-compatible` URL. `model` is required with a gateway. */
export interface OpenAICompatibleAgentDriverOptions<TOutput = unknown> extends Omit<AgentProviderDriverOptions<AgentRuntimeConfig, TOutput>, "gateway"> {
  /** A gateway with an `openai-compatible` URL, such as `cliproxy()` or `openrouter()`. */
  gateway?: AiGateway<{ routes: "openai-compatible" }>
}

export type OpenCodeDriverOptions<TOutput = unknown> = OpenAICompatibleAgentDriverOptions<TOutput>
export type PiDriverOptions<TOutput = unknown> = OpenAICompatibleAgentDriverOptions<TOutput>
export type KimiDriverOptions<TOutput = unknown> = OpenAICompatibleAgentDriverOptions<TOutput>
export type AntigravityDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>
export type CursorDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>
export type GrokDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>
export type KiroDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>
export type FxDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>
export type MuseDriverOptions<TOutput = unknown> = SignInAgentDriverOptions<TOutput>

export interface AcpDriverOptions<TOutput = unknown> extends SignInAgentDriverOptions<TOutput> {
  /** The agent's id in the ACP registry, such as `"cline"`. ViteHub installs it unless `providerSettings.binaryPath` names an installed copy. */
  agentId: string
}

export type BuiltInAgentDriverName = ProviderHarness

declare const agentDriverCallOptions: unique symbol

type AgentDriverCallOptions<CALL_OPTIONS> = {
  readonly [agentDriverCallOptions]?: (options: CALL_OPTIONS) => CALL_OPTIONS
}

/** The provider runtime loader that only `codexDriver()` and `claudeCodeDriver()` attach. */
type ProviderAgentRuntimeCarrier = {
  readonly [providerAgentRuntime]: ProviderAgentRuntimeLoader
}

/** A Codex Driver. Create it with `codexDriver()`. */
export type CodexDriver<CALL_OPTIONS = unknown, TOutput = unknown> =
  AgentDriverCallOptions<CALL_OPTIONS> & ProviderAgentRuntimeCarrier & { kind: "codex" } & CodexDriverOptions<TOutput>

/** A Claude Code Driver. Create it with `claudeCodeDriver()`. */
export type ClaudeCodeDriver<CALL_OPTIONS = unknown, TOutput = unknown> =
  AgentDriverCallOptions<CALL_OPTIONS> & ProviderAgentRuntimeCarrier & { kind: "claude-code" } & ClaudeCodeDriverOptions<TOutput>

type HarnessDriver<KIND extends ProviderHarness, OPTIONS, CALL_OPTIONS> =
  AgentDriverCallOptions<CALL_OPTIONS> & ProviderAgentRuntimeCarrier & { kind: KIND } & OPTIONS

/** A Gemini CLI Driver over ACP. Create it with `geminiDriver()`. */
export type GeminiDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"gemini", GeminiDriverOptions<TOutput>, CALL_OPTIONS>
/** An Antigravity Driver. Create it with `antigravityDriver()`. */
export type AntigravityDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"antigravity", AntigravityDriverOptions<TOutput>, CALL_OPTIONS>
/** An OpenCode Driver. Create it with `opencodeDriver()`. */
export type OpenCodeDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"opencode", OpenCodeDriverOptions<TOutput>, CALL_OPTIONS>
/** A Cursor Driver. Create it with `cursorDriver()`. */
export type CursorDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"cursor", CursorDriverOptions<TOutput>, CALL_OPTIONS>
/** A Grok Driver. Create it with `grokDriver()`. */
export type GrokDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"grok", GrokDriverOptions<TOutput>, CALL_OPTIONS>
/** A Pi Driver. Create it with `piDriver()`. */
export type PiDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"pi", PiDriverOptions<TOutput>, CALL_OPTIONS>
/** A Kimi Code Driver over ACP. Create it with `kimiDriver()`. */
export type KimiDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"kimi", KimiDriverOptions<TOutput>, CALL_OPTIONS>
/** A Kiro Driver. Create it with `kiroDriver()`. */
export type KiroDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"kiro", KiroDriverOptions<TOutput>, CALL_OPTIONS>
/** An FX Driver. Create it with `fxDriver()`. */
export type FxDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"fx", FxDriverOptions<TOutput>, CALL_OPTIONS>
/** A Muse Driver. Create it with `museDriver()`. */
export type MuseDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"muse", MuseDriverOptions<TOutput>, CALL_OPTIONS>
/** A Driver for any agent in the ACP registry. Create it with `acpDriver({ agentId })`. */
export type AcpDriver<CALL_OPTIONS = unknown, TOutput = unknown> = HarnessDriver<"acp", AcpDriverOptions<TOutput>, CALL_OPTIONS>

/** A provider Driver from `codexDriver()`, `claudeCodeDriver()`, or another harness factory. The factory carries the provider runtime. */
export type BuiltInAgentDriver<CALL_OPTIONS = unknown, TOutput = unknown> =
  | CodexDriver<CALL_OPTIONS, TOutput>
  | ClaudeCodeDriver<CALL_OPTIONS, TOutput>
  | GeminiDriver<CALL_OPTIONS, TOutput>
  | AntigravityDriver<CALL_OPTIONS, TOutput>
  | OpenCodeDriver<CALL_OPTIONS, TOutput>
  | CursorDriver<CALL_OPTIONS, TOutput>
  | GrokDriver<CALL_OPTIONS, TOutput>
  | PiDriver<CALL_OPTIONS, TOutput>
  | KimiDriver<CALL_OPTIONS, TOutput>
  | KiroDriver<CALL_OPTIONS, TOutput>
  | FxDriver<CALL_OPTIONS, TOutput>
  | MuseDriver<CALL_OPTIONS, TOutput>
  | AcpDriver<CALL_OPTIONS, TOutput>

export interface AgentModelDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TOutput = unknown,
> {
  ask?: never
  capacity?: AgentDriverCapacityOptions
  credentials?: never
  cwd?: never
  execution?: AgentModelExecutionOptions<TRuntimeConfig, CALL_OPTIONS>
  instructions?: AgentAdapterInstructions<TRuntimeConfig>
  kind?: never
  /**
   * Run the model on the ChatGPT plan of a Connection: `gateway: chatgpt()` from `vite-hub/gateways`. `model` is then
   * a model ID from `vitehub connections models chatgpt`. It calls the Responses API over HTTP, so it runs on every
   * host, including Cloudflare Workers. For another gateway, set `model: languageModel(gateway, id)`.
   */
  gateway?: ChatGPTGateway
  launch?: never
  maxRetries?: number
  model: AgentModelResolver<TRuntimeConfig>
  output?: AgentOutputDefinition<TOutput>
  permissionMode?: never
  permissions?: never
  providerSettings?: never
  reasoningEffort?: never
  reasoningSummary?: never
  sessionLog?: never
  sessionStorePath?: never
  toolchain?: never
  workspaceWrite?: never
  run?: never
  sandbox?: never
  sessionKey?: never
  workDir?: never
}

export interface AgentRunDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
> {
  ask?: never
  capacity?: AgentDriverCapacityOptions
  credentials?: never
  cwd?: never
  execution?: never
  instructions?: never
  kind?: never
  gateway?: never
  launch?: never
  model?: never
  output?: SingleAttemptAgentOutputDefinition<TOutput>
  permissionMode?: never
  permissions?: never
  providerSettings?: never
  reasoningEffort?: never
  reasoningSummary?: never
  sessionLog?: never
  sessionStorePath?: never
  toolchain?: never
  workspaceWrite?: never
  run: AgentRunHandler<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  sandbox?: never
  sessionKey?: never
  workDir?: never
}

/** Jev questions whose answers form `TOutput`. Build each question with `ask.choice()`, `ask.score()`, and the other `ask` builders. */
export type AgentAskQuestions<TOutput = Record<string, unknown>> = {
  readonly [K in keyof TOutput]: AskQuestion & AskAnswerType<TOutput[K]>
}

export type AgentAskQuestionsResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = Record<string, unknown>,
> =
  | AgentAskQuestions<TOutput>
  | ((context: AgentRunContext<TRuntimeConfig, CALL_OPTIONS, WorkspaceName, TContextValues>) => MaybePromise<AgentAskQuestions<TOutput>>)

/**
 * Answers typed questions with TypeSafe Jev in bounded requests. The answers are the Invocation output.
 * Jev reads Invocation `data` when present, else the prompt, else the latest user message.
 * Questions go through `driver.gateway`, an AI gateway from `vite-hub/gateways`. Default: `typesafe()`.
 *
 * Each question is recorded in the Invocation's trace as `agent.tool.start` (`tool.input`: the question sent), then
 * `agent.tool.finish` (`tool.output`: the answer; `ask.answer`: the choice, score, chance or boolean;
 * `ask.probabilities`, `ask.confidence`, `ask.model`, `tool.durationMs`) or `agent.tool.error` (`tool.error`,
 * `error.status`, `error.requestId`). All three carry `tool.id` `ask:<key>`, `ask.key`, `ask.type`,
 * `ask.batch.index`, `ask.batch.count`, `ask.batch.size`, `gen_ai.operation.name: "ask"` and
 * `gen_ai.provider.name`. Each Jev request adds `agent.usage.recorded` with `usage.model`, `usage.inputTokens`,
 * `usage.outputTokens`, `usage.totalTokens` and `ask.durationMs`, and adds one call (`model`, `provider`, `usage`) to the
 * Invocation usage record. `usage.record` on `agent.invocation.finish` and `event.invocation.usage` sum these calls, so
 * usage summaries count ask runs, and `usage({ pricing })` prices them. The shared state is `input.data` (or the prompt) on
 * `agent.invocation.start`, and the answers are `result.output` on `agent.invocation.finish`.
 * No credentials or request headers are recorded.
 */
export interface AgentAskDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
> {
  ask: AgentAskQuestionsResolver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>
  capacity?: AgentDriverCapacityOptions
  credentials?: never
  execution?: never
  /**
   * Where the questions go: `typesafe()`, `vercel()`, or `cloudflare()` from `vite-hub/gateways`.
   * Default: `typesafe()`, which reads `TYPESAFE_API_KEY` from Server Env.
   */
  gateway?: AiGateway<{ ask: true }>
  instructions?: never
  kind?: never
  launch?: never
  model?: never
  permissionMode?: never
  permissions?: never
  providerSettings?: never
  reasoningEffort?: never
  reasoningSummary?: never
  sessionLog?: never
  sessionStorePath?: never
  toolchain?: never
  workspaceWrite?: never
  run?: never
  sandbox?: never
  sessionKey?: never
  workDir?: never
}

/**
 * The options of an Agent that a process outside the app runs, such as Codex or Claude Code on a laptop or a CI runner:
 * `defineAgent({ driver: "external" })`. The Agent has a description, a Workspace, and a journal for the sessions that
 * you import with `importAgentSession()`, but ViteHub never runs it: `runAgent()`, `streamAgent()`, and
 * `startAgentInvocation()` fail with `AGENT_EXTERNAL_DRIVER_RUN`.
 */
export interface ExternalAgentOptions {
  description?: string
  driver: "external"
  invocations?: AgentInvocationsSetting
  name?: string
  /** An external Agent has no runtime. */
  runtime?: false
  version?: string
  workspace?: WorkspaceAgentWorkspaceConfig
}

export type AgentDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
> =
  | AgentModelDriver<TRuntimeConfig, CALL_OPTIONS, TOutput>
  | AgentRunDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>
  | AgentAskDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>
  | BuiltInAgentDriver<CALL_OPTIONS, TOutput>

export type CustomAgentDriver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
> =
  | AgentModelDriver<TRuntimeConfig, CALL_OPTIONS, TOutput>
  | AgentRunDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>
  | AgentAskDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>

export interface AgentDefinitionCliOptions {
  capabilities?: boolean
}

export interface AgentOutputDefinition<TOutput = unknown> {
  maxAttempts?: number
  schema: StandardSchemaV1<unknown, TOutput>
}

export interface AgentUIMessageStreamProjection {
  commentary?: "hidden" | "visible"
  reasoning?: "hidden" | "visible"
  tools?: "hidden" | "full"
}

export type AgentUIMessageStreamProjectionResolver<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
> =
  | AgentUIMessageStreamProjection
  | ((context: AgentRunCallbackContext<TRuntimeConfig, CALL_OPTIONS, TContextValues>) => MaybePromise<AgentUIMessageStreamProjection>)

/** Hooks accepted by an Agent Definition. `TMessage` types `event.message` in outcome hooks. */
export type AgentDefinitionHooks<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
  TMessage = AgentChannelMessage | undefined,
  TData = unknown,
> = AgentCapabilityHooks<TRuntimeConfig> & AgentHookObserverHooks & AgentInvocationHooks<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput, TMessage, TData>

type AgentSharedSettings<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
  TCapabilities extends AgentCapabilitiesInput<TRuntimeConfig, WorkspaceName, CALL_OPTIONS> | undefined = AgentCapabilitiesInput<TRuntimeConfig, WorkspaceName, CALL_OPTIONS> | undefined,
  TOutput = unknown,
  TData = unknown,
  TIntercept = never,
  TDataInput = TData,
> = {
  /** Run the built-in provider Driver inside this Sandbox. Each invocation opens a new Sandbox session. */
  sandbox?: AgentSandboxDefinition<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  /** Per-invocation token and cost limits. */
  budget?: AgentBudgetOptions
  health?: AgentHealthDescriptor
  capabilities?: TCapabilities
  /**
   * The Channels whose messages this Agent answers: names of Channels in `server/channels`, such as `['slack']`, or
   * Channels defined inline by name, such as `{ slack: defineChannel({ adapter: slack() }) }`.
   */
  channels?: AgentChannelInputs<TRuntimeConfig> | readonly string[]
  cli?: AgentDefinitionCliOptions
  /** Standard Schema for Invocation `data`. ViteHub validates `data` before Capabilities, hooks, and the Driver run. */
  data?: StandardSchemaV1<TDataInput, TData>
  description?: string
  hooks?: AgentCapabilityHooks<TRuntimeConfig> & AgentHookObserverHooks & AgentInvocationHooks<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput | TIntercept, AgentChannelMessage | undefined, TData>
  /** Finishes the Invocation before the Driver runs when it returns a value other than `undefined`. */
  intercept?: AgentInterceptHandler<TRuntimeConfig, CALL_OPTIONS, TContextValues, TData, TIntercept>
  invoker?: AgentInvokerOptions<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues>
  invocations?: AgentInvocationsSetting
  messages?: AgentMessageChannelSettings<TRuntimeConfig>
  name?: string
  runtime?: AgentRuntimeBinding
  runEvents?: AgentRunEvents
  uiMessageStream?: AgentUIMessageStreamProjectionResolver<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  version?: string
  workspace?: WorkspaceAgentWorkspaceConfig
}

export type AgentSettings<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
  TCapabilities extends AgentCapabilitiesInput<TRuntimeConfig, WorkspaceName, CALL_OPTIONS> | undefined = AgentCapabilitiesInput<TRuntimeConfig, WorkspaceName, CALL_OPTIONS> | undefined,
  TOutput = unknown,
  TDriver extends AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput> = AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>,
  TData = unknown,
  TIntercept = never,
  TDataInput = TData,
> = AgentSharedSettings<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues, TCapabilities, TOutput, TData, TIntercept, TDataInput> & {
  driver: TDriver
}

declare const agentOutputType: unique symbol
declare const agentDataType: unique symbol
declare const agentDriverOutputType: unique symbol
declare const agentInterceptOutputType: unique symbol

/** Carries the Invocation `data` type that `runAgent()` and related calls accept. This is the `data` schema input type. */
export interface AgentDataCarrier<TDataInput = unknown> {
  [agentDataType]?: TDataInput
}

declare const agentDataOutputType: unique symbol

export interface AgentDataOutputCarrier<TData = unknown> {
  [agentDataOutputType]?: TData
}

export interface AgentDriverOutputCarrier<TOutput = unknown> {
  [agentDriverOutputType]?: [TOutput]
}

export interface AgentInterceptOutputCarrier<TOutput = unknown> {
  [agentInterceptOutputType]?: [TOutput]
}

export interface AgentDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
  TOutput = unknown,
  TDataInput = unknown,
  TDriverOutput = TOutput,
  TData = unknown,
  TInterceptOutput = TOutput,
> extends AgentDataCarrier<TDataInput>, AgentDataOutputCarrier<TData>, AgentDriverOutputCarrier<TDriverOutput>, AgentInterceptOutputCarrier<TInterceptOutput> {
  [agentOutputType]?: TOutput
  sandbox?: AgentSandboxDefinition<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  /** Per-invocation token and cost limits. */
  budget?: AgentBudgetOptions
  health?: AgentHealthDescriptor
  capabilities?: AgentCapabilityDefinition<TRuntimeConfig>[]
  channels?: AgentChannels<TRuntimeConfig>
  chat?: AgentChatOptions<TRuntimeConfig>
  cli?: AgentDefinitionCliOptions
  description?: string
  hooks?: AgentCapabilityHooks<TRuntimeConfig, WorkspaceName> & AgentHookObserverHooks & AgentInvocationHooks<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput, AgentChannelMessage | undefined, TData>
  invoker?: AgentInvokerOptions<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues>
  invocations?: AgentInvocations
  messages?: AgentMessageChannelSettings<TRuntimeConfig>
  name?: string
  runtime?: AgentRuntimeBinding
  runEvents?: AgentRunEvents
  /** Inspect provider credentials and quota without creating an invocation or sending a prompt. */
  status?(context: AgentRuntimeContext<TRuntimeConfig>, options?: {
    abortSignal?: AbortSignal
    /** Defaults to true. Invocation preflight sets false to avoid repeating command checks. */
    checkRequirements?: boolean
  }): Promise<AgentProviderStatus>
  resolve(context: AgentRuntimeContext<TRuntimeConfig>): Promise<AgentAdapter<CALL_OPTIONS>>
  run?(context: AgentRunContext<TRuntimeConfig, CALL_OPTIONS, WorkspaceName, TContextValues>): MaybePromise<Response | AgentRunResult | AsyncIterable<StreamEvent> | unknown>
  uiMessageStream?: AgentUIMessageStreamProjectionResolver<TRuntimeConfig, CALL_OPTIONS, TContextValues>
  version?: string
  workspace?: WorkspaceAgentWorkspaceConfig
}

export type AgentInput<
  TContext extends AgentRuntimeContext<any> = AgentRuntimeContext,
  TOutput = unknown,
  CALL_OPTIONS = any,
  TInvokerProfile extends AgentInvoker = any,
> = AgentDefinition<TContext extends AgentRuntimeContext<infer TRuntimeConfig> ? TRuntimeConfig : AgentRuntimeConfig, CALL_OPTIONS, TInvokerProfile, any, TOutput, unknown, TOutput, unknown, unknown>

export type AgentRegistryModule<TContext extends AgentRuntimeContext<any> = AgentRuntimeContext> =
  | { default?: AgentInput<TContext> }
  | AgentInput<TContext>

export type AgentRegistry<TContext extends AgentRuntimeContext<any> = AgentRuntimeContext> =
  Record<string, () => MaybePromise<AgentRegistryModule<TContext>>>

/** Agent State in libSQL. `auto` also selects Cloudflare state on Cloudflare when no `url` is set. */
export interface AgentSqlStateProviderOptions {
  /**
   * The libSQL auth token. Declare where it comes from, so the token stays out of the server bundle:
   * `env({ secret: true, source: env.source("TURSO_AUTH_TOKEN") })`. `VITEHUB_AGENT_STATE_AUTH_TOKEN` wins when it is set.
   */
  authToken?: EnvVariableDeclaration
  driver?: "auto" | "libsql" | "sqlite"
  /** Persistent file databases default to WAL. Select delete for network-backed volumes. */
  journalMode?: "wal" | "delete"
  tablePrefix?: string
  url?: string
}

/** Agent State in a Cloudflare Durable Object. */
export interface AgentCloudflareStateProviderOptions {
  driver: "cloudflare"
}

/** Agent State in process memory. It does not survive a restart. */
export interface AgentMemoryStateProviderOptions {
  driver: "memory"
}

export type AgentStateProviderOptions =
  | AgentSqlStateProviderOptions
  | AgentCloudflareStateProviderOptions
  | AgentMemoryStateProviderOptions

export type ResolvedAgentStateProviderOptions =
  | (Omit<AgentSqlStateProviderOptions, "driver"> & { driver: NonNullable<AgentSqlStateProviderOptions["driver"]> })
  | AgentCloudflareStateProviderOptions
  | AgentMemoryStateProviderOptions

export interface AgentProvidersOptions {
  state?: AgentStateProviderOptions
}

export interface AgentEvalOptions {
  cache?: boolean
  forceRerunTriggers?: string[]
  hideTable?: boolean
  maxConcurrency?: number
  scoreThreshold?: number
  server?: {
    port?: number
  }
  setupFiles?: string[]
  testTimeout?: number
  trialCount?: number
}

export type AgentCliOptions = Record<never, never>

export type AgentRouteOption = boolean | string

export interface AgentWebhookAlias {
  agent: string
  webhook: string
}

export interface AgentRoutesOptions {
  /** Additional public paths handled by an existing Agent webhook, without an HTTP proxy. */
  aliases?: Record<string, AgentWebhookAlias>
  discordGateway?: AgentRouteOption
  inspection?: AgentRouteOption
}

export interface ResolvedAgentRoutesOptions {
  aliases?: Record<string, AgentWebhookAlias>
  discordGateway: false | string
  inspection: false | string
  webhooks: string
}

export interface AgentPreparationOptions {
  workspace: string
  requireNonEmpty?: boolean
  retryDelayMs?: number
  /** Readiness probe path. Defaults to /_vitehub/ready. */
  route?: string
}

export interface AgentShutdownOptions {
  /**
   * Default for `VITEHUB_SHUTDOWN_DRAIN_MS`, the shared budget of every ViteHub shutdown drain,
   * such as inline Chat invocations and active webhook queue deliveries. The variable wins when
   * it is set. Defaults to 0, which interrupts the work at once.
   */
  drainMs?: number
}

export interface AgentChannelsOptions {
  /**
   * In `vite dev`, run the Slack, Discord, Teams, and Telegram Channels on a simulated chat with no provider
   * credentials. Each Channel's webhook route then accepts AI SDK chat requests and streams the reply.
   * The plugin sets `VITEHUB_CHANNELS=simulate` in `vite dev` only; the runtime ignores it when `NODE_ENV` is `production`.
   */
  simulate?: boolean
}

/**
 * The `ai` seed of the AI emulator. The emulator validates it when `vite dev` starts, and a seed that it rejects fails
 * with `AGENT_EMULATOR_RULES_INVALID`. This type does not import the optional `@emulators/ai` package, so the config
 * types work without it. `EmulatedModelSeed` from `@vite-hub/agent/test/emulate-models` is the full upstream type.
 */
export interface AgentModelsEmulateSeed {
  /** Scripted rules. Each rule needs an `id`, a `match`, and one of `reply`, `variants`, or `error`. */
  rules?: readonly object[]
  /** When `true`, a request that no rule matches fails with the missing rule. */
  strict?: boolean
  timing?: object
  random?: { seed?: number }
  models?: readonly string[]
}

export interface AgentModelsOptions {
  /**
   * In `vite dev`, start the AI emulator (`@emulators/ai`) on a free loopback port and run every model Driver Agent on
   * it with no AI key. `true` uses the default answers; a seed object sets the rules.
   * The plugin sets `VITEHUB_MODELS=emulate` and `VITEHUB_EMULATE_URL` in `vite dev` only. A build does not start the
   * emulator. It needs the optional packages `@emulators/core` and `@emulators/ai`.
   */
  emulate?: boolean | AgentModelsEmulateSeed
}

export interface AgentOptions {
  /** Prepare startup Workspace sources on a persistent Nitro host. */
  preparation?: AgentPreparationOptions
  channels?: AgentChannelsOptions
  models?: AgentModelsOptions
  cli?: false | AgentCliOptions
  execution?: AgentExecution
  eval?: AgentEvalOptions
  imports?: boolean
  providers?: AgentProvidersOptions
  routes?: AgentRoutesOptions
  runtime?: AgentRuntime
  /**
   * Drain inline Chat invocations when a persistent server stops. ViteHub shutdown runs the
   * drain on SIGTERM and SIGINT. Set `false` to interrupt them without a drain.
   */
  shutdown?: false | AgentShutdownOptions
}

export interface ResolvedAgentModuleOptions {
  preparation?: AgentPreparationOptions
  execution: AgentExecution
  shutdown: false | AgentShutdownOptions
  imports: boolean
  providers: {
    state: ResolvedAgentStateProviderOptions
  }
  routes: ResolvedAgentRoutesOptions
  runtime: AgentRuntime
}

export interface AgentRegistryHandlerOptions<TRuntimeContext extends AgentRuntimeContext = AgentRuntimeContext> {
  agentParam?: string
  lifecycleHooks?: AgentRuntimeHooks<TRuntimeContext>
}

export interface AgentRuntimeHooks<TContext extends AgentRuntimeContext<any> = AgentRuntimeContext> {
  error?: (error: unknown, context: TContext) => MaybePromise<void>
  request?: (context: TContext) => MaybePromise<void>
  resolved?: (context: TContext & { agent: AgentAdapter }) => MaybePromise<void>
}

export interface DiscoveredAgentDefinition {
  exportName?: string
  handler: string
  name: string
  source?: "server-agent" | "server-agent-workspace" | "server-agents" | "vite-suffix"
  /** Root for local Workspace Sources. Flat application files in `server/agents/` use the project root. */
  sourceRootDir?: string
  workspace?: string
}

export interface AgentToolStepItem {
  id?: string
  input?: unknown
  name?: string
  output?: unknown
  toolCallId?: string
  toolName?: string
}

export interface AgentToolStep {
  text?: string
  toolCalls?: AgentToolStepItem[]
  toolErrors?: AgentToolStepItem[]
  toolResults?: AgentToolStepItem[]
}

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

export type AgentToolPolicyDecision = "allow" | "deny" | "require-approval" | "retryable-failure"

export interface AgentToolPolicyContext {
  input?: unknown
  name: string
}

export type AgentToolStandardSchema<T = unknown> = StandardSchemaV1<unknown, T> & StandardJSONSchemaV1<unknown, T>
export type AgentToolSchema<T = unknown> = AgentToolStandardSchema<T> | StandardSchemaV1<unknown, T> | (JSONSchema7 & { "~standard"?: never })

export interface AgentToolExecutionContext {
  abortSignal?: AbortSignal
  toolCallId?: string
}

export interface AgentToolDefinition<TInput = unknown, TOutput = unknown> {
  activity?: AgentActivity
  description?: string
  execute?: (input: TInput, context?: AgentToolExecutionContext) => MaybePromise<TOutput>
  /** Iconify icon name for inspection interfaces, for example `i-lucide-database`. The Console includes the Lucide set. */
  icon?: string
  inputSchema?: AgentToolSchema<TInput>
  metadata?: Record<string, unknown>
  name: string
  outputSchema?: AgentToolSchema<TOutput>
  policy?: AgentToolPolicyDecision | ((context: AgentToolPolicyContext) => MaybePromise<AgentToolPolicyDecision>)
  /** Short past-tense label for each call in traces, for example `Searched meals`. */
  title?: string
}

export type AgentToolSet = Record<string, AgentToolDefinition>

export interface WorkspaceAgentWorkspaceOptions extends Omit<WorkspaceDefinitionInput, "name"> {
  commit?: boolean | string
  /**
   * Default `materialize` mode for every Source in `sources` that does not set its own, including
   * Sources inherited through `extends`. Sources that Capabilities contribute keep their own mode.
   */
  materialize?: WorkspaceMaterializeMode
  mode?: AgentCapabilityMode
  name?: never
}

export type WorkspaceAgentWorkspaceReference<Name extends WorkspaceName = WorkspaceName> = {
  mode?: AgentCapabilityMode
  name: Name
} & {
  [Key in keyof Omit<WorkspaceAgentWorkspaceOptions, "mode" | "name">]?: never
}

export type WorkspaceAgentWorkspaceConfig<Name extends WorkspaceName = WorkspaceName> =
  | Name
  | WorkspaceAgentWorkspaceReference<Name>
  | WorkspaceAgentWorkspaceOptions

export interface AgentInspectionFileTreeItem {
  children?: AgentInspectionFileTreeItem[]
  kind: "directory" | "file"
  label?: string
  materialize?: "build" | "startup" | "lazy"
  materialized?: boolean
  materializedAt?: string
  path: string
  source?: string
  status?: "lazy" | "updating" | "ready" | "error"
  updatedAt?: string
}

export interface AgentInspectionToolDefinition {
  category?: string
  commands?: string[]
  description?: string
  icon?: string
  name: string
  preset?: string
  status?: "available" | "disabled"
}

export type AgentInspectionConfigValue = boolean | null | number | string

export type AgentInspectionValue = boolean | null | number | string | AgentInspectionValue[] | {
  [key: string]: AgentInspectionValue
}

export interface AgentInspectionCapabilityMetadata {
  id: string
  metadata?: Record<string, AgentInspectionValue>
}

export interface AgentInspectionModelMetadata {
  dynamic?: boolean
  /** `emulate` when `VITEHUB_MODELS=emulate` sends the model requests to the AI emulator. */
  gateway?: string
  id?: string
  provider?: string
  transport?: string
}

export interface AgentInspectionModelExecutionMetadata {
  callSettings?: Record<string, AgentInspectionConfigValue>
  stepLimit?: number
  workspaceFallback?: {
    enabled?: boolean
    maxToolResults?: number
  }
}

export interface AgentInspectionProviderMetadata {
  credentialProfile?: string
  credentials?: true
  /** Present when driver.cwd runs the provider in an existing directory. The path is not exposed. */
  cwd?: "dynamic" | "static"
  environment?: "dynamic" | "static"
  /** Name of the gateway that receives model requests. */
  gateway?: string
  launch?: "dynamic" | "static"
  model?: string
  permissions: AgentProviderPermissions
  provider?: string
  providerSettings?: string[]
  requirements?: readonly string[]
  reasoningEffort?: CodexReasoningEffort
  reasoningSummary?: CodexReasoningSummary
  sessionStore?: "sqlite"
  toolchain?: SandboxToolchain
}

export interface AgentInspectionDriverMetadata {
  capacity?: Omit<AgentDriverCapacityOptions, "adaptive"> & {
    active: number
    effectiveConcurrency?: number
    lastSampleAt?: number
    pending: number
    reason?: string
  }
  readonly executionAuthority: ExecutionAuthority
  execution?: AgentInspectionModelExecutionMetadata
  kind: AgentDriverKind | "unknown"
  model?: AgentInspectionModelMetadata
  provider?: AgentInspectionProviderMetadata
}

export interface AgentInspectionConfigMetadata {
  /** The Drivers of the Channels that set their own, by Channel id. Their Invocations do not use `driver`. */
  channelDrivers?: Record<string, AgentInspectionDriverMetadata>
  driver: AgentInspectionDriverMetadata
  uiMessageStream?: AgentUIMessageStreamProjection
}

export interface AgentInspectionMetadata {
  capabilities?: AgentInspectionCapabilityMetadata[]
  config?: AgentInspectionConfigMetadata
  files?: AgentInspectionFileTreeItem[]
  instructions?: string[]
  invokerProfiles?: AgentInvoker[]
  name?: string
  tools?: AgentInspectionToolDefinition[]
  version?: string
  warnings?: AgentInspectionWarning[]
}

export interface AgentInspectionWarning {
  id: string
  kind: "instruction-coverage"
  message: string
  primitive: "capability" | "skill" | "source"
  severity: "warning"
}

export interface AgentAdapterResult {
  finishReason?: unknown
  raw?: unknown
  /** The provider runtime event log that `driver.sessionLog` named. */
  sessionLog?: string
  text?: string
  usage?: unknown
  usageRecord?: AgentUsageRecord
  warnings?: unknown
}

export interface AgentUsage {
  details?: Record<string, unknown>
  inputTokenDetails?: Record<string, number>
  inputTokens?: number
  outputTokenDetails?: Record<string, number>
  outputTokens?: number
  raw?: unknown
  totalTokens?: number
}

export interface AgentUsageCost {
  display: string
  estimated: boolean
  source: "custom" | "estimated" | "models.dev" | "provider" | (string & {})
  usd: string
}

export interface AgentUsageCredentialSource {
  label?: string
  source?: "ambient" | "explicit" | "none" | "unknown" | (string & {})
}

export interface AgentUsageRecord {
  calls?: AgentUsageRecord[]
  cost?: AgentUsageCost
  credentialSource?: AgentUsageCredentialSource
  latency?: {
    durationMs?: number
    timeToFirstTokenMs?: number
    tokensPerSecond?: number
  }
  model?: string
  provider?: string
  raw?: unknown
  response?: {
    finishReason?: unknown
    id?: string
    timestamp?: Date | string
  }
  run?: Partial<AgentRunMetadata>
  transport?: "gateway" | (string & {})
  usage?: AgentUsage
}

export interface AgentBudgetTokenLimits {
  input?: number
  output?: number
  total?: number
}

export interface AgentBudgetOptions {
  /** Token limits for one Agent Invocation. A number is a total-token limit. */
  tokens?: number | AgentBudgetTokenLimits
  /** Maximum estimated or provider-reported cost in US dollars. */
  usd?: number | string
  /** Driver admission for concurrent Invocations. This field applies to the top-level Agent option. */
  capacity?: AgentDriverCapacityOptions
  /** Report exceedance or reject the completed Invocation. */
  mode?: "observe" | "enforce"
  /** Optional pricing resolver used when the provider does not report a cost. */
  pricing?: false | ((context: {
    model?: AgentUsageRecord["model"]
    provider?: AgentUsageRecord["provider"]
    response?: AgentUsageRecord["response"]
    run?: Partial<AgentRunMetadata>
    transport?: AgentUsageRecord["transport"]
    usage: AgentUsage
  }) => MaybePromise<{ estimated: boolean, source: string, usd: string } | undefined>)
  id?: string
}

export interface AgentBudgetExceeded {
  actual: number | string
  limit: number | string
  metric: "inputTokens" | "outputTokens" | "totalTokens" | "usd"
}

export interface AgentBudgetSnapshot {
  exceeded: readonly AgentBudgetExceeded[]
  limits: AgentBudgetOptions
  usage?: AgentUsageRecord
}

/** Verified mounted Sources available to an invocation's instruction resolver. */
export interface AgentSourceProvenance {
  mount: string
  provider: "github"
  repository: string
  revision: { id: string, ref?: string }
  root: string
  source: string
}

export interface AgentAdapterMetadataContext<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> extends AgentCallbackContext<TRuntimeConfig>, AgentInvocationCallbackContextValues {
  /** Present after a provider Workspace is prepared; omitted during static inspection. */
  sourceProvenance?: readonly AgentSourceProvenance[]
  context: AgentInvocationContextStore
  driver?: {
    kind: AgentDriverKind
  }
  fs: ReadonlyWorkspaceFacade<Name>["fs"]
  invoker: AgentInvoker
  workspace: ReadonlyWorkspaceFacade<Name>
}

export interface AgentAdapterRunContext<
  TOptions = unknown,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  close?: () => Promise<void>
  context: AgentInvocationContextStore
  /** Shared limits owned by the enclosing Agent Invocation. */
  executionBudget?: ExecutionBudget
  /** Whether the enclosing Invocation requested execution-budget constraints. */
  executionBudgetActive?: boolean
  toolStepReporter?: AgentRuntimeContext<TRuntimeConfig>["toolStepReporter"]
  driverContributions?: AgentDriverContribution[]
  hasCapabilityCleanup?: boolean
  input: AgentRunInput<TOptions>
  instructions?: string
  invoker: AgentInvoker
  messages: Message[]
  modelExecutionInstrumentation?: AgentModelExecutionInstrumentation[]
  nativeStructuredOutput?: boolean
  output?: AgentOutputDefinition
  outputRenderers?: Array<(result: unknown) => MaybePromise<unknown>>
  prompt?: string
  providerTools?: AgentProviderToolContribution[]
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>
  tools?: AgentToolSet
  workspace?: ReadonlyWorkspaceFacade<Name>
  workspaceMaterializationSource?: ReadonlyWorkspaceFacade<Name>
  workspaceAutoCommit?: boolean | string
  workspaceDefinition?: WorkspaceDefinition
  workspaceInstructionBindings?: Record<string, unknown>
  workspaceMaterializationPaths?: readonly string[]
  workspaceMode?: AgentCapabilityMode
}

export interface AgentAdapter<
  TOptions = unknown,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  generate(context: AgentAdapterRunContext<TOptions, TRuntimeConfig, Name>): MaybePromise<AgentAdapterResult | Response | AsyncIterable<StreamEvent> | unknown>
  metadata?(context: AgentAdapterMetadataContext<TRuntimeConfig, Name>): MaybePromise<AgentInspectionMetadata | undefined>
  name: string
  stream?(context: AgentAdapterRunContext<TOptions, TRuntimeConfig, Name>): MaybePromise<Response | AsyncIterable<StreamEvent> | AgentAdapterResult | unknown>
}

export type AgentAdapterFactory<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  TOptions = unknown,
  Name extends WorkspaceName = WorkspaceName,
> = (context: ResolvedAgentRuntimeContext<TRuntimeConfig>) => MaybePromise<AgentAdapter<TOptions, TRuntimeConfig, Name>>

/**
 * Agent runtime names, host identity, runtime context, and the invoker and run input types.
 * The context values that an invocation carries.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { StreamEvent, Message } from "../messages.ts"
import type { AgentRunEventPublisher } from "../run-events.ts"
import type { ExecutionBudget, ExecutionBudgetOptions, MaybePromise, MaybeResolvable, Resolvable, RuntimeWaitUntil, RuntimeCapabilityHandle, RuntimeCapabilities, RuntimeHostContext } from "@vite-hub/runtime"
import type { SandboxDefinition } from "@vite-hub/sandbox"
import type { WorkspaceName, WorkspaceSourceInput, WorkspaceDefinition } from "@vite-hub/workspace"
import type { StateAdapter } from "chat"
import type { AgentChannelDelivery, AgentChannelDeliveryEffectIntent, AgentChannelDeliveryFinishEffect } from "./channel-delivery.ts"
import type { AgentChatFinishExtension } from "./chat.ts"
import type { AgentRunCallbackContext } from "./hooks.ts"
import type { AgentToolStep } from "./options.ts"
import type { AgentRunMetadata } from "./telemetry.ts"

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

export interface AgentInvocationCallbackContextValues extends Partial<Pick<ViteHubAgentInvocationContextValues, AgentInvocationCallbackContextKey>> {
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

/**
 * Adapter instructions, model resolution, model instrumentation, execution options, and provider driver option types.
 * Every type here is type-only. This module does not import `../types.ts`, and it adds no runtime code.
 */
import type { AiGateway, ChatGPTGateway } from "@vite-hub/gateways"
import type { MaybePromise, MaybeResolvable } from "@vite-hub/runtime"
import type { SandboxToolchain } from "@vite-hub/sandbox"
import type { WorkspaceName } from "@vite-hub/workspace"
import type { LanguageModel } from "ai"
import type { AgentAdapterMetadataContext } from "./adapter.ts"
import type { AgentOutputDefinition } from "./definition.ts"
import type { BuiltInAgentDriverName } from "./drivers.ts"
import type { AgentCallbackContext, AgentInvocationContextStore, AgentInvoker, AgentRunInput, AgentRuntimeConfig } from "./runtime.ts"
import type { AgentRunMetadata } from "./telemetry.ts"
import type { AgentToolSet } from "./tools.ts"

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

export type SingleAttemptAgentOutputDefinition<TOutput> = Omit<AgentOutputDefinition<TOutput>, "maxAttempts"> & {
  maxAttempts?: never
}

export interface AgentProviderUsageLimits {
  checkedAt: string
  windows: readonly {
    id: string
    kind: "session" | "weekly" | "monthly" | "other"
    label: string
    usedPercent: number
    /** Set when the window counts only one model, as a lowercase name such as `sonnet`. Account-wide windows have none. */
    model?: string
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

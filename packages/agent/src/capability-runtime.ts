import { isRecord } from "@vite-hub/internal/object"
import { copyAgentInvocationCallerAbortSignal } from "./internal/invocation-input.ts"
import { supportsSkillPersistence } from "./internal/skill-persistence.ts"
import { markCapabilityInspection } from "./internal/capability-inspection.ts"
import { agentDiagnostics } from "./agent-diagnostics.ts"
import { agentStreamErrorSymbol } from "./agent-output.ts"
import { hostObservability, isHostObservabilityCapability } from "./internal/observability-host.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { isSourceSkillsOf } from "./internal/source-skills.ts"
import { ViteHubError } from "@vite-hub/runtime"
import { resolveRuntimeValue } from "@vite-hub/runtime/internal/context"
import type { StandardSchemaV1 } from "@standard-schema/spec"

import { applyWorkspaceAccessWrapper, attachWorkspaceOverride, grantWorkspaceAccessScope, hasTrustedWorkspaceSourceResolutionDefinition, isTrustedSourceFreeInspection, trustedWorkspaceAccessScope } from "./access-runtime.ts"
import {
  assertCapabilityCliContribution,
  createCapabilityCliTool,
} from "./capability-cli.ts"
import { createMessage, memoizeMessageAttachmentData } from "./messages.ts"
import { agentInvocationCallbackContextValues, agentInvocationSourceContext, createAgentInvocationContextStore } from "./invocation-context.ts"
import {
  createFallbackAgentInvoker,
  ensureAgentInvokerContext,
  resolveInputAgentInvoker,
} from "./invoker.ts"
import { runObservedAgentHook } from "./hooks.ts"
import { nextWithAbort } from "./internal/abortable-stream.ts"
import { materializeAgentModel } from "./internal/agent-model.ts"
import { AgentCapabilityScope } from "./internal/capability-scope.ts"
import { agentInvocationTraceIdContextKey } from "./trace.ts"
import { setAgentCapabilityInspection } from "./internal/agent-telemetry.ts"
import { inspectMcpToolProvenance } from "./tool-inspection.ts"
import { copyToolMetadataWithOverrides, copyToolWithOverrides } from "./tool-runtime.ts"
import type {
  AgentCapabilitiesInput,
  AgentCapabilitiesResolverContext,
  AgentCallbackContext,
  AgentCapabilityCliContribution,
  AgentCapabilityContext,
  AgentCapabilityDefinition,
  AgentCapabilityWorkspaceContribution,
  AgentCapabilityTypeContract,
  AgentCapabilityHookName,
  AgentCapabilityHooks,
  AgentCapabilityInputContext,
  AgentCapabilityMode,
  AgentCapabilityRuntimeContext,
  AgentChannelDeliveryEffectIntent,
  AgentChannelDeliveryFinishEffect,
  AgentDriverContribution,
  AgentDriverContributionKind,
  AgentDriverKind,
  ExecutionBudget,
  AgentFinishEvent,
  AgentFinishExtensionProvider,
  AgentHookObserverHooks,
  AgentFinishExtensions,
  AgentFinishExtensionValues,
  AgentInvocationExtensions,
  AgentOutputExtensions,
  AgentOutputExtensionProvider,
  AgentInvocationContextStore,
  AgentInvoker,
  AgentModelExecutionInstrumentation,
  AgentModelResolver,
  AgentOutputRenderer,
  AgentProviderToolContribution,
  AgentRunInput,
  AgentRuntimeConfig,
  AgentStaticCapabilitiesList,
  AgentToolInspection,
  AgentToolSet,
  AgentToolTransform,
  MaybePromise,
  ResolvedAgentTriggerDefinition,
  ResolvedAgentRuntimeContext,
} from "./types.ts"
import type { Message } from "./messages.ts"
import type { ReadonlyWorkspaceFacade, WorkspaceDefinition, WorkspaceName, WorkspaceSelectedScope, WorkspaceSource, WorkspaceSourceInput } from "@vite-hub/workspace"

type ResolvedAgentOutputRenderer = ((result: unknown, extensions?: AgentOutputExtensions) => MaybePromise<unknown>) & {
  order?: "last"
  providerCount: number
}
export const workspacePersistencePathsSymbol: unique symbol = Symbol("vitehub.agent.workspacePersistencePaths")
/** Paths previously owned by a capability that should be retired during persistence migration. */
export const workspaceRetirementPathsSymbol: unique symbol = Symbol("vitehub.agent.workspaceRetirementPaths")
export const workspaceMaterializationPathsSymbol: unique symbol = Symbol("vitehub.agent.workspaceMaterializationPaths")
export const capabilityInvocationStartSymbol: unique symbol = Symbol("vitehub.agent.capabilityInvocationStart")
const trustedGitHubPullRequestWorkspaceCapabilities = new WeakSet<object>()
export function trustGitHubPullRequestWorkspaceCapability<T extends object>(capability: T): T {
  trustedGitHubPullRequestWorkspaceCapabilities.add(capability)
  return capability
}
export const capabilityFinishDeliveryEffectSymbol: unique symbol = Symbol.for("vitehub.agent.capabilityFinishDeliveryEffect")
export const capabilityFinishDeliveryReminderSymbol: unique symbol = Symbol.for("vitehub.agent.capabilityFinishDeliveryReminder")
export interface AgentFinishDeliveryReminder {
  capabilityId: string
  tool: string
  /** Claims the next reminder turn, or returns `undefined` when delivery needs none. */
  next: (context: AgentInvocationContextStore) => { instruction: string, turn: number, turns: number } | undefined
}
export const eagerFinishExtensionSymbol: unique symbol = Symbol("vitehub.agent.eagerFinishExtension")
type InternalAgentCapabilityDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> = AgentCapabilityDefinition<TRuntimeConfig, Name> & {
  [capabilityInvocationStartSymbol]?: (context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) => MaybePromise<void>
  [capabilityFinishDeliveryEffectSymbol]?: AgentChannelDeliveryFinishEffect
  [capabilityFinishDeliveryReminderSymbol]?: AgentFinishDeliveryReminder
  [eagerFinishExtensionSymbol]?: boolean
  [workspaceMaterializationPathsSymbol]?: readonly string[]
  [workspacePersistencePathsSymbol]?: readonly string[]
  [workspaceRetirementPathsSymbol]?: readonly string[]
}
type ExactOptions<TInput, TShape> = TInput & Record<Exclude<keyof TInput, keyof TShape>, never>
type AgentCapabilityDefinitionInput<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TTypeContract extends AgentCapabilityTypeContract = AgentCapabilityTypeContract,
> = AgentCapabilityDefinition<TRuntimeConfig, Name, TTypeContract>
// Only portable validators own a handler input type. Raw JSON Schema needs an explicit handler type.
type ToolSchemaOutput<TSchema> = TSchema extends StandardSchemaV1<unknown, infer TOutput> ? TOutput : never
type SchemaOwnedTools<TSchemas extends Record<string, unknown>> = {
  [Key in keyof TSchemas]: unknown extends TSchemas[Key] ? unknown : {
    inputSchema?: TSchemas[Key]
    execute?: [ToolSchemaOutput<TSchemas[Key]>] extends [never]
      ? unknown
      : (input: ToolSchemaOutput<TSchemas[Key]>, ...context: never[]) => unknown
  }
}
type CheckedResolvedTools<TTools> = TTools extends object ? {
  [Key in keyof TTools]: TTools[Key] extends { inputSchema: infer TSchema }
    ? SchemaOwnedTools<{ tool: TSchema }>["tool"]
    : unknown
} : TTools
type CheckedCapabilityTools<TCapability, TRuntimeConfig extends AgentRuntimeConfig, Name extends WorkspaceName> = TCapability extends { tools: (...args: never[]) => infer TTools }
  ? { tools: (context: AgentCapabilityContext<TRuntimeConfig, Name>) => MaybePromise<CheckedResolvedTools<Awaited<TTools>>> }
  : TCapability extends { tools: infer TTools } ? { tools: CheckedResolvedTools<TTools> } : unknown

// SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
const defaultCapabilityRuntimePhases = ["configure", "prepare", "bind", "input", "resolve", "output"] as const
export const channelDeliveryEffectsContextKey = "channel.delivery.effects"
export const channelDeliveryFinishEffectsContextKey = "channel.delivery.finishEffects"
type AgentCapabilityRuntimePhase = typeof defaultCapabilityRuntimePhases[number]

export interface ResolvedAgentFinishExtensionProvider {
  eager?: boolean
  id: string
  resolve: AgentFinishExtensionProvider
}

export interface ResolvedAgentOutputExtensionProvider {
  id: string
  resolve: AgentOutputExtensionProvider
}

export interface AgentCapabilityRegistries {
  deliveryEffectIntents: AgentChannelDeliveryEffectIntent[]
  finishDeliveryEffectProviders: AgentChannelDeliveryFinishEffect[]
  finishDeliveryReminderProviders: AgentFinishDeliveryReminder[]
  finishExtensionProviders: ResolvedAgentFinishExtensionProvider[]
  finalOutputRenderers: ResolvedAgentOutputRenderer[]
  modelExecutionInstrumentation: AgentModelExecutionInstrumentation[]
  outputExtensionProviders: ResolvedAgentOutputExtensionProvider[]
  outputRenderers: ResolvedAgentOutputRenderer[]
  providerTools: AgentProviderToolContribution[]
  stateRequirements: Array<{ name: string, optional?: boolean }>
  telemetry: Array<{ capabilityId: string, registration: NonNullable<AgentCapabilityDefinition["telemetry"]> }>
  telemetryMetadata: Array<{ capabilityId: string, metadata: Record<string, unknown> }>
  triggers: ResolvedAgentTriggerDefinition[]
  workspaceContributions: Array<{ capabilityId: string, rules: string[], sources: string[] }>
}

export interface AgentCapabilityOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  capabilities?: AgentCapabilityDefinition<TRuntimeConfig, Name>[]
  hooks?: AgentCapabilityHooks<TRuntimeConfig, Name> & AgentHookObserverHooks
}

export interface AgentCapabilityInvocationOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
> {
  executionBudget?: ExecutionBudget
  context?: AgentInvocationContextStore
  driverKind?: AgentDriverKind
  driver?: unknown
  /** The Driver of the Agent Definition when a Channel Driver runs the Invocation. */
  definitionDriver?: unknown
  definitionModel?: AgentModelResolver<TRuntimeConfig, Name>
  deferPreparation?: boolean
  invocationKind?: "run" | "stream"
  invoker?: AgentInvoker
  model?: AgentModelResolver<TRuntimeConfig, Name>
  phases?: readonly AgentCapabilityRuntimePhase[]
  resolveCapabilityCli?: boolean
  resolveTools?: boolean
  trackInputData?: boolean
  workspaceDefinition?: WorkspaceDefinition
}

export interface ResolvedAgentCapabilities {
  close: () => Promise<void>
  driverContributions: AgentDriverContribution[]
  hasCloseCallbacks: boolean
  input: AgentRunInput
  inputDataChanged: () => boolean
  messages: Message[]
  setInputDataBaseline: (input: AgentRunInput) => void
  prepare?: (input: AgentRunInput) => Promise<ResolvedAgentCapabilities>
  response?: Response
  registries: AgentCapabilityRegistries
  start?: () => Promise<AgentChannelDeliveryEffectIntent[]>
  toolTransforms: AgentToolTransform[]
  tools?: AgentToolSet
  workspaceMaterializationPaths: readonly string[]
  workspace?: ReadonlyWorkspaceFacade
  workspaceDefinition?: WorkspaceDefinition
}

function assertCapabilityId(id: unknown): asserts id is string {
  if (typeof id !== "string" || !id.trim()) {
    throw agentDiagnostics.AGENT_C0003()
  }
  if (!/^[a-z][a-z0-9-_.]*$/i.test(id)) {
    throw agentDiagnostics.AGENT_C0004({ id })
  }
}

function assertTriggerName(name: unknown, capabilityId: string): asserts name is string {
  if (typeof name !== "string" || !name.trim()) {
    throw agentDiagnostics.AGENT_C0005({ capability: capabilityId })
  }
  if (!/^[a-z][a-z0-9-_]*$/i.test(name)) {
    throw agentDiagnostics.AGENT_C0006({ capability: capabilityId, name })
  }
}

// Fix runtime config first, then infer the complete Capability and each tool schema.
interface CapabilityDefiner<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
  TTypeContract extends AgentCapabilityTypeContract,
> {
  <const TCapability extends AgentCapabilityDefinition<TRuntimeConfig, Name, TTypeContract>, TSchemas extends Record<string, unknown> = Record<string, unknown>>(
    capability: ExactOptions<TCapability, AgentCapabilityDefinitionInput<TRuntimeConfig, Name, TTypeContract>> & { tools?: SchemaOwnedTools<TSchemas> },
  ): TCapability
  <const TCapability extends AgentCapabilityDefinition<TRuntimeConfig, Name, TTypeContract>>(
    capability: ExactOptions<TCapability, AgentCapabilityDefinitionInput<TRuntimeConfig, Name, TTypeContract>> & NoInfer<CheckedCapabilityTools<TCapability, TRuntimeConfig, Name>>,
  ): TCapability
}

export function defineCapability<
  const TCapability extends AgentCapabilityDefinition<TRuntimeConfig, Name, TTypeContract>,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TTypeContract extends AgentCapabilityTypeContract = AgentCapabilityTypeContract,
  TSchemas extends Record<string, unknown> = Record<string, unknown>,
>(
  capability: ExactOptions<TCapability, AgentCapabilityDefinitionInput<TRuntimeConfig, Name, TTypeContract>> & {
    tools?: SchemaOwnedTools<TSchemas>
  },
): TCapability
export function defineCapability<
  const TCapability extends AgentCapabilityDefinition<TRuntimeConfig, Name, TTypeContract>,
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TTypeContract extends AgentCapabilityTypeContract = AgentCapabilityTypeContract,
>(
  capability: ExactOptions<TCapability, AgentCapabilityDefinitionInput<TRuntimeConfig, Name, TTypeContract>> & NoInfer<CheckedCapabilityTools<TCapability, TRuntimeConfig, Name>>,
): TCapability
export function defineCapability<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The returned builder constrains the supplied Capability to this Workspace name.
  Name extends WorkspaceName = WorkspaceName,
  // doctor-disable-next-line typescript/evidence/no-caller-chosen-result-type -- The returned builder checks the supplied Capability against this type contract.
  TTypeContract extends AgentCapabilityTypeContract = AgentCapabilityTypeContract,
>(): CapabilityDefiner<TRuntimeConfig, Name, TTypeContract>
export function defineCapability<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  TTypeContract extends AgentCapabilityTypeContract = AgentCapabilityTypeContract,
  const TCapability extends AgentCapabilityDefinition<TRuntimeConfig, Name, TTypeContract> = AgentCapabilityDefinition<TRuntimeConfig, Name, TTypeContract>,
>(
  capability?: ExactOptions<TCapability, AgentCapabilityDefinitionInput<TRuntimeConfig, Name, TTypeContract>>,
): TCapability | CapabilityDefiner<TRuntimeConfig, Name, TTypeContract> {
  if (arguments.length === 0) return defineCapability
  if (!capability || typeof capability !== "object") {
    throw agentDiagnostics.AGENT_C0002()
  }
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  assertCapabilityId((capability as { id?: unknown }).id)
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  const cli = (capability as AgentCapabilityDefinition).cli
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  if (typeof cli !== "function") assertCapabilityCliContribution((capability as { id: string }).id, cli)
  return capability
}

export const baseAgentCapabilitiesResolver: unique symbol = Symbol.for("vitehub.baseAgentCapabilitiesResolver")

export function normalizeMode(value: unknown, label: string): AgentCapabilityMode {
  if (value === undefined) return "read"
  if (value === "read" || value === "write") return value
  throw agentDiagnostics.AGENT_C0007({ label })
}

export function normalizeCapabilities(
  capabilities: AgentStaticCapabilitiesList | undefined = [],
): AgentCapabilityDefinition[] {
  if (!Array.isArray(capabilities)) {
    throw agentDiagnostics.AGENT_C0008()
  }
  // Remove host-injected copies retained by definitions from an earlier host.
  const observability = hostObservability()?.capability
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  const explicit = capabilities.filter(capability => !isHostObservabilityCapability(capability as AgentCapabilityDefinition)).map(capability => defineCapability(capability as AgentCapabilityDefinition))
  const explicitById = new Map<string, AgentCapabilityDefinition>()
  for (const capability of explicit) {
    if (explicitById.has(capability.id)) {
      throw agentDiagnostics.AGENT_C0009({ id: capability.id })
    }
    if (observability && capability.id === observability.id) throw agentDiagnostics.AGENT_C0009({ id: capability.id })
    explicitById.set(capability.id, capability)
  }

  const normalized: AgentCapabilityDefinition[] = []
  const seen = new Set<string>()
  const add = (capability: AgentCapabilityDefinition) => {
    const resolved = defineCapability(capability)
    if (seen.has(resolved.id)) return
    seen.add(resolved.id)
    for (const nested of resolved.capabilities || []) {
      // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
      const normalizedNested = defineCapability(nested as AgentCapabilityDefinition)
      if (!explicitById.has(normalizedNested.id)) add(normalizedNested)
    }
    normalized.push(resolved)
  }

  for (const capability of explicit) add(capability)
  if (observability) {
    if (seen.has(observability.id)) throw agentDiagnostics.AGENT_C0009({ id: observability.id })
    add(observability)
  }
  return normalized
}

export async function resolveAgentCapabilityDefinitions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  CALL_OPTIONS = unknown,
>(
  capabilities: AgentCapabilitiesInput<TRuntimeConfig, Name, CALL_OPTIONS> | undefined,
  context: AgentCapabilitiesResolverContext<TRuntimeConfig, CALL_OPTIONS>,
): Promise<AgentCapabilityDefinition<TRuntimeConfig, Name>[]> {
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  const resolved = normalizeCapabilities(
    typeof capabilities === "function" ? await capabilities(context) : capabilities,
  ) as AgentCapabilityDefinition<TRuntimeConfig, Name>[]

  if (typeof capabilities !== "function") return resolved

  assertInvocationCapabilities(resolved)
  return resolved
}

/** Capabilities that join one Invocation cannot add definition-time behavior. */
export function assertInvocationCapabilities(capabilities: readonly AgentCapabilityDefinition[]): void {
  for (const capability of capabilities) {
    const accessMetadata = capability.id === "access"
      // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
      ? capability.metadata as { chat?: unknown } | undefined
      : undefined
    const unsupported = [
      capability.triggers ? "triggers" : undefined,
      capability.workspaceSources ? "workspaceSources" : undefined,
      accessMetadata?.chat === true ? "chat access" : undefined,
    ].filter((value): value is string => Boolean(value))
    if (unsupported.length) {
      throw agentDiagnostics.AGENT_C0010({ id: capability.id, unsupported })
    }
  }
}

function validateSandboxCommands(commands: unknown): void {
  if (commands === undefined) return
  if (!Array.isArray(commands) || !commands.length) {
    throw agentDiagnostics.AGENT_R0318({ message: "[vitehub] sandbox({ commands }) requires at least one executable name." })
  }
  for (const command of commands) {
    if (typeof command !== "string" || !/^[A-Za-z0-9_.-]+$/.test(command)) {
      throw agentDiagnostics.AGENT_R0319({ message: "[vitehub] sandbox({ commands }) accepts executable names only, not shell command strings." })
    }
  }
}

function capabilityRequiresWorkspace(capability: AgentCapabilityDefinition): boolean {
  const metadata = capability.metadata
  const accessWorkspace = capability.id === "access"
    && typeof metadata === "object"
    && metadata !== null
    // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
    && (metadata as { workspace?: unknown }).workspace === true
  const sandboxCommands = capability.id === "sandbox"
    // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
    && Array.isArray((metadata as { commands?: unknown } | undefined)?.commands)
  return Boolean(capability.workspace)
    || capability.id === "workspace-shell"
    || sandboxCommands
    || accessWorkspace
}

export function validateAgentCapabilityComposition(
  capabilities: readonly AgentCapabilityDefinition[],
  options: { driverKind?: AgentDriverKind, hasWorkspace: boolean, workspaceMode?: AgentCapabilityMode },
): void {
  for (const capability of normalizeCapabilities(capabilities)) {
    if (capability.id === "sandbox") {
      // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
      validateSandboxCommands((capability.metadata as { commands?: unknown } | undefined)?.commands)
    }
    if (!options.hasWorkspace) {
      if (capabilityRequiresWorkspace(capability)) {
        const name = capability.id === "workspace-shell" ? "workspaceShell" : capability.id
        throw agentDiagnostics.AGENT_R0321({ message: `[vitehub] ${name}() requires an explicit workspace.` })
      }
      continue
    }

    const workspaceMode = options.workspaceMode || "read"
    if (capability.id === "workspace-shell") {
      if (normalizeMode(capability.mode, "Workspace Shell") === "write" && workspaceMode !== "write") {
        throw agentDiagnostics.AGENT_R0322({ message: "[vitehub] workspaceShell({ mode: \"write\" }) requires workspace.mode: \"write\"." })
      }
    }
  }
}

export function capabilityWorkspaceSources(
  capabilities: readonly AgentCapabilityDefinition[] | undefined,
): WorkspaceDefinition["sources"] | undefined {
  const normalized = normalizeCapabilities(capabilities)
  // SAFETY: The empty null-prototype map receives only typed workspace source inputs below.
  const sources = Object.create(null) as NonNullable<WorkspaceDefinition["sources"]>
  for (const capability of normalized) {
    for (const [key, source] of Object.entries(capability.workspaceSources || {})) {
      if (Object.hasOwn(sources, key)) {
        throw agentDiagnostics.AGENT_R0323({ message: `[vitehub] Duplicate workspace source "${key}" contributed by capabilities.` })
      }
      sources[key] = source
    }
  }
  return Object.keys(sources).length ? sources : undefined
}

function validateAccessCapabilityOrder(capabilities: AgentCapabilityDefinition[]): void {
  const accessIndex = capabilities.findIndex(capability => capability.id === "access")
  if (accessIndex > 0) {
    throw agentDiagnostics.AGENT_R0324({ message: "[vitehub] access() must be the first capability so invocation access is applied before other capabilities can read scoped runtime surfaces or expose tools." })
  }
}

function getRunMessages(input: AgentRunInput): Message[] {
  if (input.messages) return input.messages
  if (Array.isArray(input.prompt)) return input.prompt
  if (input.message !== undefined) return [typeof input.message === "string" ? createMessage({ role: "user", text: input.message }) : input.message]
  return []
}

function normalizeRunInput(input: AgentRunInput): AgentRunInput {
  if (input.messages || Array.isArray(input.prompt) || input.message === undefined) return input
  const { message: _message, ...next } = input
  return copyAgentInvocationCallerAbortSignal(input, { ...next, messages: getRunMessages(input) })
}

function withMessages(input: AgentRunInput, messages: Message[]): AgentRunInput {
  if (input.messages) return copyAgentInvocationCallerAbortSignal(input, { ...input, messages })
  if (Array.isArray(input.prompt)) return copyAgentInvocationCallerAbortSignal(input, { ...input, prompt: messages })
  return copyAgentInvocationCallerAbortSignal(input, { ...input, messages })
}

async function callHooks<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  name: AgentCapabilityHookName,
  context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>,
  agentHooks?: AgentCapabilityHooks<TRuntimeConfig, Name> & AgentHookObserverHooks,
) {
  await runObservedAgentHook(agentHooks, {
    ids: { capabilityId: context.capability.id },
    name,
    owner: "capability",
    phase: name.replace(/^capability:/, "").replace(/:after$/, ""),
  }, async () => {
    await context.capability.hooks?.[name]?.(context)
    await agentHooks?.[name]?.(context)
  })
}

function toAgentCallbackContext<TRuntimeConfig extends AgentRuntimeConfig>(
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>,
): AgentCallbackContext<TRuntimeConfig> {
  const { runtimeConfig: _runtimeConfig, ...context } = runtime
  return context
}

function pathContains(container: string, path: string): boolean {
  return !container || path === container || path.startsWith(`${container}/`)
}

function compactWorkspacePaths(paths: readonly string[]): string[] {
  const sorted = [...new Set(paths)].sort((left, right) => left.length - right.length || left.localeCompare(right))
  return sorted.filter((path, index) => !sorted.some((candidate, candidateIndex) => candidateIndex < index && pathContains(candidate, path)))
}

function pathsConflict(left: string, right: string): boolean {
  return pathContains(left, right) || pathContains(right, left)
}

const builtinTags = [
  "[object Date]",
  "[object RegExp]",
  "[object URL]",
  "[object URLSearchParams]",
  "[object ArrayBuffer]",
  "[object SharedArrayBuffer]",
  "[object Map]",
  "[object Set]",
  "[object Number]",
  "[object String]",
  "[object Boolean]",
  "[object BigInt]",
  "[object Symbol]",
] as const

function isBuiltinObject(value: unknown, tag: string): boolean {
  try {
    switch (tag) {
      case "[object Date]": Date.prototype.getTime.call(value); return true
      case "[object RegExp]": Object.getOwnPropertyDescriptor(RegExp.prototype, "source")!.get!.call(value); return true
      case "[object URL]": Object.getOwnPropertyDescriptor(URL.prototype, "href")!.get!.call(value); return true
      case "[object URLSearchParams]": URLSearchParams.prototype.toString.call(value); return true
      case "[object ArrayBuffer]": Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!.call(value); return true
      case "[object SharedArrayBuffer]":
        if (typeof SharedArrayBuffer === "undefined") return false
        Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")!.get!.call(value)
        return true
      case "[object Map]": Object.getOwnPropertyDescriptor(Map.prototype, "size")!.get!.call(value); return true
      case "[object Set]": Object.getOwnPropertyDescriptor(Set.prototype, "size")!.get!.call(value); return true
      case "[object Number]": Number.prototype.valueOf.call(value); return true
      case "[object String]": String.prototype.valueOf.call(value); return true
      case "[object Boolean]": Boolean.prototype.valueOf.call(value); return true
      case "[object BigInt]": BigInt.prototype.valueOf.call(value); return true
      case "[object Symbol]": Symbol.prototype.valueOf.call(value); return true
      default: return false
    }
  }
  catch {
    return false
  }
}

function builtinObjectTag(value: unknown): string {
  for (const tag of builtinTags) {
    if (isBuiltinObject(value, tag)) return tag
  }
  return ""
}

function isPlainObjectPrototype(prototype: unknown): boolean {
  if (prototype === null) return true
  try {
    const constructor = Object.getOwnPropertyDescriptor(prototype, "constructor")?.value
    return typeof constructor === "function"
      && Object.getOwnPropertyDescriptor(constructor, "prototype")?.value === prototype
      && Function.prototype.toString.call(constructor) === Function.prototype.toString.call(Object)
  }
  catch {
    return false
  }
}

function copySnapshotProperties(source: object, target: object, seen: WeakMap<object, unknown>, skip?: PropertyKey): void {
  for (const key of Reflect.ownKeys(source)) {
    if (key === skip) continue
    const descriptor = Object.getOwnPropertyDescriptor(source, key)
    if (!descriptor) continue
    if ("value" in descriptor) descriptor.value = snapshotCapabilityData(descriptor.value, seen)
    Object.defineProperty(target, key, descriptor)
  }
}

function snapshotBoxedValue(value: object, tag: string, seen: WeakMap<object, unknown>): object | undefined {
  let snapshot: object
  try {
    switch (tag) {
      case "[object Number]": snapshot = Object(Number.prototype.valueOf.call(value)); break
      case "[object String]": snapshot = Object(String.prototype.valueOf.call(value)); break
      case "[object Boolean]": snapshot = Object(Boolean.prototype.valueOf.call(value)); break
      case "[object BigInt]": snapshot = Object(BigInt.prototype.valueOf.call(value)); break
      case "[object Symbol]": snapshot = Object(Symbol.prototype.valueOf.call(value)); break
      default: return undefined
    }
  }
  catch {
    return undefined
  }
  seen.set(value, snapshot)
  copySnapshotProperties(value, snapshot, seen)
  return snapshot
}

export function snapshotCapabilityData(value: unknown, seen: WeakMap<object, unknown> = new WeakMap()): unknown {
  if (!value || typeof value !== "object") return value
  const existing = seen.get(value)
  if (existing) return existing
  const tag = builtinObjectTag(value)
  if (tag === "[object Date]") {
    try { return new Date(Date.prototype.getTime.call(value)) }
    catch { /* spoofed tag; continue with ordinary object handling */ }
  }
  if (tag === "[object RegExp]") {
    try {
      // SAFETY: The intrinsic RegExp source getter returns a string after validating the receiver.
      const source = Object.getOwnPropertyDescriptor(RegExp.prototype, "source")!.get!.call(value) as string
      // SAFETY: The intrinsic RegExp flags getter returns a string.
      const flags = Object.getOwnPropertyDescriptor(RegExp.prototype, "flags")!.get!.call(value) as string
      const snapshot = new RegExp(source, flags)
      // SAFETY: Preserve the branded RegExp lastIndex slot verbatim, including user-assigned values outside its declared number type.
      snapshot.lastIndex = Reflect.get(value, "lastIndex") as number
      return snapshot
    }
    catch { /* spoofed tag; continue with ordinary object handling */ }
  }
  if (tag === "[object URL]") {
    try {
      // SAFETY: The intrinsic URL href getter validates the receiver and returns a string.
      const href = Object.getOwnPropertyDescriptor(URL.prototype, "href")!.get!.call(value) as string
      return new URL(href)
    }
    catch { /* spoofed tag; continue with ordinary object handling */ }
  }
  if (tag === "[object URLSearchParams]") {
    try { return new URLSearchParams(URLSearchParams.prototype.toString.call(value)) }
    catch { /* spoofed tag; continue with ordinary object handling */ }
  }
  if (tag === "[object ArrayBuffer]") {
    try {
      // SAFETY: The intrinsic ArrayBuffer byteLength getter validates the receiver and returns a number.
      const byteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!.call(value) as number
      const snapshot = new ArrayBuffer(byteLength)
      // SAFETY: The intrinsic byteLength getter above verified the ArrayBuffer internal slot.
      new Uint8Array(snapshot).set(new Uint8Array(value as ArrayBuffer))
      return snapshot
    }
    catch { /* spoofed tag; continue with ordinary object handling */ }
  }
  if (tag === "[object SharedArrayBuffer]" && typeof SharedArrayBuffer !== "undefined") {
    try {
      // SAFETY: The intrinsic SharedArrayBuffer byteLength getter validates the receiver and returns a number.
      const byteLength = Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")!.get!.call(value) as number
      const snapshot = new SharedArrayBuffer(byteLength)
      // SAFETY: The intrinsic byteLength getter above verified the SharedArrayBuffer internal slot.
      new Uint8Array(snapshot).set(new Uint8Array(value as SharedArrayBuffer))
      return snapshot
    }
    catch { /* spoofed tag; continue with ordinary object handling */ }
  }
  const boxed = snapshotBoxedValue(value, tag, seen)
  if (boxed) return boxed
  if (tag === "[object Map]") {
    const snapshot = new Map<unknown, unknown>()
    seen.set(value, snapshot)
    try {
      // SAFETY: The intrinsic Map iterator validates its receiver and yields key/value pairs of unknown values.
      const entries = Map.prototype.entries.call(value) as Iterable<readonly [unknown, unknown]>
      for (const [key, entry] of entries) snapshot.set(snapshotCapabilityData(key, seen), snapshotCapabilityData(entry, seen))
      return snapshot
    }
    catch {
      seen.delete(value)
      /* spoofed tag; continue with ordinary object handling */
    }
  }
  if (tag === "[object Set]") {
    const snapshot = new Set<unknown>()
    seen.set(value, snapshot)
    try {
      // SAFETY: The intrinsic Set iterator validates its receiver and yields unknown values.
      const entries = Set.prototype.values.call(value) as Iterable<unknown>
      for (const entry of entries) snapshot.add(snapshotCapabilityData(entry, seen))
      return snapshot
    }
    catch {
      seen.delete(value)
      /* spoofed tag; continue with ordinary object handling */
    }
  }
  const prototype = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && !isPlainObjectPrototype(prototype)) return value
  const snapshot = Array.isArray(value) ? Object.setPrototypeOf([], prototype) : Object.create(prototype)
  seen.set(value, snapshot)
  copySnapshotProperties(value, snapshot, seen)
  return snapshot
}

function compareCapabilityProperties(left: object, right: object, seen: WeakMap<object, object>): boolean {
  const leftKeys = Reflect.ownKeys(left)
  const rightKeys = Reflect.ownKeys(right)
  if (leftKeys.length !== rightKeys.length || leftKeys.some((key, index) => key !== rightKeys[index])) return false
  return leftKeys.every(key => {
    const leftDescriptor = Object.getOwnPropertyDescriptor(left, key)
    const rightDescriptor = Object.getOwnPropertyDescriptor(right, key)
    if (!leftDescriptor || !rightDescriptor) return false
    if ("value" in leftDescriptor || "value" in rightDescriptor) {
      return "value" in leftDescriptor && "value" in rightDescriptor && capabilityDataEqual(leftDescriptor.value, rightDescriptor.value, seen)
    }
    return leftDescriptor.get === rightDescriptor.get && leftDescriptor.set === rightDescriptor.set
  })
}

function capabilityDataEqual(left: unknown, right: unknown, seen = new WeakMap<object, object>()): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false
  const matched = seen.get(left)
  if (matched === right) return true
  seen.set(left, right)
  const leftTag = builtinObjectTag(left)
  const rightTag = builtinObjectTag(right)
  if (leftTag !== rightTag) return false
  if (leftTag === "[object Date]") {
    try {
      const getTime = Date.prototype.getTime
      return Object.is(getTime.call(left), getTime.call(right))
    }
    catch { return false }
  }
  if (leftTag === "[object RegExp]") {
    try {
      const source = Object.getOwnPropertyDescriptor(RegExp.prototype, "source")!.get!
      const flags = Object.getOwnPropertyDescriptor(RegExp.prototype, "flags")!.get!
      return source.call(left) === source.call(right) && flags.call(left) === flags.call(right) && Reflect.get(left, "lastIndex") === Reflect.get(right, "lastIndex")
    }
    catch { return false }
  }
  if (leftTag === "[object URL]") {
    try {
      const href = Object.getOwnPropertyDescriptor(URL.prototype, "href")!.get!
      return href.call(left) === href.call(right)
    }
    catch { return false }
  }
  if (leftTag === "[object URLSearchParams]") {
    try { return URLSearchParams.prototype.toString.call(left) === URLSearchParams.prototype.toString.call(right) }
    catch { return false }
  }
  if (leftTag === "[object ArrayBuffer]" || leftTag === "[object SharedArrayBuffer]") {
    try {
      const byteLengthGetter = leftTag === "[object ArrayBuffer]"
        ? Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!
        : Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, "byteLength")!.get!
      byteLengthGetter.call(left)
      byteLengthGetter.call(right)
      // SAFETY: The matching intrinsic byteLength getter above verified the buffer internal slot.
      const leftBytes = new Uint8Array(left as ArrayBufferLike)
      // SAFETY: The matching intrinsic byteLength getter above verified the buffer internal slot.
      const rightBytes = new Uint8Array(right as ArrayBufferLike)
      return leftBytes.length === rightBytes.length && leftBytes.every((byte, index) => byte === rightBytes[index])
    }
    catch { return false }
  }
  if (leftTag === "[object Map]") {
    try {
      const size = Object.getOwnPropertyDescriptor(Map.prototype, "size")!.get!
      if (size.call(left) !== size.call(right)) return false
      // SAFETY: The intrinsic Map iterator validates its receiver and yields key/value pairs.
      const leftEntries = [...Map.prototype.entries.call(left) as Iterable<[unknown, unknown]>]
      // SAFETY: The intrinsic Map iterator validates its receiver and yields key/value pairs.
      const rightEntries = [...Map.prototype.entries.call(right) as Iterable<[unknown, unknown]>]
      return leftEntries.every(([key, value], index) => capabilityDataEqual(key, rightEntries[index]?.[0], seen) && capabilityDataEqual(value, rightEntries[index]?.[1], seen))
    }
    catch { return false }
  }
  if (leftTag === "[object Set]") {
    try {
      const size = Object.getOwnPropertyDescriptor(Set.prototype, "size")!.get!
      if (size.call(left) !== size.call(right)) return false
      // SAFETY: The intrinsic Set iterator validates its receiver and yields unknown values.
      const rightEntries = [...Set.prototype.values.call(right) as Iterable<unknown>]
      // SAFETY: The intrinsic Set iterator validates its receiver and yields unknown values.
      return [...Set.prototype.values.call(left) as Iterable<unknown>].every((value, index) => capabilityDataEqual(value, rightEntries[index], seen))
    }
    catch { return false }
  }
  if (["[object Number]", "[object String]", "[object Boolean]", "[object BigInt]", "[object Symbol]"].includes(leftTag)) {
    try {
      // SAFETY: Each selected intrinsic valueOf validates its receiver and returns the corresponding primitive; comparison only needs unknown.
      const valueOf = (leftTag === "[object Number]" ? Number.prototype.valueOf
        : leftTag === "[object String]" ? String.prototype.valueOf
          : leftTag === "[object Boolean]" ? Boolean.prototype.valueOf
            : leftTag === "[object BigInt]" ? BigInt.prototype.valueOf
              : Symbol.prototype.valueOf) as (this: unknown) => unknown
      if (!Object.is(valueOf.call(left), valueOf.call(right))) return false
    }
    catch { return false }
    return compareCapabilityProperties(left, right, seen)
  }
  const leftPrototype = Object.getPrototypeOf(left)
  const rightPrototype = Object.getPrototypeOf(right)
  if (Array.isArray(left) !== Array.isArray(right) || leftPrototype !== rightPrototype) return false
  if (!Array.isArray(left) && !isPlainObjectPrototype(leftPrototype)) return Object.is(left, right)
  return compareCapabilityProperties(left, right, seen)
}

function ruleConflictBase(pattern: string): string {
  const wildcard = pattern.search(/[*{[(?]/)
  const base = wildcard === -1 ? pattern : pattern.slice(0, wildcard)
  return base.replace(/\/+$/, "")
}

function rulesConflict(left: string, right: string): boolean {
  if (left === right) return true
  const leftBase = ruleConflictBase(left)
  const rightBase = ruleConflictBase(right)
  return !leftBase || !rightBase || pathsConflict(leftBase, rightBase)
}

function workspaceRulePatterns(definition: WorkspaceDefinition): string[] {
  return [
    ...Object.keys(definition.rules || {}),
    ...(definition.plugins || []).flatMap(plugin => Object.keys(plugin.rules || {})),
  ]
}

type WorkspaceContributionRuntime = Pick<
  typeof import("@vite-hub/workspace/runtime"),
  | "createWorkspaceSourceResolutionFacade"
  | "normalizeWorkspaceSourceMetadata"
  | "resolveWorkspaceSources"
  | "workspaceSourceGrantPaths"
  | "workspaceSourceRequestDescriptorPath"
>

function normalizedContributionSource(
  key: string,
  source: WorkspaceSourceInput,
  runtime: WorkspaceContributionRuntime,
): { key: string, mountPath: string, probePaths?: string[], requestOnly: boolean, source?: WorkspaceSource } {
  const metadata = runtime.normalizeWorkspaceSourceMetadata(key, source)
  return {
    key,
    mountPath: metadata.mountPath,
    ...(metadata.probeKeys?.length ? { probePaths: metadata.probeKeys.map(sourcePath => joinSourcePath(metadata.mountPath, sourcePath)) } : {}),
    requestOnly: Boolean(metadata.requestOnly),
    source: metadata.source,
  }
}

function sourceGrantPath(runtime: WorkspaceContributionRuntime, key: string, source: { mountPath: string, requestOnly: boolean }): string {
  return source.requestOnly ? runtime.workspaceSourceRequestDescriptorPath(key) : source.mountPath
}

function sourcesConflict(left: { mountPath: string, probePaths?: string[], requestOnly: boolean }, right: { mountPath: string, probePaths?: string[], requestOnly: boolean }): boolean {
  if (left.requestOnly || right.requestOnly) return false
  const leftPaths = left.probePaths?.length ? left.probePaths : [left.mountPath]
  const rightPaths = right.probePaths?.length ? right.probePaths : [right.mountPath]
  return leftPaths.some(leftPath => rightPaths.some(rightPath => pathsConflict(leftPath, rightPath)))
}

function assertWorkspaceContribution(
  capabilityId: string,
  contribution: AgentCapabilityWorkspaceContribution,
  definition: WorkspaceDefinition,
  runtime: WorkspaceContributionRuntime,
) {
  const sources = contribution.sources || {}
  const rules = contribution.rules || {}
  const sourceEntries = Object.entries(sources)
  const rulePatterns = Object.keys(rules)
  const contributionSources: Array<{ key: string, mountPath: string, probePaths?: string[], requestOnly: boolean }> = []

  for (const [key, source] of sourceEntries) {
    if (definition.sources?.[key]) {
      throw agentDiagnostics.AGENT_R0325({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" conflicts with an existing Workspace Source.` })
    }
    const contributedSource = normalizedContributionSource(key, source, runtime)
    for (const existing of contributionSources) {
      if (sourcesConflict(existing, contributedSource)) {
        throw agentDiagnostics.AGENT_R0326({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" conflicts with contributed Workspace Source "${existing.key}" at mount "${contributedSource.mountPath || "."}".` })
      }
    }
    contributionSources.push(contributedSource)
    for (const [existingKey, existingSource] of Object.entries(definition.sources || {})) {
      const existing = normalizedContributionSource(existingKey, existingSource, runtime)
      if (sourcesConflict(existing, contributedSource)) {
        throw agentDiagnostics.AGENT_R0327({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" conflicts with Workspace Source "${existingKey}" at mount "${contributedSource.mountPath || "."}".` })
      }
    }
  }

  for (const pattern of rulePatterns) {
    for (const existingPattern of workspaceRulePatterns(definition)) {
      if (rulesConflict(existingPattern, pattern)) {
        throw agentDiagnostics.AGENT_R0328({ message: `[vitehub] ${capabilityId}() workspace contribution rule "${pattern}" conflicts with existing Workspace Rule "${existingPattern}".` })
      }
    }
  }
}

async function workspacePathExists(workspace: ReadonlyWorkspaceFacade, path: string): Promise<boolean> {
  if (!path) {
    try {
      // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
      return Boolean((await workspace.fs.list("" as never)).length)
    }
    catch {
      return false
    }
  }
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  if (await workspace.fs.exists(path as never)) return true
  try {
    // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
    return Boolean((await workspace.fs.list(path as never)).length)
  }
  catch {
    return false
  }
}

function joinSourcePath(mountPath: string, sourcePath: string): string {
  return [mountPath, sourcePath].filter(Boolean).join("/")
}

async function sourceConflictPaths(source: { key: string, mountPath: string, probePaths?: string[], source?: WorkspaceSource }): Promise<string[]> {
  if (source.mountPath) return [source.mountPath]
  if (source.probePaths?.length) return source.probePaths
  if (source.source?.getKeys.length === 0) {
    try {
      const keys = await source.source.getKeys({
        mountPath: source.mountPath,
        rootDir: process.cwd(),
        source: source.key,
        workspace: "workspace",
      })
      if (keys.length) return keys.map(key => joinSourcePath(source.mountPath, key))
    }
    catch {}
  }
  return [source.mountPath]
}

async function workspaceSourcePathExists(
  workspace: ReadonlyWorkspaceFacade,
  source: { key: string, mountPath: string, probePaths?: string[], source?: WorkspaceSource },
  retainedPaths: ReadonlyMap<string, string> = new Map(),
  desiredWorkspace?: ReadonlyWorkspaceFacade,
): Promise<boolean> {
  for (const path of await sourceConflictPaths(source)) {
    for (const parent of parentPaths(path)) {
      try {
        // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
        const stat = await workspace.fs.stat(parent as never)
        if (stat?.type !== "directory") return true
      }
      catch {}
    }
    if (await workspacePathExists(workspace, path)) {
      const owner = retainedPaths.get(path)
      // SAFETY: Capability contribution paths are normalized workspace paths before conflict inspection.
      const metadata = owner ? (await workspace.fs.stat(path as never)).metadata?.capabilityWorkspaceContribution : undefined
      if (owner && isRuntimeRecord(metadata) && metadata.capabilityId === owner && metadata.path === path) {
        // SAFETY: Capability contribution paths are normalized workspace paths before conflict inspection.
        const current = await workspace.fs.readFile(path as never, { encoding: "binary" })
        if (await capabilityContributionDigest(current) === metadata.digest) continue
      }
      if (owner && metadata === undefined && desiredWorkspace) {
        // SAFETY: Capability contribution paths are normalized workspace paths before conflict inspection.
        const current = await workspace.fs.readFile(path as never, { encoding: "binary" })
        // SAFETY: Capability contribution paths are normalized workspace paths before conflict inspection.
        const desired = await desiredWorkspace.fs.readFile(path as never, { encoding: "binary" })
        if (await capabilityContributionDigest(current) === await capabilityContributionDigest(desired)) continue
      }
      return true
    }
  }
  return false
}

function parentPaths(path: string): string[] {
  const parts = path.split("/").filter(Boolean)
  parts.pop()
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"))
}

async function assertResolvedWorkspaceContributionSources(
  registries: AgentCapabilityRegistries["workspaceContributions"],
  definition: WorkspaceDefinition,
  selectedWorkspaceScope: WorkspaceSelectedScope | undefined,
  workspace: ReadonlyWorkspaceFacade,
  runtime: WorkspaceContributionRuntime,
  persistencePaths: readonly { capabilityId: string, path: string }[] = [],
  desiredWorkspace?: ReadonlyWorkspaceFacade,
  replacedSources: ReadonlySet<string> = new Set(),
) {
  const contributed = new Map<string, string>()
  for (const contribution of registries) {
    for (const source of contribution.sources) contributed.set(source, contribution.capabilityId)
  }

  for (const [key, capabilityId] of contributed) {
    const source = definition.sources?.[key]
    if (!source) continue
    const contributedSource = normalizedContributionSource(key, source, runtime)
    if (!await selectedScopeContainsResolvedSource(runtime, selectedWorkspaceScope, key, contributedSource)) {
      throw agentDiagnostics.AGENT_R0329({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" is outside the selected Workspace Scope.` })
    }
    for (const [existingKey, existingSource] of Object.entries(definition.sources || {})) {
      if (existingKey === key) continue
      const existing = normalizedContributionSource(existingKey, existingSource, runtime)
      if (sourcesConflict(existing, contributedSource)) {
        const label = contributed.has(existingKey) ? "contributed Workspace Source" : "Workspace Source"
        throw agentDiagnostics.AGENT_R0330({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" conflicts with ${label} "${existingKey}" at mount "${contributedSource.mountPath || "."}".` })
      }
    }
    const retainedPaths = new Map(persistencePaths.filter(item => item.capabilityId === capabilityId).map(item => [item.path, item.capabilityId]))
    if (!replacedSources.has(key) && !contributedSource.requestOnly && await workspaceSourcePathExists(workspace, contributedSource, retainedPaths, desiredWorkspace)) {
      throw agentDiagnostics.AGENT_R0331({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" conflicts with an existing Workspace path at mount "${contributedSource.mountPath}".` })
    }
  }
}

function selectedWorkspaceScopeFromContext(context: AgentInvocationContextStore): WorkspaceSelectedScope | undefined {
  const scope = trustedWorkspaceAccessScope(context)
  if (!scope?.scope) return
  return {
    all: scope.all === true,
    name: scope.scope,
    paths: scope.paths,
    role: scope.role,
    sources: scope.sources,
  }
}

function setSelectedWorkspaceScopeContext(context: AgentInvocationContextStore, scope: WorkspaceSelectedScope | undefined) {
  const current = trustedWorkspaceAccessScope(context)
  if (!scope || !current) return
  grantWorkspaceAccessScope(context, {
    all: scope.all,
    paths: scope.paths ?? current.paths,
    role: scope.role ?? current.role,
    scope: scope.name,
    sources: scope.sources ?? current.sources,
  })
}

function mergeSelectedWorkspaceScopePaths(scope: WorkspaceSelectedScope | undefined, paths: readonly string[]): WorkspaceSelectedScope | undefined {
  if (!scope || scope.all || !paths.length) return scope
  return {
    ...scope,
    paths: compactWorkspacePaths([...(scope.paths || []), ...paths]),
  }
}

function assertSelectedWorkspaceSourceGrants(
  scope: WorkspaceSelectedScope | undefined,
  definitions: readonly (WorkspaceDefinition | undefined)[],
) {
  if (!scope || scope.all) return
  for (const key of scope.sources || []) {
    if (definitions.some(definition => definition?.sources?.[key])) continue
    throw agentDiagnostics.AGENT_R0332({ message: `[vitehub] Workspace Scope source grant references unknown source "${key}".` })
  }
}

function mergeSelectedWorkspaceSourceGrantPaths(
  scope: WorkspaceSelectedScope | undefined,
  definition: WorkspaceDefinition,
  runtime: WorkspaceContributionRuntime,
): WorkspaceSelectedScope | undefined {
  if (!scope || scope.all || !scope.sources?.length) return scope
  const paths = scope.sources.flatMap((key) => {
    const source = definition.sources?.[key]
    return source ? runtime.workspaceSourceGrantPaths(key, source) : []
  })
  return mergeSelectedWorkspaceScopePaths(scope, paths)
}

function selectedScopeContainsMount(scope: WorkspaceSelectedScope | undefined, mountPath: string): boolean {
  if (!scope || scope.all) return true
  if (!mountPath) return Boolean(scope.paths?.includes(""))
  return Boolean(scope.paths?.some(path => pathContains(path, mountPath)))
}

function selectedScopeContainsSource(
  runtime: WorkspaceContributionRuntime,
  scope: WorkspaceSelectedScope | undefined,
  key: string,
  source: { mountPath: string, probePaths?: string[], requestOnly: boolean },
): boolean {
  if (scope?.sources?.includes(key)) return true
  if (source.probePaths?.length) {
    return source.probePaths.some(path => selectedScopeContainsMount(scope, path))
  }
  return selectedScopeContainsMount(scope, sourceGrantPath(runtime, key, source))
}

async function selectedScopeContainsResolvedSource(
  runtime: WorkspaceContributionRuntime,
  scope: WorkspaceSelectedScope | undefined,
  key: string,
  source: { key: string, mountPath: string, probePaths?: string[], requestOnly: boolean, source?: WorkspaceSource },
): Promise<boolean> {
  if (selectedScopeContainsSource(runtime, scope, key, source)) return true
  if (source.mountPath || source.requestOnly || !source.source) return false
  return (await sourceConflictPaths(source)).some(path => selectedScopeContainsMount(scope, path))
}

function assertStaticWorkspaceContributionSourcesInScope(
  registries: AgentCapabilityRegistries["workspaceContributions"],
  definition: WorkspaceDefinition,
  selectedWorkspaceScope: WorkspaceSelectedScope | undefined,
  runtime: WorkspaceContributionRuntime,
) {
  if (!selectedWorkspaceScope || selectedWorkspaceScope.all) return
  const contributed = new Map<string, string>()
  for (const contribution of registries) {
    for (const source of contribution.sources) contributed.set(source, contribution.capabilityId)
  }
  for (const [key, capabilityId] of contributed) {
    const source = definition.sources?.[key]
    if (!source) continue
    const contributedSource = normalizedContributionSource(key, source, runtime)
    if (contributedSource.source?.resolve) continue
    if (!contributedSource.mountPath && !contributedSource.probePaths?.length && contributedSource.source) continue
    if (!selectedScopeContainsSource(runtime, selectedWorkspaceScope, key, contributedSource)) {
      throw agentDiagnostics.AGENT_R0333({ message: `[vitehub] ${capabilityId}() workspace contribution source "${key}" is outside the selected Workspace Scope.` })
    }
  }
}

function withInvocationReadableSource(input: WorkspaceSourceInput): WorkspaceSourceInput {
  if (typeof input === "string") return { source: input, materialize: "lazy" }
  if (!isRecord(input)) return input
  const mount = input.mount
  if (input.materialize !== undefined || input.sync !== undefined || isRecord(mount) && mount.materialize !== undefined) {
    return input
  }
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  return { ...input, materialize: "lazy" } as WorkspaceSourceInput
}

function withInvocationReadableSources(sources: Record<string, WorkspaceSourceInput>): Record<string, WorkspaceSourceInput> {
  return Object.fromEntries(Object.entries(sources).map(([key, source]) => [key, withInvocationReadableSource(source)]))
}

function githubSourceFingerprintOptions(fingerprint: Record<string, unknown>): Record<string, unknown> {
  const source = isRuntimeRecord(fingerprint.source) ? fingerprint.source : fingerprint
  return isRuntimeRecord(source.options) ? source.options : source
}

function sameGitHubSourceScope(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  const leftOptions = githubSourceFingerprintOptions(left)
  const rightOptions = githubSourceFingerprintOptions(right)
  return JSON.stringify([leftOptions.root, leftOptions.include, leftOptions.ignore]) === JSON.stringify([rightOptions.root, rightOptions.include, rightOptions.ignore])
}

async function capabilityContributionDigest(content: string | Uint8Array): Promise<string> {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(byte => byte.toString(16).padStart(2, "0")).join("")
}

async function applyCapabilityWorkspaceContributions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  capabilities: AgentCapabilityDefinition<TRuntimeConfig, Name>[],
  context: Omit<AgentCapabilityContext<TRuntimeConfig, Name>, "capability" | "mode"> & {
    workspace: ReadonlyWorkspaceFacade<Name>
    workspaceDefinition: WorkspaceDefinition
    workspaceMaterializationPaths?: readonly string[]
    workspacePersistencePaths?: readonly { capabilityId: string, path: string }[]
    workspaceRetirementPaths?: readonly { capabilityId: string, path: string }[]
    persistWorkspaceContributions: boolean
  },
  workspaceMode: AgentCapabilityMode,
  baseWorkspace: ReadonlyWorkspaceFacade<Name>,
  declaredWorkspaceDefinition: WorkspaceDefinition | undefined,
): Promise<{ definition: WorkspaceDefinition, registries: AgentCapabilityRegistries["workspaceContributions"], workspace: ReadonlyWorkspaceFacade<Name> } | undefined> {
  let definition = context.workspaceDefinition
  const registries: AgentCapabilityRegistries["workspaceContributions"] = []
  const replacedSources = new Set<string>()
  const workspaceRuntime = await import("@vite-hub/workspace/runtime")

  for (const capability of capabilities) {
    // SAFETY: Capability registration exposes the private retirement-path registry symbol.
    if (!capability.workspace && !((capability as InternalAgentCapabilityDefinition)[workspaceRetirementPathsSymbol]?.length)) continue
    // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
    await validateCapabilityRuntimeRequirement(capability as AgentCapabilityDefinition, context.workspace, workspaceMode)
    const resolved = typeof capability.workspace === "function"
      ? await capability.workspace({
          ...context,
          mode: capability.mode,
        })
      : capability.workspace || {}
    if (!resolved) continue

    if (trustedGitHubPullRequestWorkspaceCapabilities.has(capability) && resolved.sources?.vitehubGitHubPullRequest) {
      const pr = normalizedContributionSource("vitehubGitHubPullRequest", resolved.sources.vitehubGitHubPullRequest, workspaceRuntime)
      const remaining = { ...definition.sources }
      for (const [key, source] of Object.entries(remaining)) {
        const existing = normalizedContributionSource(key, source, workspaceRuntime)
        const prFingerprint = pr.source?.fingerprint
        const existingFingerprint = existing.source?.fingerprint
        const prOptions = isRuntimeRecord(prFingerprint) ? githubSourceFingerprintOptions(prFingerprint) : undefined
        const existingOptions = isRuntimeRecord(existingFingerprint) ? githubSourceFingerprintOptions(existingFingerprint) : undefined
        // Replace only a declared checkout of the same repository at the same mount.
        if (pr.mountPath && !pr.requestOnly && !existing.requestOnly
          && pr.mountPath === existing.mountPath
          && pr.source?.name === "github" && existing.source?.name === "github"
          && prOptions && existingOptions
          && typeof prOptions.repo === "string" && prOptions.repo
          && prOptions.repo === existingOptions.repo
          && sameGitHubSourceScope(prOptions, existingOptions)
          && !registries.some(entry => entry.sources.includes(key))) {
          delete remaining[key]
          // The checkout holds the replaced Source's Skills itself, so the Skill Sources mounted inside it go too.
          for (const skillsKey of Object.keys(remaining)) {
            if (isSourceSkillsOf(skillsKey, key)) delete remaining[skillsKey]
          }
          replacedSources.add("vitehubGitHubPullRequest")
          continue
        }
        // A different repository, root, include, or ignore at the checkout mount cannot be replaced safely.
        if (!existing.requestOnly && pr.mountPath === existing.mountPath) {
          throw agentDiagnostics.AGENT_R0327({ message: `[vitehub] The GitHub pull request checkout of ${String(prOptions?.repo)} at "${pr.mountPath || "."}" conflicts with Workspace Source "${key}", which has a different repository or scope. Declare the same repository without root, include, or ignore, set github({ pullRequest: { workspace: { mount } } }) to another path, or remove the Source.` })
        }
      }
      if (replacedSources.size) definition = { ...definition, sources: remaining }
    }
    assertWorkspaceContribution(capability.id, resolved, definition, workspaceRuntime)
    const sources = withInvocationReadableSources(resolved.sources || {})
    const rules = resolved.rules || {}
    definition = {
      ...definition,
      rules: Object.keys(rules).length ? { ...definition.rules, ...rules } : definition.rules,
      sources: Object.keys(sources).length ? { ...definition.sources, ...sources } : definition.sources,
    }
    registries.push({
      capabilityId: capability.id,
      rules: Object.keys(rules),
      sources: Object.keys(sources),
    })
  }

  let selectedWorkspaceScope = mergeSelectedWorkspaceScopePaths(selectedWorkspaceScopeFromContext(context.context), context.workspaceMaterializationPaths || [])
  assertSelectedWorkspaceSourceGrants(selectedWorkspaceScope, [definition, declaredWorkspaceDefinition])
  if (!registries.length && !context.workspaceRetirementPaths?.length) return
  assertStaticWorkspaceContributionSourcesInScope(registries, definition, selectedWorkspaceScope, workspaceRuntime)
  if (isTrustedSourceFreeInspection(context.context)) {
    return { definition, registries, workspace: context.workspace }
  }
  const resolvedDefinition = await workspaceRuntime.resolveWorkspaceSources(definition, {
    invocation: {
      context: agentInvocationSourceContext(context.context),
      run: context.run,
    },
    selectedWorkspaceScope,
  })
  selectedWorkspaceScope = mergeSelectedWorkspaceSourceGrantPaths(selectedWorkspaceScope, resolvedDefinition, workspaceRuntime)
  setSelectedWorkspaceScopeContext(context.context, selectedWorkspaceScope)
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  const sourceResolution = await workspaceRuntime.createWorkspaceSourceResolutionFacade(context.workspace as never, resolvedDefinition, {
    invocation: {
      context: agentInvocationSourceContext(context.context),
      run: context.run,
    },
    overlay: true,
    selectedWorkspaceScope,
  })
  await assertResolvedWorkspaceContributionSources(
    registries,
    sourceResolution.definition,
    selectedWorkspaceScope,
    baseWorkspace,
    workspaceRuntime,
    context.workspacePersistencePaths,
    sourceResolution.workspace,
    replacedSources,
  )
  const persistencePaths = context.workspacePersistencePaths || []
  // SAFETY: Persistence runs only for the writable workspace returned by capability source resolution.
  const retainedWorkspace = baseWorkspace as ReadonlyWorkspaceFacade<Name> & {
    capabilities?(): Promise<{ conditionalWrites: boolean }>
    fs: ReadonlyWorkspaceFacade<Name>["fs"] & {
      writeFile(path: string, content: string | Uint8Array, options?: { ifDigest?: string | null, mediaType?: string, metadata?: Record<string, unknown> }): Promise<string>
      rm(path: string, options?: { force?: boolean, recursive?: boolean, ifDigest?: string | null }): Promise<void>
    }
  }
  const retirementPaths = context.workspaceRetirementPaths || []
  const conditionalWorkspacePersistence = Boolean(context.persistWorkspaceContributions
    && (persistencePaths.length || retirementPaths.length)
    && await supportsSkillPersistence(retainedWorkspace))
  // Retirement must use the same conditional-write capability as persistence.
  // A read-then-unconditional-delete fallback can remove a concurrent replacement.
  const canRetireWorkspaceContributions = conditionalWorkspacePersistence
    && retirementPaths.length > 0
  if (conditionalWorkspacePersistence || canRetireWorkspaceContributions) {
    if (conditionalWorkspacePersistence) await Promise.all(persistencePaths.map(({ path }) => sourceResolution.workspace.fs.materializeSources?.({ path })))
    const pending: Array<{ capabilityId: string, path: string, ifDigest: string | null }> = []
    const desired = new Map<string, { content: string | Uint8Array, digest: string }>()
    for (const item of conditionalWorkspacePersistence ? persistencePaths : []) {
      if (!await sourceResolution.workspace.fs.exists(item.path)) continue
      const content = await sourceResolution.workspace.fs.readFile(item.path, { encoding: "binary" })
      const digest = await capabilityContributionDigest(content)
      desired.set(item.path, { content, digest })
      // SAFETY: Capability persistence paths come from normalized materialization paths.
      if (!await baseWorkspace.fs.exists(item.path as never)) {
        pending.push({ ...item, ifDigest: null })
        continue
      }
      // SAFETY: Capability persistence paths come from normalized materialization paths.
      const currentStat = await baseWorkspace.fs.stat(item.path as never)
      if (!currentStat.digest) continue
      // SAFETY: Capability persistence paths come from normalized materialization paths.
      const current = await baseWorkspace.fs.readFile(item.path as never, { encoding: "binary" })
      const metadata = currentStat.metadata?.capabilityWorkspaceContribution
      if (metadata === undefined && await capabilityContributionDigest(current) === digest) {
        pending.push({ ...item, ifDigest: currentStat.digest })
        continue
      }
      if (isRuntimeRecord(metadata)
        && metadata.capabilityId === item.capabilityId
        && typeof metadata.digest === "string"
        && await capabilityContributionDigest(current) === metadata.digest
        && metadata.digest !== digest) pending.push({ ...item, ifDigest: currentStat.digest })
    }
    if (pending.length) {
      for (const { capabilityId, path, ifDigest } of pending) {
        const stat = await sourceResolution.workspace.fs.stat(path)
        const { content, digest } = desired.get(path)!
        try {
          const { source: _source, ...persistedMetadata } = stat.metadata ?? {}
          await retainedWorkspace.fs.writeFile(path, content, {
            ifDigest,
            mediaType: stat.mediaType,
            metadata: { ...persistedMetadata, capabilityWorkspaceContribution: { capabilityId, digest, path } },
          })
        }
        catch (error) {
          // Concurrent invocations may win the same CAS write. Accept that
          // race only when the resulting file is exactly our owned content.
          if (Reflect.get(Object(error), "code") !== "WORKSPACE_CONFLICT") throw error
          // SAFETY: path is a resolved capability contribution already accepted by this retained workspace write.
          const after = await retainedWorkspace.fs.stat(path as never)
          // SAFETY: the same resolved contribution path was used for the conditional write above.
          const afterContent = await retainedWorkspace.fs.readFile(path as never, { encoding: "binary" })
          const afterMetadata = after?.metadata?.capabilityWorkspaceContribution
          if (!after?.digest || await capabilityContributionDigest(afterContent) !== digest
            || !isRuntimeRecord(afterMetadata) || afterMetadata.capabilityId !== capabilityId
            || afterMetadata.digest !== digest) throw error
        }
      }
    }
    // Remove files owned by an older version of a capability. Ownership metadata
    // and the recorded digest protect user-edited files from migration cleanup.
    for (const { capabilityId, path } of retirementPaths) {
      // SAFETY: Retirement paths are normalized workspace asset paths from capability resolution.
      if (!await retainedWorkspace.fs.exists(path as never)) continue
      // SAFETY: Retirement paths are normalized workspace asset paths from capability resolution.
      const stat = await retainedWorkspace.fs.stat(path as never)
      const metadata = stat.metadata?.capabilityWorkspaceContribution
      if (!isRuntimeRecord(metadata) || metadata.capabilityId !== capabilityId || metadata.path !== path || typeof metadata.digest !== "string") continue
      // SAFETY: Retirement paths are normalized workspace asset paths from capability resolution.
      const current = await retainedWorkspace.fs.readFile(path as never, { encoding: "binary" })
      if (await capabilityContributionDigest(current) !== metadata.digest) continue
      try {
        const removeOptions: { force: true, ifDigest?: string | null } = { force: true }
        if (conditionalWorkspacePersistence) removeOptions.ifDigest = stat.digest
        // SAFETY: Retirement paths are normalized workspace asset paths from capability resolution.
        await retainedWorkspace.fs.rm(path as never, removeOptions)
      }
      catch (error) {
        // A concurrent edit or invocation won the conditional removal.
        if (Reflect.get(Object(error), "code") !== "WORKSPACE_CONFLICT") throw error
      }
    }
  }
  return {
    definition: sourceResolution.definition,
    registries,
    // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
    workspace: sourceResolution.workspace as ReadonlyWorkspaceFacade<Name>,
  }
}

export async function resolveAgentCapabilities<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  options: AgentCapabilityOptions<TRuntimeConfig, Name> | undefined,
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>,
  input: AgentRunInput,
  workspace?: ReadonlyWorkspaceFacade<Name>,
  workspaceMode: AgentCapabilityMode = "read",
  invocationOptions: AgentCapabilityInvocationOptions<TRuntimeConfig, Name> = {},
): Promise<ResolvedAgentCapabilities> {
  const runtimeContext = toAgentCallbackContext(runtime)
  const invocationContext = invocationOptions.context || createAgentInvocationContextStore(input.context)
  async function runCapabilityCallback<T>(capabilityId: string, phase: string, callback: () => Promise<T> | T): Promise<T> {
    if (!runtime.traceLog) return await callback()
    const started = performance.now()
    let outcome = "success"
    try {
      return await callback()
    }
    catch (error) {
      outcome = currentInput.abortSignal?.aborted ? "cancelled" : "error"
      throw error
    }
    finally {
      const invocationId = invocationContext.get(agentInvocationTraceIdContextKey)
      const attributes: Record<string, string | number> = {
        "agent.capability.id": capabilityId,
        "agent.capability.phase": phase,
        "agent.capability.outcome": outcome,
        "agent.capability.durationMs": performance.now() - started,
      }
      if (typeof invocationId === "string") attributes["agent.invocation.id"] = invocationId
      if (runtime.run?.runId) attributes["agent.run.id"] = runtime.run.runId
      try {
        const emission = runtime.traceLog.append({
          name: `agent.capability.${phase}`,
          type: "lifecycle",
          trace: runtime.trace,
          attributes,
        })
        void Promise.resolve(emission).catch(() => undefined)
      }
      catch {
        // Timing evidence must not replace callback results or cleanup errors.
      }
    }
  }
  const invoker = invocationOptions.invoker || resolveInputAgentInvoker(input.context) || createFallbackAgentInvoker(runtime.run)
  const driverKind = invocationOptions.driverKind || "model"
  const inspection = invocationOptions.resolveTools === false
    || (invocationOptions.phases?.length === 1 && invocationOptions.phases[0] === "prepare")
  const resolveCapabilityCli = invocationOptions.resolveCapabilityCli ?? driverKind !== "provider"
  ensureAgentInvokerContext(invocationContext, invoker)
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  const capabilities = normalizeCapabilities(options?.capabilities as AgentCapabilityDefinition[] | undefined) as AgentCapabilityDefinition<TRuntimeConfig, Name>[]
  validateAccessCapabilityOrder(capabilities)
  const workspaceMaterializationPaths = driverKind === "provider"
    ? compactWorkspacePaths(capabilities.flatMap(capability =>
        [
          // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
          ...((capability as InternalAgentCapabilityDefinition)[workspaceMaterializationPathsSymbol] || []),
          ...(capability.requires || []).flatMap(requirement => requirement.workspace?.paths || []),
        ],
      ))
    : []
  const workspacePersistencePaths = driverKind === "provider"
    ? capabilities.flatMap(capability =>
        // SAFETY: Capability registration establishes the internal persistence-path contribution contract.
        ((capability as InternalAgentCapabilityDefinition)[workspacePersistencePathsSymbol] || [])
          .map(path => ({ capabilityId: capability.id, path })),
      )
    : []
  const workspaceRetirementPaths = driverKind === "provider"
    ? capabilities.flatMap(capability =>
        // SAFETY: Capability registration exposes the private retirement-path registry symbol.
        ((capability as InternalAgentCapabilityDefinition)[workspaceRetirementPathsSymbol] || [])
          .map(path => ({ capabilityId: capability.id, path })),
      )
    : []
  let currentInput = normalizeRunInput(input)
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  // SAFETY: The workspace is the facade created for this invocation's declared workspace name.
  let currentWorkspace = workspace as ReadonlyWorkspaceFacade<Name> | undefined
  let currentWorkspaceDefinition = invocationOptions.workspaceDefinition
  const inputMessages = getRunMessages(currentInput)
  let messages = memoizeMessageAttachmentData(inputMessages)
  if (messages !== inputMessages) currentInput = withMessages(currentInput, messages)
  const trackInputData = invocationOptions.trackInputData !== false
  let initialInputDataReference = currentInput.data
  let initialInputData = trackInputData ? snapshotCapabilityData(currentInput.data) : undefined
  const inputDataChanged = () => trackInputData && (currentInput.data !== initialInputDataReference || !capabilityDataEqual(currentInput.data, initialInputData))
  let tools: AgentToolSet | undefined
  const driverContributions: AgentDriverContribution[] = []
  let capabilityScope: AgentCapabilityScope | undefined
  const toolTransforms: AgentToolTransform[] = []
  const initialDeliveryEffectIntents = invocationContext.get(channelDeliveryEffectsContextKey) || []
  const initialFinishDeliveryEffectProviders = invocationContext.get(channelDeliveryFinishEffectsContextKey) || []
  const registries: AgentCapabilityRegistries = {
    deliveryEffectIntents: [...initialDeliveryEffectIntents],
    finishDeliveryEffectProviders: [
      ...initialFinishDeliveryEffectProviders,
      ...capabilities.flatMap(capability => {
        // SAFETY: Internal Capabilities register completion requirements before input handling can return a Response.
        const effect = (capability as InternalAgentCapabilityDefinition<TRuntimeConfig, Name>)[capabilityFinishDeliveryEffectSymbol]
        return effect ? [effect] : []
      }),
    ],
    finishExtensionProviders: [],
    finishDeliveryReminderProviders: capabilities.flatMap(capability => {
      // Internal Capabilities can request bounded reminder turns before teardown.
      const reminder = (capability as InternalAgentCapabilityDefinition<TRuntimeConfig, Name>)[capabilityFinishDeliveryReminderSymbol]
      return reminder ? [reminder] : []
    }),
    finalOutputRenderers: [],
    modelExecutionInstrumentation: [],
    outputExtensionProviders: [],
    outputRenderers: [],
    providerTools: [],
    stateRequirements: [],
    telemetry: [],
    telemetryMetadata: [],
    triggers: [],
    workspaceContributions: [],
  }
  const capabilityContexts: Array<{
    capability: AgentCapabilityDefinition<TRuntimeConfig, Name>
    context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>
  }> = []

  function recordDriverContribution(kind: AgentDriverContributionKind, capabilityId: string, names?: string[]) {
    const uniqueNames = Array.from(new Set((names || []).filter(Boolean))).sort()
    driverContributions.push({
      capabilityId,
      kind,
      ...(uniqueNames.length ? { names: uniqueNames } : {}),
    })
  }

  function addCapabilityTools(value: AgentToolSet, capabilityId: string) {
    for (const name of Object.keys(value)) {
      if (tools && Object.hasOwn(tools, name) && (tools[name].metadata?.vitehubChannelDelivery === true || value[name]?.metadata?.vitehubChannelDelivery === true)) {
        throw new ViteHubError("CHANNEL_DELIVERY_TOOL_CONFLICT", `[vitehub] Channel delivery tool "${name}" conflicts with an existing Capability tool.`, { details: { tool: name } })
      }
    }
    recordDriverContribution("Capability tools", capabilityId, Object.keys(value))
    tools = { ...tools, ...value }
  }

  function addFinishExtensionProvider(capabilityId: string, value: unknown | AgentFinishExtensionProvider, eager?: boolean) {
    registries.finishExtensionProviders.push({
      ...(eager ? { eager: true } : {}),
      id: capabilityId,
      resolve: typeof value === "function"
        // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
        ? value as AgentFinishExtensionProvider
        : () => value,
    })
  }

  async function closeCapabilities() {
    await capabilityScope?.close()
  }

  let invocationStarted = false
  async function startInvocationCallbacks() {
    if (invocationStarted) return []
    invocationStarted = true
    const deliveryEffectCount = registries.deliveryEffectIntents.length
    for (const { capability, context } of capabilityContexts) {
      // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
      await (capability as InternalAgentCapabilityDefinition<TRuntimeConfig, Name>)[capabilityInvocationStartSymbol]?.(context)
    }
    return registries.deliveryEffectIntents.slice(deliveryEffectCount)
  }
  const start = capabilities.some(capability => capabilityInvocationStartSymbol in capability)
    ? startInvocationCallbacks
    : undefined

  function syncCapabilityWorkspaceContext(context: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>) {
    if (currentWorkspace) {
      context.fs = currentWorkspace.fs
      context.workspace = currentWorkspace
    }
    if (currentWorkspaceDefinition) context.workspaceDefinition = currentWorkspaceDefinition
  }

  let workspaceContributionsApplied = false
  async function applyWorkspaceContributions() {
    if (workspaceContributionsApplied) return
    workspaceContributionsApplied = true
    if (!currentWorkspace || !currentWorkspaceDefinition) return
    const sourceResolvedDefinition = hasTrustedWorkspaceSourceResolutionDefinition(invocationContext)
      ? invocationContext.get("workspace.sourceResolution.definition")
      : undefined
    if (sourceResolvedDefinition) currentWorkspaceDefinition = sourceResolvedDefinition
    const workspaceContribution = await applyCapabilityWorkspaceContributions(capabilities, {
      ...agentInvocationCallbackContextValues(invocationContext),
      ...runtimeContext,
      abortSignal: currentInput.abortSignal,
      executionBudget: invocationOptions.executionBudget,
      context: invocationContext,
      driver: { kind: driverKind },
      fs: currentWorkspace.fs,
      invoker,
      runtimeContext: runtime,
      workspace: currentWorkspace,
      workspaceDefinition: currentWorkspaceDefinition,
      workspaceMaterializationPaths,
      workspacePersistencePaths,
      workspaceRetirementPaths,
      // Inspection needs retained ownership for conflict validation, but must
      // never publish generated contributions to the underlying workspace.
      persistWorkspaceContributions: !inspection
        && (invocationOptions.invocationKind === "run" || invocationOptions.invocationKind === "stream"),
    }, workspaceMode, workspace || currentWorkspace, invocationOptions.workspaceDefinition)
    if (workspaceContribution) {
      currentWorkspace = trustedWorkspaceAccessScope(invocationContext)
        ? applyWorkspaceAccessWrapper(invocationContext, workspaceContribution.workspace)
        : workspaceContribution.workspace
      currentWorkspaceDefinition = workspaceContribution.definition
      registries.workspaceContributions = workspaceContribution.registries
    }
    for (const item of capabilityContexts) syncCapabilityWorkspaceContext(item.context)
  }

  async function* resolve(): AsyncGenerator<ResolvedAgentCapabilities, ResolvedAgentCapabilities> {
    let preparationDeferred = false
    try {
      for (const capability of capabilities) {
        // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
        await validateCapabilityRuntimeRequirement(capability as AgentCapabilityDefinition, currentWorkspace, workspaceMode)
        const phases = invocationOptions.phases || defaultCapabilityRuntimePhases
        const metadataContext = {
          ...agentInvocationCallbackContextValues(invocationContext),
          ...runtimeContext,
          abortSignal: currentInput.abortSignal,
          executionBudget: invocationOptions.executionBudget,
          context: invocationContext,
          driver: { kind: driverKind },
          fs: currentWorkspace?.fs,
          invoker,
          runtimeContext: runtime,
          workspace: currentWorkspace,
          workspaceDefinition: currentWorkspaceDefinition,
          workspaceMaterializationPaths,
        }
        let capabilityContext: AgentCapabilityRuntimeContext<TRuntimeConfig, Name>
        const input: AgentCapabilityInputContext = {
          get: () => currentInput,
          messages: () => messages,
          set(value) {
            currentInput = normalizeRunInput(value)
            const inputMessages = getRunMessages(currentInput)
            messages = memoizeMessageAttachmentData(inputMessages)
            if (messages !== inputMessages) currentInput = withMessages(currentInput, messages)
          },
          setMessages(value) {
            messages = memoizeMessageAttachmentData(value)
            currentInput = withMessages(currentInput, messages)
          },
        }
        // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
        capabilityContext = {
          ...metadataContext,
          ...(invocationOptions.driver ? { agentDriver: invocationOptions.driver } : {}),
          ...(invocationOptions.definitionDriver ? { definitionDriver: invocationOptions.definitionDriver } : {}),
          capability,
          mode: capability.mode,
          input,
          invocation: { input, kind: invocationOptions.invocationKind || "run" },
          delivery: {
            effect(intent) {
              if (!intent || typeof intent !== "object" || typeof intent.kind !== "string" || !intent.kind.trim()) {
                throw agentDiagnostics.AGENT_R0334({ message: "[vitehub] delivery.effect() requires an effect intent with a non-empty kind." })
              }
              const next = [...registries.deliveryEffectIntents, intent]
              registries.deliveryEffectIntents = next
              invocationContext.set(channelDeliveryEffectsContextKey, next, { overwrite: true })
            },
            finishEffect(effect) {
              const effects = Array.isArray(effect) ? effect : [effect]
              if (typeof effect !== "function" && effects.some(effect => !effect || !isRuntimeRecord(effect) || typeof effect.kind !== "string" || !effect.kind.trim())) {
                throw agentDiagnostics.AGENT_R0335({ message: "[vitehub] delivery.finishEffect() requires an effect intent or resolver." })
              }
              const next = [...registries.finishDeliveryEffectProviders, effect]
              registries.finishDeliveryEffectProviders = next
              invocationContext.set(channelDeliveryFinishEffectsContextKey, next, { overwrite: true })
            },
          },
          model: {
            async resolve(model, options) {
              const resolver = model ?? (options?.source === "definition" && invocationOptions.definitionDriver
                ? invocationOptions.definitionModel
                : invocationOptions.model)
              if (resolver === undefined) {
                throw agentDiagnostics.AGENT_R0336({ message: `[vitehub] ${capability.id}() requires a model option or an agent model.` })
              }
              const resolverContext = {
                ...metadataContext,
                ...(options?.abortSignal ? { abortSignal: options.abortSignal } : {}),
                fs: currentWorkspace?.fs,
                runtimeConfig: runtime.runtimeConfig,
                workspace: currentWorkspace,
                workspaceDefinition: currentWorkspaceDefinition,
              }
              // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
              const resolved = await resolveRuntimeValue(resolver as never, resolverContext as never)
              // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
              return await materializeAgentModel(resolved as never, resolverContext)
            },
          },
          modelExecution: {
            instrument(instrumentation) {
              registries.modelExecutionInstrumentation.push(instrumentation)
            },
          },
          output: {
            extensions: createAgentExtensionReader(new Map()),
            final(renderer: AgentOutputRenderer, options?: { order?: "last" }) {
              // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
              const resolved = ((result: unknown, extensions = createAgentExtensionReader(new Map())) => renderer(result, {
                ...capabilityContext,
                output: {
                  ...capabilityContext.output,
                  extensions,
                },
              })) as ResolvedAgentOutputRenderer
              resolved.order = options?.order
              resolved.providerCount = registries.outputExtensionProviders.length
              registries.finalOutputRenderers.push(resolved)
            },
            provide(value) {
              registries.outputExtensionProviders.push({
                id: capability.id,
                resolve: typeof value === "function"
                  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
                  ? value as AgentOutputExtensionProvider
                  : () => value,
              })
            },
            render(renderer: AgentOutputRenderer) {
              // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
              const resolved = ((result: unknown, extensions = createAgentExtensionReader(new Map())) => renderer(result, {
                ...capabilityContext,
                output: {
                  ...capabilityContext.output,
                  extensions,
                },
              })) as ResolvedAgentOutputRenderer
              resolved.providerCount = registries.outputExtensionProviders.length
              registries.outputRenderers.push(resolved)
            },
          },
          providerTools: {
            add(tool) {
              registries.providerTools.push(tool)
              recordDriverContribution("provider tools", capability.id, [tool.name])
            },
          },
          finish: {
            provide(value) {
              addFinishExtensionProvider(capability.id, value)
            },
          },
          state: {
            require(name, options) {
              if (!registries.stateRequirements.some(requirement => requirement.name === name)) {
                registries.stateRequirements.push({ name, optional: options?.optional })
              }
            },
          },
          telemetry: {
            metadata(metadata) {
              if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
                throw agentDiagnostics.AGENT_R0337({ message: `[vitehub] Capability "${capability.id}" telemetry.metadata() requires a metadata object.` })
              }
              registries.telemetryMetadata.push({ capabilityId: capability.id, metadata })
            },
          },
          inspection: {
            async set(state) {
              await setAgentCapabilityInspection(invocationContext, capability.id, {
                label: capability.inspection?.label ?? capability.id,
                ...capability.inspection,
                state,
              })
            },
          },
          tools: {
            add(value) {
              if (!value) return
              addCapabilityTools(value, capability.id)
            },
            transform(transform) {
              toolTransforms.push(transform)
            },
          },
          workspace: currentWorkspace,
        } as AgentCapabilityRuntimeContext<TRuntimeConfig, Name>
        attachWorkspaceOverride(capabilityContext, (nextWorkspace: ReadonlyWorkspaceFacade<Name>) => {
          currentWorkspace = nextWorkspace
          syncCapabilityWorkspaceContext(capabilityContext)
        })
        if (inspection) {
          markCapabilityInspection(capabilityContext)
        }
        capabilityContexts.push({ capability, context: capabilityContext })
        if (capability.telemetry) {
          registries.telemetry.push({ capabilityId: capability.id, registration: capability.telemetry })
        }
        if (capability.finish) {
          addFinishExtensionProvider(
            capability.id,
            capability.finish,
            // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
            (capability as InternalAgentCapabilityDefinition<TRuntimeConfig, Name>)[eagerFinishExtensionSymbol],
          )
        }

        for (const [name, trigger] of Object.entries(capability.triggers || {})) {
          assertTriggerName(name, capability.id)
          // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
          const id = `${capability.id}.${name}` as const
          registries.triggers.push({
            capabilityId: capability.id,
            // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
            definition: trigger as never,
            id,
            input: trigger.input,
            invoke: input => trigger.invoke({
              ...runtimeContext,
              invoker,
              capability,
              trigger: {
                capabilityId: capability.id,
                id,
                name,
                source: "capability",
              },
            // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
            }, input as never),
            name,
            output: trigger.output,
            source: "capability",
          })
        }

        if (capability.close || options?.hooks?.["capability:close"] || options?.hooks?.["capability:close:after"]) {
          capabilityScope ??= new AgentCapabilityScope()
          await capabilityScope.add(async () => {
            await callHooks("capability:close", capabilityContext, options?.hooks)
            if (capability.close) await runCapabilityCallback(capability.id, "close", () => capability.close!(capabilityContext))
            await callHooks("capability:close:after", capabilityContext, options?.hooks)
          })
        }

        for (const phase of phases) {
          if (phase === "prepare" && invocationOptions.deferPreparation && !preparationDeferred
            && (capability.prepare || options?.hooks?.["capability:prepare"] || options?.hooks?.["capability:prepare:after"])) {
            preparationDeferred = true
            yield resolved()
          }
          await callHooks(`capability:${phase}`, capabilityContext, options?.hooks)
          const callback = capability[phase]
          const result = callback
            ? await runCapabilityCallback(capability.id, phase, () => callback.call(capability, capabilityContext))
            : undefined
          await callHooks(`capability:${phase}:after`, capabilityContext, options?.hooks)
          if (result instanceof Response) {
            return resolved(result)
          }
        }
      }
      if (invocationOptions.deferPreparation && !preparationDeferred) yield resolved()
      await resolveTools()
      return resolved()
    }
    catch (error) {
      if (capabilityScope) return await capabilityScope.failSetup(error)
      throw error
    }
  }

  async function resolveTools() {
    await applyWorkspaceContributions()
    for (const { capability, context } of capabilityContexts) {
      let cli: AgentCapabilityCliContribution<TRuntimeConfig, Name> | undefined
      if (capability.cli && resolveCapabilityCli && invocationOptions.resolveTools !== false) {
        cli = await resolveRuntimeValue(capability.cli, context)
        assertCapabilityCliContribution(capability.id, cli)
      }
      if (invocationOptions.resolveTools !== false && cli && resolveCapabilityCli) {
        const resolved = createCapabilityCliTool(capability, context, cli)
        if (isToolSet(resolved)) {
          if (tools?.[cli.name]) {
            throw agentDiagnostics.AGENT_R0338({ message: `[vitehub] Capability CLI "${cli.name}" conflicts with an existing Agent tool.` })
          }
          addCapabilityTools(resolved, capability.id)
        }
      }
      if (invocationOptions.resolveTools !== false && capability.tools) {
        // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
        const resolved = await resolveRuntimeValue(capability.tools as never, context) as unknown
        if (isToolSet(resolved)) {
          for (const name of Object.keys(resolved)) {
            if (tools?.[name]?.metadata?.vitehubCapabilityCli === true) {
              throw agentDiagnostics.AGENT_R0339({ message: `[vitehub] Capability tool "${name}" conflicts with an existing Capability CLI.` })
            }
          }
          addCapabilityTools(resolved, capability.id)
        }
      }
    }
  }

  function resolved(response?: Response): ResolvedAgentCapabilities {
    return {
      close: closeCapabilities,
      driverContributions,
      hasCloseCallbacks: Boolean(capabilityScope),
      input: currentInput,
      inputDataChanged,
      messages,
      setInputDataBaseline(input) {
        currentInput = input
        initialInputDataReference = currentInput.data
        initialInputData = trackInputData ? snapshotCapabilityData(currentInput.data) : undefined
      },
      response,
      registries,
      start,
      toolTransforms,
      tools,
      workspaceMaterializationPaths,
      workspace: currentWorkspace,
      workspaceDefinition: currentWorkspaceDefinition,
    }
  }

  const resolution = resolve()
  const first = await resolution.next()
  const capabilitiesResult = first.value
  if (!first.done) {
    capabilitiesResult.prepare = async (input) => {
      currentInput = input
      const continued = await resolution.next()
      return continued.value
    }
  }
  return capabilitiesResult
}

export async function resolveStaticCapabilityTools<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  options: AgentCapabilityOptions<TRuntimeConfig, Name> | undefined,
  runtime: ResolvedAgentRuntimeContext<TRuntimeConfig>,
  workspace?: ReadonlyWorkspaceFacade<Name>,
  workspaceMode: AgentCapabilityMode = "read",
): Promise<AgentToolSet | undefined> {
  const runtimeContext = toAgentCallbackContext(runtime)
  const invocationContext = createAgentInvocationContextStore()
  const invoker = createFallbackAgentInvoker(runtime.run)
  ensureAgentInvokerContext(invocationContext, invoker)
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  const capabilities = normalizeCapabilities(options?.capabilities as AgentCapabilityDefinition[] | undefined) as AgentCapabilityDefinition<TRuntimeConfig, Name>[]
  let tools: AgentToolSet | undefined

  for (const capability of capabilities) {
    // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
    await validateCapabilityRuntimeRequirement(capability as AgentCapabilityDefinition, workspace, workspaceMode)
    if (!capability.tools) continue
    const capabilityContext = {
      ...agentInvocationCallbackContextValues(invocationContext),
      ...runtimeContext,
      context: invocationContext,
      fs: workspace?.fs,
      invoker,
      mode: capability.mode,
      runtimeContext: runtime,
      workspace,
    }
    // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
    const resolved = await resolveRuntimeValue(capability.tools as never, capabilityContext as never) as unknown
    if (isToolSet(resolved)) tools = { ...tools, ...resolved }
  }

  return tools
}

function isToolSet(value: unknown): value is AgentToolSet {
  return typeof value === "object" && value !== null
}

async function validateCapabilityRuntimeRequirement<Name extends WorkspaceName>(
  capability: AgentCapabilityDefinition,
  workspace?: ReadonlyWorkspaceFacade<Name>,
  workspaceMode: AgentCapabilityMode = "read",
): Promise<void> {
  for (const requirement of capability.requires || []) {
    if (!requirement.workspace) continue
    if (requirement.workspace.required && !workspace) {
      throw agentDiagnostics.AGENT_R0340({ message: `[vitehub] ${capability.id}() requires an explicit workspace.` })
    }
    if (!workspace) continue
    if (requirement.workspace.mode === "write" && workspaceMode !== "write") {
      throw agentDiagnostics.AGENT_R0341({ message: `[vitehub] ${capability.id}() requires workspace.mode: "write".` })
    }
    for (const path of requirement.workspace.paths || []) {
      // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
      if (!await workspace.fs.exists(path as never)) {
        throw agentDiagnostics.AGENT_R0342({ message: `[vitehub] ${capability.id}() requires workspace path ${path}.` })
      }
    }
  }
}

function withMcpMetadata(metadata: unknown, source: NonNullable<AgentToolInspection["mcp"]>): Record<string, unknown> {
  const value = isRuntimeRecord(metadata) ? metadata : {}
  return copyToolMetadataWithOverrides(value, { mcpServer: source.server, originalName: source.name })
}

function withMcpToolProvenance(tool: AgentToolSet[string], source: NonNullable<AgentToolInspection["mcp"]>): AgentToolSet[string] {
  const definition = copyToolWithOverrides(tool, {})
  let metadataDescriptor: PropertyDescriptor | undefined
  for (let owner: object | null = definition; owner && !metadataDescriptor; owner = Object.getPrototypeOf(owner)) {
    metadataDescriptor = Object.getOwnPropertyDescriptor(owner, "metadata")
  }
  const descriptor = metadataDescriptor ?? { configurable: true, enumerable: true, writable: true }
  const attributedMetadata: PropertyDescriptor = "get" in descriptor || "set" in descriptor
    ? { ...descriptor, get(this: AgentToolSet[string]) { return withMcpMetadata(descriptor.get?.call(this), source) } }
    : { ...descriptor, value: withMcpMetadata(descriptor.value, source) }
  return Object.create(Object.getPrototypeOf(definition), {
    ...Object.getOwnPropertyDescriptors(definition),
    metadata: attributedMetadata,
  })
}

export async function applyCapabilityToolTransforms(
  tools: AgentToolSet | undefined,
  transforms: AgentToolTransform[] = [],
): Promise<{ tools: AgentToolSet | undefined, originalNames: Map<string, string> }> {
  let current = tools
  let originalNames = new Map(Object.keys(tools ?? {}).map(name => [name, name]))
  for (const transform of transforms) {
    // Each key needs its own identity, even when contributions share a definition.
    if (current) current = Object.fromEntries(Object.entries(current).map(([name, tool]) => [name, copyToolWithOverrides(tool, {})]))
    // Copy provenance before a transform can mutate the original tool objects.
    const previous = new Map(Object.entries(current ?? {}).map(([name, tool]) => [name, inspectMcpToolProvenance(tool)]))
    const localTools = new Set(Object.entries(current ?? {}).filter(([name]) => !previous.get(name)).map(([, tool]) => tool))
    const objectNames = new Map(Object.entries(current ?? {}).map(([name, tool]) => [tool, originalNames.get(name) ?? name]))
    const transformed = await transform(current)
    if (!transformed) {
      current = transformed
      originalNames = new Map()
      continue
    }
    const removesMcpTools = [...previous].some(([name, origin]) => origin && !Object.hasOwn(transformed, name))
    const unattributedNames = Object.entries(transformed)
      .filter(([name, tool]) => !previous.has(name) && !localTools.has(tool) && !inspectMcpToolProvenance(tool))
      .map(([name]) => name)
    if (removesMcpTools && unattributedNames.length) {
      throw agentDiagnostics.AGENT_R0923({ names: unattributedNames })
    }
    const transformedNames = new Map(Object.entries(transformed).map(([name, tool]) => {
      const mcp = inspectMcpToolProvenance(tool)
      const previousMcpName = mcp && [...previous].find(([, origin]) => origin?.server === mcp.server && origin.name === mcp.name)?.[0]
      return [name, objectNames.get(tool) ?? originalNames.get(previousMcpName ?? name) ?? name]
    }))
    current = Object.fromEntries(Object.entries(transformed).map(([name, tool]) => {
      const source = previous.get(name)
      if (!source || inspectMcpToolProvenance(tool)) return [name, tool]
      return [name, withMcpToolProvenance(tool, source)]
    }))
    originalNames = transformedNames
  }
  return { tools: current, originalNames }
}

const useCurrentRendererResult = Symbol("useCurrentRendererResult")

export async function applyOutputRenderers(
  result: unknown,
  renderers: ResolvedAgentOutputRenderer[] = [],
  providers: ResolvedAgentOutputExtensionProvider[] = [],
  values: Map<string, unknown> = new Map<string, unknown>(),
  providerResult: unknown = useCurrentRendererResult,
): Promise<unknown> {
  let current = result
  let rendered = false
  let providerIndex = 0
  // SAFETY: Each output extension provider stores only the value of its own Capability ID.
  const extensions = createAgentExtensionReader(values) as AgentOutputExtensions
  const delayedRenderers: Array<{ extensions: AgentOutputExtensions, renderer: ResolvedAgentOutputRenderer }> = []
  for (const renderer of renderers) {
    while (providerIndex < renderer.providerCount) {
      const provider = providers[providerIndex++]
      if (values.has(provider.id)) continue
      const value = await provider.resolve({
        extensions,
        result: providerResult === useCurrentRendererResult || rendered ? current : providerResult,
      })
      if (value !== undefined) values.set(provider.id, value)
    }
    if (renderer.order === "last") {
      delayedRenderers.push({
        extensions: createAgentExtensionReader(new Map(values)),
        renderer,
      })
      continue
    }
    current = await renderer(current, extensions)
    rendered = true
  }
  for (const delayed of delayedRenderers) {
    current = await delayed.renderer(current, delayed.extensions)
  }
  return current
}

function createAgentExtensionReader(values: Map<string, unknown>): AgentInvocationExtensions {
  return {
    entries() {
      return Array.from(values.entries())
    },
    get(capabilityId: string, key?: string): unknown {
      return readAgentExtension(values, capabilityId, key)
    },
    toJSON() {
      return Object.fromEntries(values.entries())
    },
  }
}

function readAgentExtension(values: Map<string, unknown>, capabilityId: string, key?: string): unknown {
  const value = values.get(capabilityId)
  if (key === undefined) return value
  if (typeof value !== "object" || value === null) return undefined
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  return (value as Record<string, unknown>)[key]
}

/** Each finish extension provider stores only the value of its own Capability ID, so `get` returns the declared type of that ID. */
function createAgentFinishExtensionReader(values: Map<string, unknown>): AgentFinishExtensions {
  function get<TKey extends keyof AgentFinishExtensionValues & string>(capabilityId: TKey): AgentFinishExtensionValues[TKey] | undefined
  function get<TKey extends keyof AgentFinishExtensionValues & string, TField extends keyof NonNullable<AgentFinishExtensionValues[TKey]> & string>(
    capabilityId: TKey,
    key: TField
  ): NonNullable<AgentFinishExtensionValues[TKey]>[TField] | undefined
  function get(capabilityId: string): unknown
  function get(capabilityId: string, key: string): unknown
  function get(capabilityId: string, key?: string): unknown {
    return readAgentExtension(values, capabilityId, key)
  }
  return { ...createAgentExtensionReader(values), get }
}

export async function createAgentInvocationExtensions(
  event: Omit<AgentFinishEvent, "extensions">,
  providers: ResolvedAgentFinishExtensionProvider[] = [],
): Promise<AgentFinishEvent["extensions"]> {
  const values = new Map<string, unknown>()
  const extensions = createAgentFinishExtensionReader(values)
  // SAFETY: Capability registration and resolution establish the asserted internal Capability contract.
  const finishEvent = { ...event, extensions } as AgentFinishEvent
  for (const provider of providers) {
    const value = await provider.resolve(finishEvent)
    if (value !== undefined) {
      values.set(provider.id, value)
    }
  }
  return extensions
}

export type CapabilityCleanupOutcome =
  | { completed?: boolean, failed: false }
  | { error: unknown, failed: true }

async function closeCapabilityStreamIterator(
  iterator: AsyncIterator<unknown>,
  completed: boolean,
  outcome: CapabilityCleanupOutcome,
  close: (outcome: CapabilityCleanupOutcome) => Promise<void>,
): Promise<void> {
  if (!completed) {
    let returnTask: Promise<IteratorResult<unknown>> | undefined
    try {
      returnTask = iterator.return?.()
    }
    catch (returnError) {
      returnTask = Promise.reject(returnError)
    }
    if (outcome.failed) void returnTask?.catch(() => {})
    else {
      try {
        await returnTask
      }
      catch (returnError) {
        try {
          await close({ error: returnError, failed: true })
        }
        catch (closeError) {
          throw new AggregateError([returnError, closeError], "[vitehub] Agent stream return failed and finish lifecycle also failed.")
        }
        throw returnError
      }
    }
  }
  await close(outcome.failed ? outcome : { completed, failed: false })
}

export function withCapabilityCleanup<T extends AsyncIterable<unknown>>(
  stream: T,
  close: (outcome: CapabilityCleanupOutcome) => Promise<void>,
  options: { abortSignal?: AbortSignal, cancelOnAbort?: (reason: unknown) => Promise<void> } = {},
): AsyncIterable<unknown> {
  const iterator = stream[Symbol.asyncIterator]()
  let cleanupTask: Promise<void> | undefined
  const cleanup = (completed: boolean, outcome: CapabilityCleanupOutcome, cancelReason?: unknown) => {
    options.abortSignal?.removeEventListener("abort", onAbort)
    cleanupTask ||= (async () => {
      if (!completed) {
        try {
          await options.cancelOnAbort?.(cancelReason)
        }
        catch {}
      }
      await closeCapabilityStreamIterator(iterator, completed, outcome, close)
    })()
    return cleanupTask
  }
  const onAbort = () => {
    const reason = options.abortSignal?.reason ?? new DOMException("[vitehub] Agent Invocation stream aborted.", "AbortError")
    void cleanup(false, { error: reason, failed: true }, reason).catch(() => {})
  }
  if (options.abortSignal?.aborted) onAbort()
  else options.abortSignal?.addEventListener("abort", onAbort, { once: true })
  return (async function* () {
    let completed = false
    let error: unknown
    let failed = false
    try {
      for (;;) {
        const result = await nextWithAbort(() => iterator.next(), options.abortSignal, "[vitehub] Agent Invocation stream aborted.")
        if (result.done) {
          completed = true
          break
        }
        const value = result.value
        if (isRuntimeRecord(value) && value.type === "error" && value.recoverable !== true) {
          failed = true
          error = value[agentStreamErrorSymbol] ?? (value.error instanceof Error ? value.error : new Error(String(value.error ?? "Unknown stream error")))
          yield value
          break
        }
        yield value
      }
    }
    catch (caught) {
      failed = true
      error = caught
      throw caught
    }
    finally {
      await cleanup(completed, failed ? { error, failed: true } : { failed: false })
    }
  })()
}

export function withResponseCleanup(
  response: Response,
  close: (outcome: CapabilityCleanupOutcome) => Promise<void>,
  options: { abortSignal?: AbortSignal, onChunk?: (chunk: Uint8Array) => void } = {},
): Response | Promise<Response> {
  if (!response.body) {
    return close({ completed: true, failed: false }).then(() => response)
  }
  const reader = response.body.getReader()
  let closed = false
  let wrappedController: ReadableStreamDefaultController<Uint8Array> | undefined
  async function closeOnce(outcome: CapabilityCleanupOutcome = { completed: true, failed: false }) {
    if (closed) return
    closed = true
    options.abortSignal?.removeEventListener("abort", onAbort)
    await close(outcome)
  }
  const onAbort = () => {
    const reason = options.abortSignal?.reason ?? new DOMException("[vitehub] Agent Invocation response aborted.", "AbortError")
    if (closed) return
    closed = true
    options.abortSignal?.removeEventListener("abort", onAbort)
    wrappedController?.error(reason)
    void (async () => {
      let outcome: CapabilityCleanupOutcome = { error: reason, failed: true }
      try {
        await reader.cancel(reason)
      }
      catch (error) {
        outcome = { error, failed: true }
      }
      await close(outcome)
    })().catch(() => {})
  }
  const wrapped = new Response(new ReadableStream({
    start(controller) {
      wrappedController = controller
    },
    async cancel(reason) {
      let cancelOutcome: CapabilityCleanupOutcome = reason === undefined ? { completed: false, failed: false } : { error: reason, failed: true }
      try {
        await reader.cancel(reason)
      }
      catch (error) {
        cancelOutcome = { error, failed: true }
        throw error
      }
      finally {
        await closeOnce(cancelOutcome)
      }
    },
    async pull(controller) {
      try {
        const result = await reader.read()
        if (result.done) {
          await closeOnce()
          controller.close()
          return
        }
        options.onChunk?.(result.value)
        controller.enqueue(result.value)
      }
      catch (error) {
        await closeOnce({ error, failed: true })
        throw error
      }
    },
  }), response)
  if (options.abortSignal?.aborted) onAbort()
  else options.abortSignal?.addEventListener("abort", onAbort, { once: true })
  Object.defineProperties(wrapped, {
    redirected: { configurable: true, enumerable: true, value: response.redirected },
    type: { configurable: true, enumerable: true, value: response.type },
    url: { configurable: true, enumerable: true, value: response.url },
  })
  return wrapped
}

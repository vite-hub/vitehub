/*
 * Lightweight Workspace Agent option, mode, auto-commit, registration, and instruction-binding helpers.
 * Owns: normalizing `defineAgent({ workspace })` options, computing Workspace names/modes/definitions/auto-commit
 * rules, tracking declared/registered owned Workspaces, and resolving colocated default instructions and bindings.
 * Invariants: stays free of Agent inspection metadata, file-tree rendering, instruction composition, and emulation
 * modules so `@vite-hub/agent` cold-starts without loading `workspace-agent.ts`.
 * Does not: inspect Agent metadata, materialize Workspace sources, or run Workspace Agents.
 */
import { getViteHubErrorShape } from "@vite-hub/runtime"
import { assertWorkspaceRules } from "@vite-hub/workspace/source-metadata"
import type {
  ReadonlyWorkspaceFacade,
  WorkspaceDefinition,
  WorkspaceMaterializeMode,
  WorkspaceName,
  WorkspaceRules,
} from "@vite-hub/workspace"
import {
  capabilityWorkspaceSources,
  normalizeCapabilities,
  normalizeMode,
} from "./capability-runtime.ts"
import { normalizeAgentDriver } from "./internal/agent-driver.ts"
import { isRuntimeRecord } from "./internal/runtime-type.ts"
import { withSourceSkills } from "./internal/source-skills.ts"
import { declaredAgentWorkspace, registeredWorkspaceAgentNames } from "./internal/workspace-agent-registration.ts"
import { agentDiagnostics } from "./runtime-diagnostics.ts"
import type {
  AgentAdapterInstructions,
  AgentCapabilitiesInput,
  AgentCapabilityDefinition,
  AgentCapabilityMode,
  AgentDefinition,
  AgentDriver,
  AgentDriverKind,
  AgentHostIdentity,
  AgentInvocationContextValues,
  AgentInvoker,
  AgentRuntimeConfig,
  AgentSettings,
  WorkspaceAgentWorkspaceConfig,
  WorkspaceAgentWorkspaceOptions,
} from "./types.ts"

const defaultWorkspaceName = "workspace"
export const colocatedAgentInstructionsPath = "instructions.md"
export const colocatedAgentInstructionsWorkspacePath = "AGENTS.md"
export const colocatedAgentInstructionsSourceKey = "__vitehubAgentInstructions"
export const projectSourceRootSymbol: unique symbol = Symbol.for("vitehub.agent.projectSourceRoot")

const workspaceDefinitionKeys = new Set([
  "bindings",
  "commit",
  "hooks",
  "loaders",
  "plugins",
  "rootDir",
  "rules",
  "runtime",
  "sourceRootDir",
  "sources",
  "store",
])
const workspaceReferenceKeys = new Set(["mode", "name"])
const workspaceMaterializeModes = new Set<unknown>(["build", "startup", "lazy", "none"] satisfies WorkspaceMaterializeMode[])

type NormalizedWorkspaceOptions = WorkspaceAgentWorkspaceOptions & { mode: AgentCapabilityMode }

interface NodeBuiltinModuleMap {
  "node:fs": typeof import("node:fs")
  "node:path": typeof import("node:path")
}

export function getNodeBuiltin<TKey extends keyof NodeBuiltinModuleMap>(name: TKey): NodeBuiltinModuleMap[TKey] | undefined
export function getNodeBuiltin(name: string): unknown
export function getNodeBuiltin(name: string): unknown {
  const hostProcess: unknown = Reflect.get(globalThis, "process")
  if (!isRuntimeRecord(hostProcess) || typeof hostProcess.getBuiltinModule !== "function") return undefined
  try {
    return hostProcess.getBuiltinModule(name)
  }
  catch {
    return undefined
  }
}

export function staticAgentCapabilities<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(capabilities: AgentCapabilitiesInput<TRuntimeConfig, Name> | undefined): AgentCapabilityDefinition<TRuntimeConfig, Name>[] {
  return Array.isArray(capabilities)
    // SAFETY: Workspace definition normalization establishes the asserted owned Workspace contract.
    ? normalizeCapabilities(capabilities) as AgentCapabilityDefinition<TRuntimeConfig, Name>[]
    : []
}

export type WorkspaceAgentOptions<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  _Name extends WorkspaceName = WorkspaceName,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
  TCapabilities extends AgentCapabilitiesInput<TRuntimeConfig, _Name, CALL_OPTIONS> | undefined = AgentCapabilitiesInput<TRuntimeConfig, _Name, CALL_OPTIONS> | undefined,
  TOutput = unknown,
  TDriver extends AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput> = AgentDriver<TRuntimeConfig, CALL_OPTIONS, TContextValues, TOutput>,
  TData = unknown,
  TIntercept = never,
  TDataInput = TData,
> = AgentSettings<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues, TCapabilities, TOutput, TDriver, TData, TIntercept, TDataInput> & {
  name?: string
  workspace: WorkspaceAgentWorkspaceConfig<_Name>
}

export type WorkspaceAgentDefinition<
  TRuntimeConfig extends AgentRuntimeConfig = AgentRuntimeConfig,
  Name extends WorkspaceName = WorkspaceName,
  CALL_OPTIONS = unknown,
  TInvokerProfile extends AgentInvoker = AgentInvoker,
  TContextValues extends object = AgentInvocationContextValues,
  TCapabilities extends AgentCapabilitiesInput<TRuntimeConfig, Name, CALL_OPTIONS> | undefined = AgentCapabilitiesInput<TRuntimeConfig, Name, CALL_OPTIONS> | undefined,
  TOutput = unknown,
  TDataInput = unknown,
  TData = unknown,
  TDriverOutput = TOutput,
  TInterceptOutput = TOutput,
> = AgentDefinition<TRuntimeConfig, CALL_OPTIONS, TInvokerProfile, TContextValues, TOutput, TDataInput, TDriverOutput, TData, TInterceptOutput> & WorkspaceAgentWorkspaceOptions & {
  __vitehubWorkspaceAgent: true
  __vitehubWorkspaceAgentOptions: WorkspaceAgentOptions<TRuntimeConfig, Name, CALL_OPTIONS, TInvokerProfile, TContextValues, TCapabilities, TOutput>
}

export interface WorkspaceAgentDefaults<Name extends WorkspaceName = WorkspaceName> {
  name?: string
  workspace?: Name
}

export function isWorkspaceReference(workspace: WorkspaceAgentWorkspaceConfig): workspace is { mode?: AgentCapabilityMode, name: string } {
  return typeof workspace === "object"
    && workspace !== null
    && Object.hasOwn(workspace, "name")
    && typeof workspace.name === "string"
}

export function normalizeWorkspaceOptions(workspace: WorkspaceAgentWorkspaceConfig): NormalizedWorkspaceOptions {
  if (isWorkspaceReference(workspace)) return { mode: normalizeMode(workspace.mode, "Workspace") }
  if (typeof workspace === "string") return { mode: "read" }
  return {
    ...workspace,
    mode: normalizeMode(workspace.mode, "Workspace"),
  }
}

function mergeWorkspaceCommitRules(rules: WorkspaceRules | undefined, commit: boolean | string): WorkspaceRules {
  const merged: WorkspaceRules = rules ? { ...rules } : {}
  if (!merged["**"]) merged["**"] = { commit, write: true }
  for (const [pattern, rule] of Object.entries(merged)) {
    if (rule.commit === undefined) merged[pattern] = { ...rule, commit }
  }
  return merged
}

export function workspaceDefinitionWithAutoCommitRules(definition: WorkspaceDefinition, commit: boolean | string | undefined): WorkspaceDefinition {
  if (commit !== true && typeof commit !== "string") return definition
  return { ...definition, rules: mergeWorkspaceCommitRules(definition.rules, commit) }
}

/** Reports whether an explicit Workspace `commit: false` leaves no commit to resolve. */
export function workspaceAutoCommitDisabled(definition: WorkspaceDefinition, commit: boolean | string | undefined): boolean {
  if (commit !== false) return false
  if (definition.commit === true || typeof definition.commit === "string") return false
  let rules: WorkspaceRules = {}
  for (const plugin of definition.plugins ?? []) rules = { ...rules, ...plugin?.rules }
  rules = { ...rules, ...definition.rules }
  return !Object.values(rules).some(rule => Boolean(rule?.commit))
}

function readWorkspaceAgentOptions(agent: unknown): WorkspaceAgentOptions | undefined {
  if (!isRuntimeRecord(agent)) return undefined
  const options = agent.__vitehubWorkspaceAgentOptions
  return isWorkspaceAgentOptions(options) ? options : undefined
}

export function workspaceAgentOwnsWorkspaceDefinition(agent: unknown): boolean {
  const workspace = readWorkspaceAgentOptions(agent)?.workspace
  return typeof workspace === "object"
    && workspace !== null
    && !isWorkspaceReference(workspace)
}

function readRegisteredWorkspaceAgentNames(agent: unknown): Set<string> | undefined {
  if (typeof agent !== "object" || agent === null) return undefined
  const value: unknown = Reflect.get(agent, registeredWorkspaceAgentNames)
  if (!(value instanceof Set)) return undefined
  // SAFETY: Only markWorkspaceAgentDefinitionRegistered() writes a Set<string> under registeredWorkspaceAgentNames.
  return value as Set<string>
}

export function markWorkspaceAgentDefinitionRegistered(agent: unknown, name: string): void {
  if (typeof agent !== "object" || agent === null) return
  const existing = readRegisteredWorkspaceAgentNames(agent)
  if (existing) {
    existing.add(name)
    return
  }
  const names = new Set<string>([name])
  Object.defineProperty(agent, registeredWorkspaceAgentNames, {
    configurable: true,
    value: names,
  })
}

/** Records whether the options of a `defineAgent()` call have a `workspace` value. A parent's value does not count. */
export function rememberDeclaredAgentWorkspace(agent: object, options: unknown): void {
  const workspace = isRuntimeRecord(options) ? options.workspace : undefined
  Object.defineProperty(agent, declaredAgentWorkspace, { configurable: true, value: workspace !== undefined && workspace !== null })
}

/**
 * Returns a discovered folder Agent that discovery found no `workspace` key for. The Agent fails here when it owns a
 * Workspace that a Capability, Channel, preset, parent, or configure callback added. An Agent whose `defineAgent()`
 * options have the key passes, also when discovery could not read the key.
 */
export function withDeclaredAgentWorkspace<Agent>(agent: Agent, name: string): Agent {
  if (workspaceAgentOwnsWorkspaceDefinition(agent) && Reflect.get(Object(agent), declaredAgentWorkspace) !== true) {
    throw agentDiagnostics.AGENT_R1037({ name })
  }
  return agent
}

export function markDiscoveredWorkspaceAgentDefinitionRegistered(
  agent: unknown,
  defaults: WorkspaceAgentDefaults = {},
): string | undefined {
  if (!workspaceAgentOwnsWorkspaceDefinition(agent)) return
  const options = readWorkspaceAgentOptions(agent)
  if (!options) return
  const name = workspaceNameFromOptions(options, defaults)
  markWorkspaceAgentDefinitionRegistered(agent, name)
  return name
}

export function workspaceAgentUsesRegisteredDefinition(agent: unknown, name: string): boolean {
  return Boolean(readRegisteredWorkspaceAgentNames(agent)?.has(name))
}

function assertWorkspaceReference(reference: { name: string }): void {
  if (!reference.name.trim()) {
    throw agentDiagnostics.AGENT_R0878({ message: "[vitehub] Workspace reference requires a non-empty string name." })
  }
  const unsupported = Object.keys(reference).filter(key => !workspaceReferenceKeys.has(key))
  if (unsupported.length) {
    throw agentDiagnostics.AGENT_R0879({ message: `[vitehub] Workspace reference does not support option${unsupported.length === 1 ? "" : "s"}: ${unsupported.join(", ")}.` })
  }
}

export function workspaceNameFromOptions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  options: WorkspaceAgentOptions<TRuntimeConfig, Name>,
  defaults: WorkspaceAgentDefaults<Name> = {},
  identity?: AgentHostIdentity,
): Name | string {
  if (typeof options.workspace === "string") return options.workspace
  if (isWorkspaceReference(options.workspace)) return options.workspace.name
  return options.name || identity?.workspace || identity?.name || defaults.workspace || defaults.name || defaultWorkspaceName
}

function declaresMaterialize(source: unknown): boolean {
  if (!isRuntimeRecord(source)) return false
  if (Object.hasOwn(source, "materialize") && source.materialize !== undefined) return true
  const mount = Object.hasOwn(source, "mount") ? source.mount : undefined
  if (isRuntimeRecord(mount) && Object.hasOwn(mount, "materialize") && mount.materialize !== undefined) return true
  return Object.hasOwn(source, "source") && declaresMaterialize(source.source)
}

function withDefaultMaterialize(workspace: NormalizedWorkspaceOptions, materialize: WorkspaceMaterializeMode | undefined): NormalizedWorkspaceOptions {
  if (materialize === undefined) return workspace
  if (!workspaceMaterializeModes.has(materialize)) {
    throw agentDiagnostics.AGENT_R0882({ message: `[vitehub] Workspace materialize must be one of: ${[...workspaceMaterializeModes].join(", ")}.` })
  }
  if (!workspace.sources) return workspace
  const sources: NonNullable<NormalizedWorkspaceOptions["sources"]> = {}
  for (const [key, source] of Object.entries(workspace.sources)) {
    sources[key] = declaresMaterialize(source) ? source : { source, materialize }
  }
  return { ...workspace, sources }
}

function assertWorkspaceDefinition(definition: Record<string, unknown>): void {
  if (!definition || typeof definition !== "object") {
    throw agentDiagnostics.AGENT_R0880({ message: "[vitehub] defineWorkspace requires a workspace definition." })
  }
  if ("name" in definition) {
    throw agentDiagnostics.AGENT_R0881({ message: "[vitehub] Workspace names are inferred from definition filenames." })
  }
  const unsupported = Object.keys(definition).filter(key => !workspaceDefinitionKeys.has(key))
  if (unsupported.length) {
    throw agentDiagnostics.AGENT_R0882({ message: `[vitehub] defineWorkspace does not support option${unsupported.length === 1 ? "" : "s"}: ${unsupported.join(", ")}.` })
  }
  // SAFETY: The key check above allows only Workspace Definition fields, and `rules` and `plugins` keep their declared types.
  const { plugins, rules } = definition as Pick<WorkspaceDefinition, "plugins" | "rules">
  assertWorkspaceRules(rules)
  for (const plugin of plugins ?? []) assertWorkspaceRules(plugin?.rules)
}

function withCapabilityWorkspaceSources(
  workspace: NormalizedWorkspaceOptions,
  capabilities: AgentCapabilityDefinition[] | undefined,
): NormalizedWorkspaceOptions {
  const contributed = capabilityWorkspaceSources(capabilities)
  if (!contributed) return workspace
  // SAFETY: The null-prototype map copies typed workspace sources and receives only typed capability sources below.
  const sources = Object.assign(Object.create(null), workspace.sources) as NonNullable<NormalizedWorkspaceOptions["sources"]>
  for (const [key, source] of Object.entries(contributed)) {
    if (sources[key] === source) continue
    if (Object.hasOwn(sources, key)) {
      throw agentDiagnostics.AGENT_R0883({ message: `[vitehub] Workspace source "${key}" is already defined.` })
    }
    sources[key] = source
  }
  return {
    ...workspace,
    sources,
  }
}

export function hasColocatedAgentInstructions(sourceRootDir: string | undefined): boolean {
  if (!sourceRootDir) return false
  const fs = getNodeBuiltin("node:fs")
  const path = getNodeBuiltin("node:path")
  if (!fs || !path) return false
  try {
    return fs.statSync(path.join(sourceRootDir, colocatedAgentInstructionsPath)).isFile()
  }
  catch {
    return false
  }
}

/** Whether a Source is the `instructions.md` build Source that `withColocatedAgentInstructions` derives, not one the author declared. */
export function isColocatedAgentInstructionsBuildSource(source: unknown): boolean {
  return isRuntimeRecord(source)
    && source.materialize === "build"
    && source.mount === ""
    && source.path === colocatedAgentInstructionsPath
    && source.workspacePath === colocatedAgentInstructionsWorkspacePath
    && source.content === undefined
}

function normalizeWorkspaceAgentDriver<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(options: WorkspaceAgentOptions<TRuntimeConfig, Name>) {
  // SAFETY: WorkspaceAgentOptions extends AgentSettings for the same TRuntimeConfig with an extra workspace field.
  return normalizeAgentDriver(options as AgentSettings<TRuntimeConfig>)
}

export function workspaceAgentDriverKind<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(options: WorkspaceAgentOptions<TRuntimeConfig, Name>): AgentDriverKind {
  return normalizeWorkspaceAgentDriver(options).kind
}

function providerDriverHasInstructions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(options: WorkspaceAgentOptions<TRuntimeConfig, Name>): boolean {
  if (options.driver === undefined) return false
  const driver = normalizeWorkspaceAgentDriver(options)
  return driver.kind === "provider" && driver.instructions !== undefined
}

function usesProviderDriver<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(options: WorkspaceAgentOptions<TRuntimeConfig, Name>): boolean {
  return options.driver !== undefined && workspaceAgentDriverKind(options) === "provider"
}

function withColocatedAgentInstructions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(workspace: NormalizedWorkspaceOptions, options: WorkspaceAgentOptions<TRuntimeConfig, Name>): NormalizedWorkspaceOptions {
  if (!hasColocatedAgentInstructions(workspace.sourceRootDir)) return workspace
  if (workspace.sources && colocatedAgentInstructionsSourceKey in workspace.sources) return workspace
  if (providerDriverHasInstructions(options)) return workspace
  return {
    ...workspace,
    sources: {
      [colocatedAgentInstructionsSourceKey]: {
        materialize: "build",
        mount: "",
        path: colocatedAgentInstructionsPath,
        workspacePath: colocatedAgentInstructionsWorkspacePath,
      },
      ...workspace.sources,
    },
  }
}

export function workspaceDefinitionFromOptions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  options: WorkspaceAgentOptions<TRuntimeConfig, Name>,
): WorkspaceAgentWorkspaceOptions {
  if (typeof options.workspace === "string") {
    return withCapabilityWorkspaceSources({ mode: "read" }, staticAgentCapabilities(options.capabilities))
  }
  if (isWorkspaceReference(options.workspace)) {
    assertWorkspaceReference(options.workspace)
    return withCapabilityWorkspaceSources(
      normalizeWorkspaceOptions(options.workspace),
      staticAgentCapabilities(options.capabilities),
    )
  }
  const normalized = normalizeWorkspaceOptions(options.workspace)
  const projectSourceRoot: unknown = Reflect.get(normalized, projectSourceRootSymbol)
  Reflect.deleteProperty(normalized, projectSourceRootSymbol)
  const { commit: _commit, materialize, ...workspace } = normalized
  const { mode: _mode, ...definition } = workspace
  assertWorkspaceDefinition(definition)
  const materialized = withDefaultMaterialize(workspace, materialize)
  const resolved = withCapabilityWorkspaceSources(
    materialized.sources && usesProviderDriver(options)
      ? { ...materialized, sources: withSourceSkills(materialized.sources) }
      : materialized,
    staticAgentCapabilities(options.capabilities),
  )
  return projectSourceRoot !== undefined && workspace.sourceRootDir === projectSourceRoot ? resolved : withColocatedAgentInstructions(resolved, options)
}

export function workspaceDefinitionWithNameFromOptions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  options: WorkspaceAgentOptions<TRuntimeConfig, Name>,
  defaults: WorkspaceAgentDefaults<Name> = {},
  identity?: AgentHostIdentity,
): WorkspaceDefinition {
  const { mode: _mode, ...definition } = workspaceDefinitionFromOptions(options)
  return {
    ...definition,
    name: workspaceNameFromOptions(options, defaults, identity),
  }
}

export function workspaceModeFromOptions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  options: WorkspaceAgentOptions<TRuntimeConfig, Name>,
): AgentCapabilityMode {
  return normalizeWorkspaceOptions(options.workspace).mode
}

export function isWorkspaceAgentOptions(value: unknown): value is WorkspaceAgentOptions {
  if (!isRuntimeRecord(value) || !("workspace" in value)) return false
  const workspace = value.workspace
  return typeof workspace === "string" || isRuntimeRecord(workspace)
}

export function modelDriverInstructions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  options: WorkspaceAgentOptions<TRuntimeConfig, Name>,
): AgentAdapterInstructions<TRuntimeConfig, Name> | undefined {
  const driver: unknown = options.driver
  if (isRuntimeRecord(driver) && "model" in driver) {
    // SAFETY: A model driver object carries instructions typed for this Workspace Agent's runtime config and Workspace name.
    return driver.instructions as AgentAdapterInstructions<TRuntimeConfig, Name> | undefined
  }
  return undefined
}

export function shouldUseColocatedAgentInstructions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(options: WorkspaceAgentOptions<TRuntimeConfig, Name>): boolean {
  return modelDriverInstructions(options) === undefined
    && workspaceAgentDriverKind(options) === "model"
}

export async function resolveWorkspaceInstructionBindings(
  definition: WorkspaceDefinition | undefined,
  workspace: ReadonlyWorkspaceFacade | undefined,
): Promise<Record<string, unknown> | undefined> {
  const bindings = definition?.bindings
  if (!bindings) return
  const resolved: Record<string, unknown> = {}
  const reads: Array<[string, string]> = []
  for (const [key, binding] of Object.entries(bindings)) {
    if (key === "sources") {
      throw agentDiagnostics.AGENT_R0885({ message: "[vitehub] Workspace instruction binding \"sources\" is reserved. Cover Sources with ::source blocks in Agent Driver Instructions." })
    }
    if (!/^[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)*$/.test(key)) {
      throw agentDiagnostics.AGENT_R0886({ message: `[vitehub] Workspace instruction binding "${key}" must be addressable as workspace.${key}.` })
    }
    if (binding === null || typeof binding === "string" || typeof binding === "number" || typeof binding === "boolean") {
      resolved[key] = binding
      continue
    }
    if (binding && typeof binding === "object" && typeof binding.path === "string") {
      if (!workspace) throw agentDiagnostics.AGENT_R0887({ message: `[vitehub] Workspace instruction binding "${key}" requires Workspace access.` })
      resolved[key] = undefined
      reads.push([key, binding.path])
      continue
    }
    throw agentDiagnostics.AGENT_R0888({ message: `[vitehub] Workspace instruction binding "${key}" must be a scalar value or { path }.` })
  }
  if (reads.length) {
    const contents = await Promise.all(reads.map(([, path]) => workspace!.fs.readFile(path)))
    for (let index = 0; index < reads.length; index++) {
      resolved[reads[index]![0]] = contents[index]
    }
  }
  return Object.keys(resolved).length ? resolved : undefined
}

export async function resolveWorkspaceAgentDefaultInstructions<
  TRuntimeConfig extends AgentRuntimeConfig,
  Name extends WorkspaceName,
>(
  options: WorkspaceAgentOptions<TRuntimeConfig, Name>,
  workspace: ReadonlyWorkspaceFacade<Name>,
): Promise<string | undefined> {
  if (!shouldUseColocatedAgentInstructions(options)) return undefined
  const definition = workspaceDefinitionFromOptions(options)
  if (!definition.sources || !(colocatedAgentInstructionsSourceKey in definition.sources)) return undefined
  const fs: ReadonlyWorkspaceFacade["fs"] = workspace.fs
  let content: string | undefined
  try {
    content = (await fs.readFile(colocatedAgentInstructionsWorkspacePath)).trim()
  }
  catch (error) {
    if (getViteHubErrorShape(error)?.code !== "WORKSPACE_NOT_FOUND") {
      console.warn("[vitehub] Could not read colocated Workspace Agent instructions.")
    }
    return undefined
  }
  if (!content) return undefined

  return content
}

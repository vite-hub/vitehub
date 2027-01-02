import { consoleState, markConsoleSuppliedInvocations, resolveConsoleInvocations, resolveConsoleSuppliedInvocations } from "../../internal.ts"
import { agentInvocationsDisabledKey, agentInvocationsFallbackKey, installAgentInvocationsOverride, resolveDefaultAgentInvocations } from "@vite-hub/agent/invocations/app"
import { installConsoleInvocations } from "./invocations.ts"
import * as v from "valibot"
import { externalAgentDriver, markDiscoveredAgentName } from "@vite-hub/agent/server/internal"

import type { AgentInput, AgentInvocations } from "@vite-hub/agent"
import type { RuntimeCapabilities } from "@vite-hub/runtime"
import { viteHubErrorDiagnostics } from "../../../error-diagnostics.ts"

export const consoleAgentsKey: unique symbol = Symbol.for("vitehub.console.agents")
export const consoleAgentDefinitionsKey: unique symbol = Symbol.for("vitehub.console.agent-definitions")
export const consoleInvokeEnabledKey: unique symbol = Symbol.for("vitehub.console.invoke-enabled")
export const consoleAgentCapabilitiesKey: unique symbol = Symbol.for("vitehub.console.agent-capabilities")

export type ConsoleAgentDefinitionEntry =
  | {
      definition: unknown
      fallbackName: string
    }
  | {
      fallbackName: string
      load: () => Promise<unknown>
    }

interface PendingConsoleAgentDefinitions {
  entries: readonly ConsoleAgentDefinitionEntry[]
  installation: ConsoleAgentDefinitionInstallation
  pending?: Promise<void>
}

const pendingAgentsKey: unique symbol = Symbol.for("vitehub.console.agents.pending")
// SAFETY: Only this module writes the pending lazy agent loader slot on the global object.
const pendingAgentsScope = globalThis as typeof globalThis & { [pendingAgentsKey]?: PendingConsoleAgentDefinitions }

/** The Agent capabilities of a Console invocation, or a loader that imports them on the first invocation. */
export type ConsoleAgentCapabilities = RuntimeCapabilities | (() => Promise<RuntimeCapabilities>)

export type ConsoleAgentDefinitionInstallation =
  | { capabilities?: ConsoleAgentCapabilities, invocations: AgentInvocations, projectRoot?: never }
  | { allowSeparateJournals?: boolean, capabilities?: ConsoleAgentCapabilities, invocations?: never, invoke?: boolean, projectRoot: string }

type ConsoleAgentInvocations = AgentInvocations & {
  [consoleAgentDefinitionsKey]?: ReadonlyMap<string, AgentInput>
  [consoleAgentsKey]?: readonly string[]
  [consoleAgentCapabilitiesKey]?: ConsoleAgentCapabilities
  [consoleInvokeEnabledKey]?: boolean
}

const consoleAssignedInvocations = new WeakMap<object, AgentInvocations>()
const functionSchema = v.function()
const recordSchema = v.record(v.string(), v.unknown())
const stringSchema = v.string()

type ResolvedConsoleAgentDefinition = {
  agent?: AgentInput
  fallbackName: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (Array.isArray(value)) return
  return v.is(recordSchema, value) ? value : undefined
}

function stringValue(value: unknown): string | undefined {
  const result = v.safeParse(stringSchema, value)
  return result.success ? result.output : undefined
}

const agentDefinitionSchema = v.custom<AgentInput>((value) => {
  const input = record(value)
  return Boolean(input && v.safeParse(functionSchema, input.resolve).success)
})

function resolveConsoleAgentDefinition(
  entry: { definition: unknown, fallbackName: string },
): ResolvedConsoleAgentDefinition {
  const { definition, fallbackName } = entry
  const module = record(definition)
  const defaultAgent = record(module?.default)
  const result = v.safeParse(agentDefinitionSchema, defaultAgent ?? module)
  const agent = result.success ? result.output : undefined
  return { agent, fallbackName }
}

function explicitAgentInvocations(agent: AgentInput | undefined): AgentInvocations | undefined {
  if (!agent || Reflect.get(agent, agentInvocationsFallbackKey) === true) return undefined
  const assigned = consoleAssignedInvocations.get(agent)
  const invocations = agent.invocations
  if (invocations === undefined || invocations === assigned) return undefined
  // SAFETY: Agent Definitions own this field; Console passes the discovered value only to the Agent invocation journal boundary that defined it.
  return invocations as AgentInvocations
}

function defaultAgentInvocations(agent: AgentInput | undefined): AgentInvocations | undefined {
  if (!agent || Reflect.get(agent, agentInvocationsFallbackKey) !== true || Reflect.get(agent, agentInvocationsDisabledKey) === true) return undefined
  return resolveDefaultAgentInvocations()
}

function resolveConsoleAgentInvocations(
  definitions: readonly ResolvedConsoleAgentDefinition[],
  installation: ConsoleAgentDefinitionInstallation,
): AgentInvocations {
  if (installation.invocations) {
    markConsoleSuppliedInvocations(installation.invocations)
    installAgentInvocationsOverride(resolveConsoleSuppliedInvocations)
    delete consoleState().invocationJournalError
    return installation.invocations
  }
  const configured = [...new Set(definitions.flatMap(({ agent }) => {
    const journal = explicitAgentInvocations(agent) ?? defaultAgentInvocations(agent)
    return journal ? [journal] : []
  }))]
  const journalError = configured.length > 1
    ? viteHubErrorDiagnostics.VITE_HUB_R0047({ message: "[vitehub] Console cannot inspect multiple Agent invocation journals. Configure one shared journal for the discovered Agent Definitions." })
    : undefined
  if (journalError && !installation.allowSeparateJournals) throw journalError
  consoleState().invocationJournalError = journalError
  return installConsoleInvocations(installation.projectRoot, journalError ? undefined : configured[0])
}

function asConsoleAgentInvocations(invocations: AgentInvocations): ConsoleAgentInvocations {
  // SAFETY: This intersection only attaches console-owned metadata to the Agent invocation journal.
  return invocations as ConsoleAgentInvocations
}

export function installConsoleAgents(
  agentNames: readonly string[],
  invocations: AgentInvocations,
): readonly string[] {
  const agents = [...new Set(agentNames.map(name => name.trim()).filter(Boolean))].sort()
  const consoleInvocations = asConsoleAgentInvocations(invocations)
  consoleInvocations[consoleAgentsKey] = agents
  return agents
}

function applyConsoleAgentDefinitions(
  entries: readonly { definition: unknown, fallbackName: string }[],
  installation: ConsoleAgentDefinitionInstallation,
): readonly string[] {
  const definitions = entries.map(resolveConsoleAgentDefinition)
  const invocations = resolveConsoleAgentInvocations(definitions, installation)
  const names = definitions.map(({ agent, fallbackName }) => {
    if (agent && Reflect.get(agent, agentInvocationsFallbackKey) !== true) {
      const assigned = consoleAssignedInvocations.get(agent)
      if (agent.invocations === undefined || agent.invocations === assigned) {
        agent.invocations = invocations
        consoleAssignedInvocations.set(agent, invocations)
      }
      else if (assigned) {
        consoleAssignedInvocations.delete(agent)
      }
    }
    if (agent?.name?.trim()) return agent.name
    if (agent) markDiscoveredAgentName(agent, fallbackName)
    return fallbackName
  })
  const installed = installConsoleAgents(names, invocations)
  const consoleInvocations = asConsoleAgentInvocations(invocations)
  if (installation.capabilities) consoleInvocations[consoleAgentCapabilitiesKey] = installation.capabilities
  else delete consoleInvocations[consoleAgentCapabilitiesKey]
  consoleInvocations[consoleAgentDefinitionsKey] = new Map(definitions.flatMap((definition, index) => {
    const name = names[index]
    return name && definition.agent ? [[name, definition.agent]] : []
  }))
  consoleInvocations[consoleInvokeEnabledKey] = "invoke" in installation && installation.invoke === true
  return installed
}

function isLazyAgentEntry(entry: ConsoleAgentDefinitionEntry): entry is { fallbackName: string, load: () => Promise<unknown> } {
  return "load" in entry && typeof entry.load === "function"
}

export function installConsoleAgentDefinitions(
  entries: readonly ConsoleAgentDefinitionEntry[],
  installation: ConsoleAgentDefinitionInstallation,
): readonly string[] {
  if (entries.some(isLazyAgentEntry)) {
    pendingAgentsScope[pendingAgentsKey] = { entries: [...entries], installation }
    return [...new Set(entries.map(entry => entry.fallbackName.trim()).filter(Boolean))].sort()
  }
  delete pendingAgentsScope[pendingAgentsKey]
  const eager = entries.map(entry => ({
    definition: isLazyAgentEntry(entry) ? undefined : entry.definition,
    fallbackName: entry.fallbackName,
  }))
  return applyConsoleAgentDefinitions(eager, installation)
}

/** Loads any lazy Agent Definition modules registered through `installConsoleAgentDefinitions()` once, retrying on failure. */
export async function loadConsoleAgents(): Promise<void> {
  while (true) {
    const state = pendingAgentsScope[pendingAgentsKey]
    if (!state) return
    await (state.pending ??= Promise.all(
      state.entries.map(async entry => ({
        definition: isLazyAgentEntry(entry) ? await entry.load() : entry.definition,
        fallbackName: entry.fallbackName,
      })),
    ).then((loaded) => {
      if (pendingAgentsScope[pendingAgentsKey] !== state) return
      applyConsoleAgentDefinitions(loaded, state.installation)
      if (pendingAgentsScope[pendingAgentsKey] === state) delete pendingAgentsScope[pendingAgentsKey]
    }).catch((error: unknown) => {
      if (pendingAgentsScope[pendingAgentsKey] === state) state.pending = undefined
      throw error
    }))
    if (pendingAgentsScope[pendingAgentsKey] !== state) return
  }
}

export async function getConsoleAgentCapabilities(): Promise<RuntimeCapabilities> {
  const invocations = resolveConsoleInvocations() as ConsoleAgentInvocations | undefined
  const capabilities = invocations?.[consoleAgentCapabilitiesKey]
  return typeof capabilities === "function" ? await capabilities() : capabilities ?? {}
}

export function getConsoleAgents(): readonly string[] {
  // SAFETY: The global journal registry may be absent; when present, installConsoleAgents owns this metadata field.
  return (resolveConsoleInvocations() as ConsoleAgentInvocations | undefined)?.[consoleAgentsKey] ?? []
}

export function getConsoleAgentDefinition(name: string, access: "invoke" | "inspect" | "journal" = "invoke"): AgentInput | undefined {
  // SAFETY: The global journal registry may be absent; installConsoleAgentDefinitions owns these metadata fields.
  const invocations = resolveConsoleInvocations() as ConsoleAgentInvocations | undefined
  if (access !== "inspect" && invocations?.[consoleInvokeEnabledKey] !== true) return undefined
  const agent = invocations?.[consoleAgentDefinitionsKey]?.get(name)
  return access === "invoke" && externalAgentDriver(agent) ? undefined : agent
}

export interface ConsoleAgentInvokerProfile {
  id: string
  label?: string
}

export function consoleAgentInvokerProfiles(agent: AgentInput): ConsoleAgentInvokerProfile[] {
  const invoker = record(agent.invoker)
  if (!invoker) return []
  const profiles = invoker.profiles
  if (!Array.isArray(profiles)) return []
  return profiles.flatMap((profile) => {
    const input = record(profile)
    const id = stringValue(input?.id)?.trim()
    if (!id) return []
    const label = stringValue(input?.label)?.trim()
    const resolved: ConsoleAgentInvokerProfile = { id }
    if (label) resolved.label = label
    return [resolved]
  })
}

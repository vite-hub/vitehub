/**
 * The Workspace definitions that an Agent owns: it merges an Agent's Workspace Sources into the registered definition,
 * keeps one definition per Agent and Workspace name, and registers it once.
 * This module does not open or write a Workspace.
 */
import { invariant } from "@vite-hub/internal/invariant"
import { isRuntimeObject } from "../internal/runtime-type.ts"
import { getViteHubErrorShape } from "@vite-hub/runtime"
import { agentDiagnostics } from "../runtime-diagnostics.ts"
import type { AgentCapabilityMode } from "../types.ts"
import type { WorkspaceDefinition } from "@vite-hub/workspace"

export async function resolveRegisteredAgentWorkspaceDefinition(name: string): Promise<WorkspaceDefinition | undefined> {
  try {
    return await (await import("@vite-hub/workspace/runtime")).resolveRegisteredWorkspaceDefinition(name)
  }
  catch (error) {
    if (getViteHubErrorShape(error)?.code === "WORKSPACE_NOT_FOUND") return undefined
    throw error
  }
}

function mergeWorkspaceSources(
  registered: WorkspaceDefinition["sources"] | undefined,
  configured: WorkspaceDefinition["sources"] | undefined,
): WorkspaceDefinition["sources"] | undefined {
  if (!registered && !configured) return undefined
  // SAFETY: The null-prototype map copies typed registered sources and receives only typed configured sources below.
  const sources = Object.assign(Object.create(null), registered) as NonNullable<WorkspaceDefinition["sources"]>
  for (const [key, source] of Object.entries(configured || {})) {
    if (Object.hasOwn(sources, key)) {
      throw agentDiagnostics.AGENT_R0431({ message: `[vitehub] Workspace source "${key}" is already defined.` })
    }
    sources[key] = source
  }
  return sources
}

function workspaceDefinitionWithMode(definition: WorkspaceDefinition): WorkspaceDefinition & { mode?: AgentCapabilityMode } {
  // SAFETY: Agent workspace options may carry an internal mode field alongside WorkspaceDefinition properties.
  return definition as WorkspaceDefinition & { mode?: AgentCapabilityMode }
}

export function mergeAgentWorkspaceDefinition(
  name: string,
  registered: WorkspaceDefinition | undefined,
  configured: WorkspaceDefinition | undefined,
): WorkspaceDefinition | undefined {
  if (!registered && !configured) return undefined
  if (!registered) return configured ? { ...configured, name } : undefined
  if (!configured) return { ...registered, name: registered.name || name }

  const { name: _configuredName, sources: configuredSources, ...configuredFields } = workspaceDefinitionWithMode(configured)
  const { mode: _mode, ...configuredDefinitionFields } = configuredFields
  if (!Object.keys(configuredDefinitionFields).length && !Object.keys(configuredSources || {}).length) {
    return registered
  }
  return {
    ...registered,
    ...configuredDefinitionFields,
    name: registered.name || name,
    sources: mergeWorkspaceSources(registered.sources, configuredSources),
  }
}

const ownedAgentWorkspaceDefinitions = new WeakMap<object, Map<string, WorkspaceDefinition>>()

export function resolveOwnedAgentWorkspaceDefinition(
  agent: unknown,
  name: string,
  configured: WorkspaceDefinition | undefined,
): WorkspaceDefinition | undefined {
  const resolved = configured ? { ...configured, name } : undefined
  if (typeof agent !== "object" || agent === null) return resolved
  const definitions = ownedAgentWorkspaceDefinitions.get(agent) || new Map<string, WorkspaceDefinition>()
  const existing = definitions.get(name)
  if (existing) return existing
  if (resolved) setOwnedAgentWorkspaceDefinition(agent, name, resolved)
  return resolved
}

function ownedAgentWorkspaceKey(agent: unknown): object {
  invariant(isRuntimeObject(agent), "every caller checks that the Workspace owner is an object first")
  return agent
}

export function setOwnedAgentWorkspaceDefinition(agent: unknown, name: string, definition: WorkspaceDefinition): void {
  const owner = ownedAgentWorkspaceKey(agent)
  const definitions = ownedAgentWorkspaceDefinitions.get(owner) || new Map<string, WorkspaceDefinition>()
  definitions.set(name, definition)
  ownedAgentWorkspaceDefinitions.set(owner, definitions)
}

export function hasWorkspaceDefinitionOverlay(definition: WorkspaceDefinition | undefined): boolean {
  if (!definition) return false
  const { name: _name, sources, mode: _mode, ...fields } = workspaceDefinitionWithMode(definition)
  return Object.keys(fields).length > 0 || Object.keys(sources || {}).length > 0
}

export async function registerResolvedAgentWorkspaceDefinition(name: string, definition: WorkspaceDefinition | undefined): Promise<WorkspaceDefinition | undefined> {
  if (!definition) return
  const { name: _name, ...workspace } = definition
  const { registerWorkspace } = await import("@vite-hub/workspace/runtime")
  return registerWorkspace(name, workspace)
}

const ownedAgentWorkspaceRegistrations = new WeakMap<object, Map<string, Promise<WorkspaceDefinition | undefined>>>()

export async function awaitOwnedAgentWorkspaceRegistration(agent: unknown, name: string): Promise<void> {
  await ownedAgentWorkspaceRegistrations.get(ownedAgentWorkspaceKey(agent))?.get(name)
}

export async function registerOwnedAgentWorkspaceDefinition(
  agent: unknown,
  name: string,
  definition: WorkspaceDefinition,
): Promise<WorkspaceDefinition | undefined> {
  const owner = ownedAgentWorkspaceKey(agent)
  const registrations = ownedAgentWorkspaceRegistrations.get(owner) || new Map<string, Promise<WorkspaceDefinition | undefined>>()
  let registration = registrations.get(name)
  if (!registration) {
    registration = registerResolvedAgentWorkspaceDefinition(name, definition).then((registered) => {
      if (registered) setOwnedAgentWorkspaceDefinition(agent, name, registered)
      return registered
    })
    registrations.set(name, registration)
    ownedAgentWorkspaceRegistrations.set(owner, registrations)
    void registration.catch(() => {
      if (registrations.get(name) === registration) registrations.delete(name)
    })
  }
  return await registration
}

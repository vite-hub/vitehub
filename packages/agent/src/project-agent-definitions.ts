/**
 * The project catalog contains only Agents selected for this build.
 * Direct imports also check excluded files so they cannot run on another host.
 */
import { join } from "node:path"

import { agentImplementationChain } from "@vite-hub/internal/build/colocated-agent-files"
import { resolveBuildRunner } from "@vite-hub/internal/deployment"

import { agentDiagnostics } from "./agent-diagnostics.ts"
import { discoverAgentDefinitions, discoverAllAgentDefinitions, selectRunnerAgents } from "./discovery.ts"

import type { DiscoveredAgentDefinition } from "./types.ts"

function placementIndex(root: string, serverDirs: string[]) {
  const all = [
    ...discoverAllAgentDefinitions({ mode: "vite-suffix", rootDir: root }),
    ...discoverAllAgentDefinitions({ mode: "server-agents", scanDirs: serverDirs }),
  ]
  const selected = new Map(selectRunnerAgents(all).map(definition => [definition.handler, definition]))
  return agentImportBindings(all, selected)
}

export type AgentImportBindings = Map<string, DiscoveredAgentDefinition | undefined>

export function agentImportBindings(all: DiscoveredAgentDefinition[], selected: Map<string, DiscoveredAgentDefinition> = new Map(all.map(definition => [definition.handler, definition]))): Map<string, AgentImportBindings> {
  const imports = new Map<string, AgentImportBindings>()
  for (const { handler } of all) {
    for (const [path, name] of agentImplementationChain(handler)) {
      const file = path.replaceAll("\\", "/")
      const bindings = imports.get(file) ?? new Map<string, DiscoveredAgentDefinition | undefined>()
      bindings.set(name, selected.get(handler))
      imports.set(file, bindings)
    }
  }
  return imports
}

export function createAgentImportResolver(): (file: string, root: string, serverDirs: string[]) => AgentImportBindings | undefined {
  const indexes = new Map<string, ReturnType<typeof placementIndex>>()
  return (file, root, serverDirs) => {
    const runner = resolveBuildRunner()
    const key = JSON.stringify([root, serverDirs, runner])
    let index = indexes.get(key)
    if (!index) {
      index = placementIndex(root, serverDirs)
      indexes.set(key, index)
    }
    const definition = index.get(file)
    if (definition && ![...definition.values()].some(Boolean)) throw agentDiagnostics.AGENT_RUNNER_MISMATCH({ file, runner })
    return definition
  }
}

/** Check direct imports even when a Schedule runs without the Agent plugin. */
export function createRunnerAgentImportCheck(root: string, serverDirs: string[] = [join(root, "server")]): (file: string) => void {
  const lookup = createAgentImportResolver()
  return (file) => {
    const bindings = lookup(file, root, serverDirs)
    if (bindings && [...bindings.values()].every(definition => definition?.runner)) throw agentDiagnostics.AGENT_RUNNER_MISMATCH({ file, runner: undefined })
  }
}

export function discoverProjectAgentDefinitions(root: string, serverDirs: string[] = [join(root, "server")]): DiscoveredAgentDefinition[] {
  const definitions = [
    ...discoverAgentDefinitions({ mode: "vite-suffix", rootDir: root }),
    ...discoverAgentDefinitions({ mode: "server-agents", scanDirs: serverDirs }),
  ]
  const unique = new Map<string, DiscoveredAgentDefinition>()
  for (const definition of definitions) {
    const existing = unique.get(definition.name)
    if (existing && existing.handler !== definition.handler) {
      throw agentDiagnostics.AGENT_B0002({ message: `[vitehub] Duplicate Agent name "${definition.name}" in ${existing.handler} and ${definition.handler}. Give each Agent a unique name.` })
    }
    unique.set(definition.name, definition)
  }
  return [...unique.values()]
}

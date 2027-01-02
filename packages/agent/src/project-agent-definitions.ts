/**
 * The project catalog contains only Agents selected for this build.
 * Direct imports also check excluded files so they cannot run on another host.
 */
import { join } from "node:path"

import { resolveBuildRunner } from "@vite-hub/internal/deployment"

import { agentDiagnostics } from "./agent-diagnostics.ts"
import { agentImplementationFiles, discoverAgentDefinitions, discoverAllAgentDefinitions, selectRunnerAgents } from "./discovery.ts"

import type { DiscoveredAgentDefinition } from "./types.ts"

function placementIndex(root: string, serverDirs: string[]) {
  const all = [
    ...discoverAllAgentDefinitions({ mode: "vite-suffix", rootDir: root }),
    ...discoverAllAgentDefinitions({ mode: "server-agents", scanDirs: serverDirs }),
  ]
  const selected = new Map(selectRunnerAgents(all).map(definition => [definition.handler, definition]))
  const imports = new Map<string, DiscoveredAgentDefinition | null>()
  for (const { handler } of all) {
    const definition = selected.get(handler)
    if (definition && !definition.runner) {
      imports.set(handler.replace(/\\/g, "/"), definition)
      continue
    }
    for (const path of agentImplementationFiles(handler)) imports.set(path.replace(/\\/g, "/"), definition ?? null)
  }
  return imports
}

export function createAgentImportResolver(): (file: string, root: string, serverDirs: string[]) => DiscoveredAgentDefinition | undefined {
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
    if (definition === null) throw agentDiagnostics.AGENT_RUNNER_MISMATCH({ file, runner })
    return definition
  }
}

/** Check direct imports even when a Schedule runs without the Agent plugin. */
export function createRunnerAgentImportCheck(root: string, serverDirs: string[] = [join(root, "server")]): (file: string) => void {
  const lookup = createAgentImportResolver()
  return (file) => {
    if (lookup(file, root, serverDirs)?.runner) throw agentDiagnostics.AGENT_RUNNER_MISMATCH({ file, runner: undefined })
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

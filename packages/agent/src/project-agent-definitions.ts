/**
 * The project catalog contains only Agents selected for this build.
 * Direct imports also check excluded files so they cannot run on another host.
 */
import { join } from "node:path"

import { resolveBuildRunner } from "@vite-hub/internal/deployment"

import { agentDiagnostics } from "./agent-diagnostics.ts"
import { discoverAgentDefinitions, discoverAllAgentDefinitions } from "./discovery.ts"

import type { DiscoveredAgentDefinition } from "./types.ts"

/** Check direct imports even when a Schedule runs without the Agent plugin. */
export function assertRunnerAgentImport(file: string, root: string, serverDirs: string[] = [join(root, "server")]): void {
  const definition = agentDefinitionForTransform(file, root, serverDirs)
  if (definition?.runner) throw agentDiagnostics.AGENT_RUNNER_MISMATCH({ file, runner: undefined })
}

export function agentDefinitionForTransform(file: string, root: string, serverDirs: string[]): DiscoveredAgentDefinition | undefined {
  const matches = (definition: DiscoveredAgentDefinition) => definition.handler.replace(/\\/g, "/") === file
  const definition = discoverProjectAgentDefinitions(root, serverDirs).find(matches)
  const runner = resolveBuildRunner()
  if (!definition && runner && (
    discoverAllAgentDefinitions({ mode: "vite-suffix", rootDir: root }).some(matches)
    || discoverAllAgentDefinitions({ mode: "server-agents", scanDirs: serverDirs }).some(matches)
  )) throw agentDiagnostics.AGENT_RUNNER_MISMATCH({ file, runner })
  return definition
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

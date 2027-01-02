/**
 * The project catalog contains only Agents selected for this build.
 * Direct imports also check excluded files so they cannot run on another host.
 */
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { agentExportTargets, agentImplementationChain } from "@vite-hub/internal/build/colocated-agent-files"
import { exportNames, scanModuleText, walk } from "@vite-hub/internal/build/scan-module"
import { resolveBuildRunner } from "@vite-hub/internal/deployment"

import { agentDiagnostics } from "./agent-diagnostics.ts"
import { discoverAgentDefinitions, discoverAllAgentDefinitions, selectRunnerAgents } from "./discovery.ts"

import type { DiscoveredAgentDefinition } from "./types.ts"

function hasOtherExports(file: string, bindings: AgentImportBindings) {
  return exportNames(readFileSync(file, "utf8"), file).some(name => !bindings.has(name))
}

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
    if (definition && ![...definition.values()].some(Boolean) && !hasOtherExports(file, definition)) throw agentDiagnostics.AGENT_RUNNER_MISMATCH({ file, runner })
    return definition
  }
}

/** Only independent Agent declarations can share a file across hosts. */
export function excludedAgentDeclarations(code: string, file: string, bindings: AgentImportBindings): { start: number, end: number, replacement?: string }[] {
  const excluded = new Set([...bindings].filter(([, item]) => !item || item.runner).map(([name]) => name))
  if (!excluded.size) return []
  const removed = new Set(excluded)
  const ranges: { start: number, end: number, replacement?: string }[] = []
  const { program } = scanModuleText(code, file)
  for (const statement of program.body) {
    if (statement.type === "EmptyStatement") continue
    if (statement.type === "ExportAllDeclaration" && !statement.exported) {
      const names = [...bindings.keys()].filter(name => agentExportTargets(file, code, name)[0]?.starSource === statement.source.value)
      for (const name of names) excluded.delete(name)
      if (names.length && names.every(name => !bindings.get(name))) {
        const target = agentExportTargets(file, code, names[0]!)[0]
        if (target && !hasOtherExports(target.file, bindings)) ranges.push({ start: statement.start, end: statement.end })
      }
      continue
    }
    if (statement.type === "ExportNamedDeclaration" && statement.source) {
      const keep = statement.specifiers.filter(item => item.exported.type !== "Identifier" || !excluded.delete(item.exported.name))
      if (keep.length !== statement.specifiers.length) {
        const replacement = keep.length ? `export { ${keep.map(item => code.slice(item.start, item.end)).join(", ")} } from ${JSON.stringify(statement.source.value)};` : ""
        ranges.push({ start: statement.start, end: statement.end, replacement })
      }
      continue
    }
    if (statement.type === "ImportDeclaration" && (statement.importKind === "type" || ["vite-hub/agent", "@vite-hub/agent"].includes(statement.source.value))) continue
    const declaration = statement.type === "ExportNamedDeclaration" && statement.declaration
    if (declaration && declaration.type === "VariableDeclaration" && declaration.declarations.length === 1) {
      const variable = declaration.declarations[0]!
      if (variable.id.type === "Identifier") {
        if (excluded.delete(variable.id.name)) ranges.push({ start: statement.start, end: statement.end })
        continue
      }
    }
    if (declaration && declaration.type === "FunctionDeclaration") continue
    if (statement.type === "ExportDefaultDeclaration" && bindings.has("default")) {
      if (excluded.delete("default")) ranges.push({ start: statement.start, end: statement.end })
      continue
    }
    throw agentDiagnostics.AGENT_RUNNER_SHARED_MODULE({ file })
  }
  if (excluded.size) throw agentDiagnostics.AGENT_RUNNER_SHARED_MODULE({ file })
  for (const statement of program.body) {
    if (ranges.some(range => range.start === statement.start)) continue
    walk(statement, (node, parent) => {
      if (node.type !== "Identifier" || !removed.has(node.name)) return
      if (parent?.type === "MemberExpression" && !parent.computed && parent.property === node) return
      if (parent?.type === "Property" && !parent.computed && !parent.shorthand && parent.key === node) return
      throw agentDiagnostics.AGENT_RUNNER_SHARED_MODULE({ file })
    })
  }
  return ranges
}

/** Check direct imports even when a Schedule runs without the Agent plugin. */
export function createRunnerAgentImportCheck(root: string, serverDirs: string[] = [join(root, "server")]): (file: string) => string | undefined {
  const lookup = createAgentImportResolver()
  return (file) => {
    const bindings = lookup(file, root, serverDirs)
    if (!bindings || ![...bindings.values()].some(item => !item || item.runner)) return
    if ([...bindings.values()].every(item => !item || item.runner) && !hasOtherExports(file, bindings)) throw agentDiagnostics.AGENT_RUNNER_MISMATCH({ file, runner: resolveBuildRunner() })
    let code = readFileSync(file, "utf8")
    for (const { start, end, replacement = "" } of excludedAgentDeclarations(code, file, bindings).reverse()) code = code.slice(0, start) + replacement + code.slice(end)
    return code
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

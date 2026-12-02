import { readFileSync } from "node:fs"
import { isAbsolute } from "node:path"

import { relativeDefinitionFile } from "@vite-hub/internal/inspect"

import { collectWorkspaceContributions } from "./build/contributions.ts"
import { contributedWorkspaceSource, discoverViteWorkspaceDefinitions } from "./build/discovery.ts"

import type { Expression, ScannedModule } from "@vite-hub/internal/build/scan-module"
import type { ViteHubConsoleSectionContribution } from "@vite-hub/internal/console"
import type { ViteHubDefinitionSummary } from "@vite-hub/internal/inspect"
import type { DiscoveredWorkspaceDefinition } from "./build/discovery.ts"

export interface WorkspaceInspectionOptions {
  /** Vite plugins that can contribute Workspace Definitions through `vitehub.workspaces`. */
  plugins?: readonly unknown[]
  projectRoot: string
  rootDir: string
  serverDirs?: string[]
  serverRootDir: string
}

function workspaceDefinitionKind(definition: DiscoveredWorkspaceDefinition): string {
  if (definition.source === "server-agent-workspaces") return "Agent workspace"
  if (definition.source === contributedWorkspaceSource) return "Contributed Workspace Definition"
  return "Workspace Definition"
}

function namedWorkspaceExport(module: ScannedModule, name: string): Expression | undefined {
  for (const statement of module.program.body) {
    if (statement.type !== "ExportNamedDeclaration") continue
    const declaration = statement.declaration
    if (declaration?.type !== "VariableDeclaration" || declaration.kind !== "const") continue
    for (const binding of declaration.declarations) {
      if (binding.id.type === "Identifier" && binding.id.name === name) return binding.init ?? undefined
    }
  }
}

async function declaredSources(file: string, exportName = "default"): Promise<string | undefined> {
  if (!isAbsolute(file)) return
  let source: string
  try {
    source = readFileSync(file, "utf8")
  }
  catch {
    return
  }
  const { argumentExpression, defaultExportExpression, objectProperties, scanModule, unwrapExpression } = await import("@vite-hub/internal/build/scan-module")
  const module = scanModule(source, file)
  if (module.errors.length) return
  const exported = exportName === "default" ? defaultExportExpression(module) : namedWorkspaceExport(module, exportName)
  const call = exported && unwrapExpression(exported)
  if (call?.type !== "CallExpression" || call.callee.type !== "Identifier" || call.callee.name !== "defineWorkspace") return
  const options = argumentExpression(call.arguments[0])
  if (options?.type !== "ObjectExpression") return "set at runtime"
  const property = objectProperties(options).findLast(({ key }) => key === "sources" || key === undefined)
  if (!property) return
  if (property.key === undefined || property.value?.type !== "ObjectExpression") return "set at runtime"

  const names = new Map<string, string>()
  for (const { key, value } of objectProperties(property.value)) {
    if (key === undefined) return "set at runtime"
    const loader = value?.type === "CallExpression" && value.callee.type === "Identifier" ? value.callee.name : undefined
    names.set(key, loader ? `${key} (${loader})` : key)
  }
  return names.size ? [...names.values()].join(", ") : "none"
}

async function sourcesField(definition: DiscoveredWorkspaceDefinition) {
  const value = await declaredSources(definition.handler, definition.export)
  return value ? [{ label: "Sources", value }] : []
}

/** Lists Workspace Definitions, Agent workspaces, and contributed Workspaces as serializable inspection summaries. */
export async function inspectWorkspaceDefinitions(options: WorkspaceInspectionOptions): Promise<ViteHubDefinitionSummary[]> {
  const contributions = await collectWorkspaceContributions(options.plugins, {
    plugins: options.plugins,
    projectRoot: options.projectRoot,
    root: options.rootDir,
    serverDirs: options.serverDirs,
  })
  const definitions = discoverViteWorkspaceDefinitions(options.rootDir, {
    contributions,
    serverDirs: options.serverDirs,
    serverRootDir: options.serverRootDir,
  })
  return Promise.all(definitions.map(async definition => ({
    fields: [
      { label: "Kind", value: workspaceDefinitionKind(definition) },
      ...(definition.contributor ? [{ label: "Contributed by", value: definition.contributor }] : []),
      ...(definition.export ? [{ label: "Export", value: definition.export }] : []),
      ...(definition.reason ? [{ label: "Reason", value: definition.reason }] : []),
      ...(definition.sourceRootDir
        ? [{ label: "Source root", value: relativeDefinitionFile(options.projectRoot, definition.sourceRootDir) || "." }]
        : []),
      ...await sourcesField(definition),
    ],
    file: isAbsolute(definition.handler) ? relativeDefinitionFile(options.projectRoot, definition.handler) : definition.handler,
    name: definition.name,
    source: definition.source || "workspace",
  })))
}

/** Console section that lists discovered Workspace Definitions. `vitehub inspect definitions` reads the same data. */
export const workspaceConsoleSection: ViteHubConsoleSectionContribution<WorkspaceInspectionOptions> = {
  description: "Inspect discovered Workspace Definitions and their source roots.",
  icon: "i-vitehub-workspace",
  id: "workspaces",
  label: "Workspaces",
  read: inspectWorkspaceDefinitions,
  view: {
    kind: "definition-catalog",
    notice: "Workspace files, Sources, collections, sync state, and processes are not opened or initialized by this build-time catalog.",
  },
}

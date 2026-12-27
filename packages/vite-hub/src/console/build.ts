import { stat } from "node:fs/promises"

import { describeViteHubConsoleSection, readViteHubConsoleSection } from "@vite-hub/internal/console"
import { flattenPluginOptions } from "@vite-hub/internal/contributions"
import { collectOperationContributions, createOperationRegistry } from "@vite-hub/internal/operations"
import { loadOperationContributions } from "@vite-hub/internal/operations-vite"
import { assertConsoleSectionOperations, collectOperationConsoleSections } from "@vite-hub/internal/operation-console-sections"

import { requireOptionalOwner } from "../internal/optional-owners.ts"
import { ownerModules } from "../internal/owner-modules.ts"
import { builtinConsoleOperationStubs } from "./builtin-operations-manifest.ts"
import { consoleContributedSections, consoleDocumentEditorSectionIds, discoverConsoleEntrySections } from "./contributions.ts"
import { buildConsoleApps } from "./local-apps.ts"
import { buildConsoleViewer } from "./component-build.ts"
import { isReservedConsoleSectionId } from "./plugin-sections.ts"
import { insertConsoleSection } from "./runtime/sections.ts"
import { servedSkillsConsoleSection } from "../skills/console.ts"
import { findServedSkillsEntry } from "../skills/vite.ts"

import type { DBVitePlugin } from "@vite-hub/database/vite"
import type { ViteHubDefinitionSummary } from "@vite-hub/internal/inspect"
import type { CollectedConsoleSection } from "@vite-hub/internal/operation-console-sections"
import type { CollectedOperationContribution } from "@vite-hub/internal/operations"
import type { OperationModuleResolution } from "@vite-hub/internal/operations-vite"
import type { ConsoleSectionDiscoveryContext } from "./contributions.ts"
import type { ConsoleContributedSection, ConsoleSectionContent, ConsoleViewerBundle } from "./runtime/definitions.ts"
import type { ConsoleSectionId } from "./runtime/sections.ts"

export type ConsoleAgentEntry = { handler: string; name: string }
type ConsoleScheduleEntry = { handler: string; name: string }

type DatabaseDiscovery = ConsoleSectionDiscoveryContext & { databaseDiscoveryRoot?: string, databaseImplicitDefault?: boolean }

export async function consoleDatabaseDefinitions(options: DatabaseDiscovery): Promise<ViteHubDefinitionSummary[]> {
  const owner = requireOptionalOwner(ownerModules.databaseVite, "database")
  const plugins = await flattenPluginOptions(options.plugins)
  const plugin = plugins.find((plugin): plugin is DBVitePlugin => Reflect.get(plugin, "name") === owner.DB_VITE_PLUGIN_NAME)
  const scope = plugin?.api.getDiscoveryScope(options.discoveryRoot)
  return owner.inspectDatabaseDefinitions({
    appDiscovery: { projectRoot: options.projectRoot, serverDirs: options.serverDirs },
    implicitDefault: options.databaseImplicitDefault,
    options: scope?.database,
    plugins,
    projectRoot: options.projectRoot,
    rootDir: scope?.rootDir ?? options.databaseDiscoveryRoot ?? options.discoveryRoot,
    serverDirs: scope?.serverDirs ?? (options.databaseDiscoveryRoot ? undefined : options.serverDirs),
    viteRoot: options.discoveryRoot,
  })
}

export function hasEventsDatabase(names: readonly string[]): boolean {
  return names.length > 0 && requireOptionalOwner(ownerModules.databaseVite, "database").resolveDefaultDatabase(names).status === "resolved"
}

export interface ConsoleBuildCatalog {
  agents: readonly ConsoleAgentEntry[]
  manualSchedules?: readonly ConsoleScheduleEntry[]
  /** Content of the `databases` section and of each enabled contributed section, keyed by section id. */
  content: Record<ConsoleSectionId, ConsoleSectionContent>
  /** Application module of each document editor section that discovery found, such as `server/content.ts`. */
  documents?: Record<ConsoleSectionId, string>
  /** The operations that Vite plugins contribute through `vitehub.operations`. */
  operations?: readonly (CollectedOperationContribution & { namespaces?: readonly string[] })[]
  /** The sections that Vite plugins declare through `vitehub.consoleSections`. The server checks their operations again. */
  pluginSections?: readonly CollectedConsoleSection[]
  viewers?: readonly ConsoleViewerBundle[]
  /** Record table sections whose application module exists, such as Comments with `server/comments.ts`. */
  entries?: readonly ConsoleSectionId[]
  /** Per-app view descriptors when a contribution supports multiple entry forms. */
  sectionOverrides?: Record<ConsoleSectionId, ConsoleContributedSection>
}

/**
 * Returns the sections in navigation order with every document editor section that discovery found. A document editor
 * has no Vite option: the Console shows it when its application module exists, such as `server/content.ts`.
 */
export function withConsoleDocumentEditorSections(sections: readonly ConsoleSectionId[], catalog: Pick<ConsoleBuildCatalog, "documents" | "entries">): ConsoleSectionId[] {
  let result = sections.filter(section => !consoleDocumentEditorSectionIds.includes(section))
  for (const section of consoleDocumentEditorSectionIds) {
    if (catalog.documents && Object.hasOwn(catalog.documents, section)) result = insertConsoleSection(result, section)
  }
  for (const section of catalog.entries ?? []) result = insertConsoleSection(result, section)
  return result
}

type LoadedOperationSources = {
  namespacesByIndex: Map<number, readonly string[]>
  sources: Array<{ operations: readonly import("@vite-hub/internal/operations").AnyOperation[], plugin: string, runtime: boolean }>
  unresolved: Set<string>
}

const maxOperationSourceCacheEntries = 16
const operationSourceCache = new Map<string, LoadedOperationSources>()

function isBuiltinConsoleContribution(contribution: CollectedOperationContribution): boolean {
  return (contribution.plugin === "vite-hub/console" || contribution.plugin === "vite-hub/console-operations") && contribution.runtime === false
}

async function operationSourcesCacheKey(
  contributions: readonly CollectedOperationContribution[],
  resolution?: OperationModuleResolution,
): Promise<string | undefined> {
  const external = contributions.filter(contribution => !isBuiltinConsoleContribution(contribution))
  if (external.some(contribution => contribution.load !== undefined)) return undefined
  const mtimes = await Promise.all(external.map(async (contribution) => {
    const info = await stat(contribution.module).catch(() => undefined)
    return [contribution.module, contribution.export, contribution.path ?? "", contribution.plugin, contribution.runtime !== false, info ? `${info.mtimeMs}:${info.size}` : ""]
  }))
  const aliasKey = resolution?.alias === undefined ? null : Array.isArray(resolution.alias) ? resolution.alias.length : Object.keys(resolution.alias).length
  return JSON.stringify([mtimes, resolution ? [resolution.root ?? "", resolution.tsconfigPaths ?? false, aliasKey] : null])
}

/**
 * Fails the build when two operations share a name or a CLI command. With `resolution`, Vite loads the modules that Node
 * cannot, as the CLI does. A contribution that still fails to load is skipped here and checked again when the app starts.
 */
export async function assertUniqueOperationNames(contributions: readonly CollectedOperationContribution[], resolution?: OperationModuleResolution): Promise<void> {
  if (contributions.some(contribution => !isBuiltinConsoleContribution(contribution))) {
    await loadOperationSources(contributions, resolution)
  }
}

async function loadOperationSources(contributions: readonly CollectedOperationContribution[], resolution?: OperationModuleResolution): Promise<LoadedOperationSources> {
  const cacheKey = await operationSourcesCacheKey(contributions, resolution)
  if (cacheKey !== undefined) {
    const cached = operationSourceCache.get(cacheKey)
    if (cached) {
      operationSourceCache.delete(cacheKey)
      operationSourceCache.set(cacheKey, cached)
      return cached
    }
  }
  const externalIndices: number[] = []
  const externalContributions: CollectedOperationContribution[] = []
  for (let index = 0; index < contributions.length; index++) {
    const contribution = contributions[index]!
    if (isBuiltinConsoleContribution(contribution)) continue
    externalIndices.push(index)
    externalContributions.push(contribution)
  }
  const loaded = externalContributions.length ? await loadOperationContributions(externalContributions, resolution) : []
  const unresolved = new Set<string>()
  const namespacesByIndex = new Map<number, readonly string[]>()
  const sources = [
    { operations: builtinConsoleOperationStubs(), plugin: "vite-hub", runtime: true },
    ...externalContributions.flatMap((contribution, loadedIndex) => {
      const result = loaded[loadedIndex]!
      if (result.status === "fulfilled") {
        namespacesByIndex.set(externalIndices[loadedIndex]!, [...new Set(result.value.map((operation) => {
          const dot = operation.name.indexOf(".")
          return dot === -1 ? operation.name : operation.name.slice(0, dot)
        }))].sort())
        return [{ operations: result.value, plugin: contribution.plugin, runtime: contribution.runtime !== false }]
      }
      if (contribution.runtime !== false) unresolved.add(contribution.plugin)
      return []
    }),
  ]
  createOperationRegistry(sources)
  const outcome: LoadedOperationSources = { namespacesByIndex, sources: sources.filter(source => source.runtime), unresolved }
  if (cacheKey !== undefined && unresolved.size === 0) {
    if (operationSourceCache.size >= maxOperationSourceCacheEntries) operationSourceCache.delete(operationSourceCache.keys().next().value!)
    operationSourceCache.set(cacheKey, outcome)
  }
  return outcome
}

/**
 * Reads section content from the owner packages. `vitehub inspect definitions` uses the same owner functions,
 * so the Console and the CLI show the same data.
 */
export async function discoverConsoleBuildCatalog(options: ConsoleSectionDiscoveryContext & {
  databaseDiscoveryRoot?: string
  /** List the implicit default Database when the app has no Database Definition. The Vite Database plugin uses one. */
  databaseImplicitDefault?: boolean
  /** How Vite resolves the operation modules of plugins, so the build can check the operations of plugin sections. */
  operationResolution?: OperationModuleResolution
  sections: readonly ConsoleSectionId[]
}): Promise<ConsoleBuildCatalog> {
  const { projectRoot, sections, serverDirs } = options
  const agents = sections.includes("agents")
    ? requireOptionalOwner(ownerModules.agentVite, "agent").discoverAgentDefinitionEntries(options.discoveryRoot, serverDirs)
    : []
  const content: Record<ConsoleSectionId, ConsoleSectionContent> = {}
  if (sections.includes("databases")) {
    content.databases = {
      definitions: await consoleDatabaseDefinitions(options),
      kind: "definition-catalog",
    }
  }
  for (const section of sections) {
    const contributed = consoleContributedSections.get(section)
    if (contributed && !contributed.documents) content[section] = await contributed.read(options)
  }
  const scheduleVite = sections.includes("schedules") ? requireOptionalOwner(ownerModules.scheduleVite, "schedule") : undefined
  const schedules = scheduleVite
    ? scheduleVite.discoverScheduleDefinitions({
        contributions: await scheduleVite.collectScheduleContributions(options.plugins, {
          projectRoot: options.scheduleDiscoveryRoot ?? projectRoot,
          root: options.discoveryRoot,
          serverDirs,
        }),
        rootDir: options.discoveryRoot,
        serverDirs,
        serverRootDir: options.scheduleDiscoveryRoot ?? projectRoot,
      })
    : undefined
  const documents: Record<ConsoleSectionId, string> = {}
  for (const section of consoleDocumentEditorSectionIds) {
    const registered = consoleContributedSections.get(section)
    const entry = await registered?.documents?.entry(options)
    if (!registered || !entry) continue
    documents[section] = entry
    const read = await registered.read(options)
    const setup = await registered.documents?.inspect?.({ ...options, scheduleDefinitions: schedules?.map(definition => definition.handler) }, entry)
    content[section] = read.kind === "document-editor" && setup && Object.keys(setup).length ? { ...read, setup } : read
  }
  const entries = await discoverConsoleEntrySections(options)
  for (const section of entries) content[section] = await consoleContributedSections.get(section)!.read(options)
  const commentsVite = ownerModules.commentsVite
  const sectionOverrides: NonNullable<ConsoleBuildCatalog["sectionOverrides"]> = {}
  if (commentsVite && (sections.includes("comments") || commentsVite.findCommentsEntry({ projectRoot, serverDirs }))) {
    content.comments = await readViteHubConsoleSection(commentsVite.commentsOperationsConsoleSection, undefined)
    sectionOverrides.comments = describeViteHubConsoleSection(commentsVite.commentsOperationsConsoleSection)
  }
  const workspaceVite = ownerModules.workspaceVite
  if (workspaceVite && sections.includes("workspaces")) {
    const workspaces = describeViteHubConsoleSection(workspaceVite.workspaceConsoleSection)
    sectionOverrides.workspaces = {
      ...workspaces,
      view: { kind: "workspace-browser", notice: "Files, refs, and revisions come from the Workspace Store when you open them. Without retained history, the browser shows the mounted files." },
    }
  }
  const connectionsVite = ownerModules.connectionsVite
  if (connectionsVite && sections.includes("connections")) {
    content.connections = await readViteHubConsoleSection(connectionsVite.connectionsConsoleSection, undefined)
    sectionOverrides.connections = describeViteHubConsoleSection(connectionsVite.connectionsConsoleSection)
  }
  const flagsVite = ownerModules.flagsVite
  if (flagsVite?.usesFlags({ projectRoot, ...(serverDirs ? { serverDirs } : {}) })) {
    content.flags = await readViteHubConsoleSection(flagsVite.flagsConsoleSection, undefined)
    sectionOverrides.flags = describeViteHubConsoleSection(flagsVite.flagsConsoleSection)
    if (!entries.includes("flags")) entries.push("flags")
  }
  const formsVite = ownerModules.formsVite
  if (formsVite?.usesForms({ projectRoot, ...(serverDirs ? { serverDirs } : {}) })) {
    content.forms = await readViteHubConsoleSection(formsVite.formsConsoleSection, undefined)
    sectionOverrides.forms = describeViteHubConsoleSection(formsVite.formsConsoleSection)
    if (!entries.includes("forms")) entries.push("forms")
  }
  const paymentsVite = ownerModules.paymentsVite
  if (paymentsVite?.usesPayments({ projectRoot, ...(serverDirs ? { serverDirs } : {}) })) {
    content.payments = await readViteHubConsoleSection(paymentsVite.paymentsConsoleSection, undefined)
    sectionOverrides.payments = describeViteHubConsoleSection(paymentsVite.paymentsConsoleSection)
    if (!entries.includes("payments")) entries.push("payments")
  }
  const quotasVite = ownerModules.quotasVite
  if (quotasVite?.findQuotasFile(projectRoot, serverDirs ?? ["server"])) {
    content.quotas = await readViteHubConsoleSection(quotasVite.quotasConsoleSection, undefined)
    sectionOverrides.quotas = describeViteHubConsoleSection(quotasVite.quotasConsoleSection)
    if (!entries.includes("quotas")) entries.push("quotas")
  }
  const searchVite = ownerModules.searchVite
  if (searchVite?.usesSearch({ projectRoot, ...(serverDirs ? { serverDirs } : {}) })) {
    content["search-index"] = await readViteHubConsoleSection(searchVite.searchConsoleSection, undefined)
    sectionOverrides["search-index"] = describeViteHubConsoleSection(searchVite.searchConsoleSection)
    if (!entries.includes("search-index")) entries.push("search-index")
  }
  const webhooksVite = ownerModules.webhooksVite
  const webhooksContext = { projectRoot, ...(serverDirs ? { serverDirs } : {}) }
  if (webhooksVite && (webhooksVite.usesWebhooks(webhooksContext) || (await webhooksVite.collectWebhooksUses(options.plugins, { ...webhooksContext, root: projectRoot })).length > 0)) {
    content.webhooks = await readViteHubConsoleSection(webhooksVite.webhooksConsoleSection, undefined)
    sectionOverrides.webhooks = describeViteHubConsoleSection(webhooksVite.webhooksConsoleSection)
    if (!entries.includes("webhooks")) entries.push("webhooks")
  }
  const plugins = await flattenPluginOptions(options.plugins)
  const analyticsVite = ownerModules.analyticsVite
  if (analyticsVite && plugins.some(plugin => "name" in plugin && plugin.name === analyticsVite.ANALYTICS_VITE_PLUGIN_NAME)) {
    content.analytics = await readViteHubConsoleSection(analyticsVite.analyticsConsoleSection, undefined)
    sectionOverrides.analytics = describeViteHubConsoleSection(analyticsVite.analyticsConsoleSection)
    if (!entries.includes("analytics")) entries.push("analytics")
  }
  if (findServedSkillsEntry({ projectRoot, ...(serverDirs ? { serverDirs } : {}) })) {
    content["served-skills"] = await readViteHubConsoleSection(servedSkillsConsoleSection, undefined)
    sectionOverrides["served-skills"] = describeViteHubConsoleSection(servedSkillsConsoleSection)
    if (!entries.includes("served-skills")) entries.push("served-skills")
  }
  const manualSchedules = (schedules ?? [])
    .filter(definition => definition.manual !== false)
    .map(definition => ({ handler: definition.handler, name: definition.name }))
  const contributed = await collectOperationContributions(plugins)
  const pluginSections = await collectOperationConsoleSections(plugins, isReservedConsoleSectionId)
  let namespacesByIndex: Map<number, readonly string[]> | undefined
  if (contributed.length || pluginSections.length) {
    const { namespacesByIndex: discoveredNamespaces, sources, unresolved } = await loadOperationSources(contributed, pluginSections.length ? options.operationResolution : undefined)
    namespacesByIndex = discoveredNamespaces
    assertConsoleSectionOperations(pluginSections, sources, unresolved)
  }
  const viewers = []
  for (const { section } of pluginSections) {
    if (section.view.component) viewers.push(await buildConsoleViewer(projectRoot, section.id, section.view.component))
    content[section.id] = { kind: "operation-view" }
    sectionOverrides[section.id] = section
    if (!entries.includes(section.id)) entries.push(section.id)
  }
  const apps = await buildConsoleApps(projectRoot, Object.keys(sectionOverrides))
  for (const section of apps.sections) {
    content[section.id] = { kind: "console-app" }
    sectionOverrides[section.id] = section
    entries.push(section.id)
  }
  viewers.push(...apps.viewers)
  const operations = contributed.flatMap((contribution, index) => {
    if (contribution.runtime === false) return []
    const namespaces = namespacesByIndex?.get(index)
    return [namespaces ? { ...contribution, namespaces } : contribution]
  })
  return { agents, content, documents, entries, sectionOverrides, manualSchedules, operations, ...(pluginSections.length ? { pluginSections } : {}), ...(viewers.length ? { viewers } : {}) }
}

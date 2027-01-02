import { mapWithLimit } from "@vite-hub/internal/concurrency"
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
import { buildConsoleViewer, pruneConsoleViewers } from "./component-build.ts"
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

export type ConsoleAgentEntry = { handler: string; name: string; runner?: string }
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

function isBuiltinConsoleContribution(contribution: CollectedOperationContribution): boolean {
  return (contribution.plugin === "vite-hub/console" || contribution.plugin === "vite-hub/console-operations") && contribution.runtime === false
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
  return { namespacesByIndex, sources: sources.filter(source => source.runtime), unresolved }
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
  const plugins = await flattenPluginOptions(options.plugins)
  const resolvedOptions = { ...options, plugins }
  const agents = sections.includes("agents")
    ? requireOptionalOwner(ownerModules.agentVite, "agent").discoverAgentDefinitionEntries(options.discoveryRoot, serverDirs)
    : []
  const contributedReadSections: ConsoleSectionId[] = []
  for (const section of sections) {
    const contributed = consoleContributedSections.get(section)
    if (contributed && !contributed.documents) contributedReadSections.push(section)
  }
  const scheduleVite = sections.includes("schedules") ? requireOptionalOwner(ownerModules.scheduleVite, "schedule") : undefined
  const serverContext = { projectRoot, ...(serverDirs ? { serverDirs } : {}) }
  const commentsVite = ownerModules.commentsVite
  const hasComments = Boolean(commentsVite && (sections.includes("comments") || commentsVite.findCommentsEntry({ projectRoot, serverDirs })))
  const connectionsVite = ownerModules.connectionsVite
  const hasConnections = Boolean(connectionsVite && sections.includes("connections"))
  const flagsVite = ownerModules.flagsVite
  const hasFlags = Boolean(flagsVite?.usesFlags(serverContext))
  const formsVite = ownerModules.formsVite
  const hasForms = Boolean(formsVite?.usesForms(serverContext))
  const paymentsVite = ownerModules.paymentsVite
  const hasPayments = Boolean(paymentsVite?.usesPayments(serverContext))
  const quotasVite = ownerModules.quotasVite
  const hasQuotas = Boolean(quotasVite?.findQuotasFile(projectRoot, serverDirs ?? ["server"]))
  const searchVite = ownerModules.searchVite
  const hasSearch = Boolean(searchVite?.usesSearch(serverContext))
  const webhooksVite = ownerModules.webhooksVite
  const hasDirectWebhooks = Boolean(webhooksVite?.usesWebhooks(serverContext))
  const analyticsVite = ownerModules.analyticsVite
  const hasAnalytics = Boolean(analyticsVite && plugins.some(plugin => "name" in plugin && plugin.name === analyticsVite.ANALYTICS_VITE_PLUGIN_NAME))
  const hasServedSkills = Boolean(findServedSkillsEntry(serverContext))

  const [
    databaseDefinitions,
    contributedContents,
    schedules,
    entries,
    webhooksPluginUses,
    contributed,
    pluginSections,
    commentsContent,
    connectionsContent,
    flagsContent,
    formsContent,
    paymentsContent,
    quotasContent,
    searchContent,
    analyticsContent,
    servedSkillsContent,
  ] = await Promise.all([
    sections.includes("databases") ? consoleDatabaseDefinitions(resolvedOptions) : Promise.resolve(undefined),
    mapWithLimit(contributedReadSections, 8, section => consoleContributedSections.get(section)!.read(resolvedOptions)),
    scheduleVite
      ? scheduleVite.collectScheduleContributions(plugins, {
          projectRoot: options.scheduleDiscoveryRoot ?? projectRoot,
          root: options.discoveryRoot,
          serverDirs,
        }).then(contributions => scheduleVite.discoverScheduleDefinitions({
          contributions,
          rootDir: options.discoveryRoot,
          serverDirs,
          serverRootDir: options.scheduleDiscoveryRoot ?? projectRoot,
        }))
      : Promise.resolve(undefined),
    discoverConsoleEntrySections(resolvedOptions),
    webhooksVite && !hasDirectWebhooks
      ? webhooksVite.collectWebhooksUses(plugins, { ...serverContext, root: projectRoot })
      : Promise.resolve([]),
    collectOperationContributions(plugins),
    collectOperationConsoleSections(plugins, isReservedConsoleSectionId),
    hasComments ? readViteHubConsoleSection(commentsVite!.commentsOperationsConsoleSection, undefined) : Promise.resolve(undefined),
    hasConnections ? readViteHubConsoleSection(connectionsVite!.connectionsConsoleSection, undefined) : Promise.resolve(undefined),
    hasFlags ? readViteHubConsoleSection(flagsVite!.flagsConsoleSection, undefined) : Promise.resolve(undefined),
    hasForms ? readViteHubConsoleSection(formsVite!.formsConsoleSection, undefined) : Promise.resolve(undefined),
    hasPayments ? readViteHubConsoleSection(paymentsVite!.paymentsConsoleSection, undefined) : Promise.resolve(undefined),
    hasQuotas ? readViteHubConsoleSection(quotasVite!.quotasConsoleSection, undefined) : Promise.resolve(undefined),
    hasSearch ? readViteHubConsoleSection(searchVite!.searchConsoleSection, undefined) : Promise.resolve(undefined),
    hasAnalytics ? readViteHubConsoleSection(analyticsVite!.analyticsConsoleSection, undefined) : Promise.resolve(undefined),
    hasServedSkills ? readViteHubConsoleSection(servedSkillsConsoleSection, undefined) : Promise.resolve(undefined),
  ])

  const hasWebhooks = Boolean(webhooksVite && (hasDirectWebhooks || webhooksPluginUses.length > 0))
  const scheduleDefinitions = schedules?.map(definition => definition.handler)
  const [documentEditorResults, entryContents, webhooksContent, loadedOperations] = await Promise.all([
    mapWithLimit(consoleDocumentEditorSectionIds, 8, async (section) => {
      const registered = consoleContributedSections.get(section)
      const entry = await registered?.documents?.entry(resolvedOptions)
      if (!registered || !entry) return undefined
      const [read, setup] = await Promise.all([
        registered.read(resolvedOptions),
        registered.documents?.inspect?.({ ...resolvedOptions, scheduleDefinitions }, entry),
      ])
      return {
        content: read.kind === "document-editor" && setup && Object.keys(setup).length ? { ...read, setup } : read,
        entry,
        section,
      }
    }),
    mapWithLimit(entries, 8, section => consoleContributedSections.get(section)!.read(resolvedOptions)),
    hasWebhooks ? readViteHubConsoleSection(webhooksVite!.webhooksConsoleSection, undefined) : Promise.resolve(undefined),
    contributed.length || pluginSections.length
      ? loadOperationSources(contributed, pluginSections.length ? options.operationResolution : undefined)
      : Promise.resolve(undefined),
  ])

  let namespacesByIndex: Map<number, readonly string[]> | undefined
  if (loadedOperations) {
    namespacesByIndex = loadedOperations.namespacesByIndex
    assertConsoleSectionOperations(pluginSections, loadedOperations.sources, loadedOperations.unresolved)
  }

  const content: Record<ConsoleSectionId, ConsoleSectionContent> = {}
  if (databaseDefinitions) {
    content.databases = {
      definitions: databaseDefinitions,
      kind: "definition-catalog",
    }
  }
  for (let index = 0; index < contributedReadSections.length; index++) {
    content[contributedReadSections[index]!] = contributedContents[index]!
  }
  const documents: Record<ConsoleSectionId, string> = {}
  for (const result of documentEditorResults) {
    if (!result) continue
    documents[result.section] = result.entry
    content[result.section] = result.content
  }
  for (let index = 0; index < entries.length; index++) {
    content[entries[index]!] = entryContents[index]!
  }
  const sectionOverrides: NonNullable<ConsoleBuildCatalog["sectionOverrides"]> = {}
  if (hasComments && commentsContent) {
    content.comments = commentsContent
    sectionOverrides.comments = describeViteHubConsoleSection(commentsVite!.commentsOperationsConsoleSection)
  }
  const workspaceVite = ownerModules.workspaceVite
  if (workspaceVite && sections.includes("workspaces")) {
    const workspaces = describeViteHubConsoleSection(workspaceVite.workspaceConsoleSection)
    sectionOverrides.workspaces = {
      ...workspaces,
      view: { kind: "workspace-browser", notice: "Files, refs, and revisions come from the Workspace Store when you open them. Without retained history, the browser shows the mounted files." },
    }
  }
  if (hasConnections && connectionsContent) {
    content.connections = connectionsContent
    sectionOverrides.connections = describeViteHubConsoleSection(connectionsVite!.connectionsConsoleSection)
  }
  if (hasFlags && flagsContent) {
    content.flags = flagsContent
    sectionOverrides.flags = describeViteHubConsoleSection(flagsVite!.flagsConsoleSection)
    if (!entries.includes("flags")) entries.push("flags")
  }
  if (hasForms && formsContent) {
    content.forms = formsContent
    sectionOverrides.forms = describeViteHubConsoleSection(formsVite!.formsConsoleSection)
    if (!entries.includes("forms")) entries.push("forms")
  }
  if (hasPayments && paymentsContent) {
    content.payments = paymentsContent
    sectionOverrides.payments = describeViteHubConsoleSection(paymentsVite!.paymentsConsoleSection)
    if (!entries.includes("payments")) entries.push("payments")
  }
  if (hasQuotas && quotasContent) {
    content.quotas = quotasContent
    sectionOverrides.quotas = describeViteHubConsoleSection(quotasVite!.quotasConsoleSection)
    if (!entries.includes("quotas")) entries.push("quotas")
  }
  if (hasSearch && searchContent) {
    content["search-index"] = searchContent
    sectionOverrides["search-index"] = describeViteHubConsoleSection(searchVite!.searchConsoleSection)
    if (!entries.includes("search-index")) entries.push("search-index")
  }
  if (hasWebhooks && webhooksContent) {
    content.webhooks = webhooksContent
    sectionOverrides.webhooks = describeViteHubConsoleSection(webhooksVite!.webhooksConsoleSection)
    if (!entries.includes("webhooks")) entries.push("webhooks")
  }
  if (hasAnalytics && analyticsContent) {
    content.analytics = analyticsContent
    sectionOverrides.analytics = describeViteHubConsoleSection(analyticsVite!.analyticsConsoleSection)
    if (!entries.includes("analytics")) entries.push("analytics")
  }
  if (hasServedSkills && servedSkillsContent) {
    content["served-skills"] = servedSkillsContent
    sectionOverrides["served-skills"] = describeViteHubConsoleSection(servedSkillsConsoleSection)
    if (!entries.includes("served-skills")) entries.push("served-skills")
  }
  const manualSchedules = (schedules ?? [])
    .filter(definition => definition.manual !== false)
    .map(definition => ({ handler: definition.handler, name: definition.name }))
  const viewerSections = pluginSections.flatMap(({ section }) =>
    section.view.component ? [{ component: section.view.component, id: section.id }] : [],
  )
  for (const { section } of pluginSections) {
    content[section.id] = { kind: "operation-view" }
    sectionOverrides[section.id] = section
    if (!entries.includes(section.id)) entries.push(section.id)
  }
  const [pluginViewers, apps] = await Promise.all([
    mapWithLimit(viewerSections, 4, ({ component, id }) => buildConsoleViewer(projectRoot, id, component)),
    buildConsoleApps(projectRoot, Object.keys(sectionOverrides)),
  ])
  const viewers = [...pluginViewers, ...apps.viewers]
  for (const section of apps.sections) {
    content[section.id] = { kind: "console-app" }
    sectionOverrides[section.id] = section
    entries.push(section.id)
  }
  pruneConsoleViewers(projectRoot, viewers)
  const operations = contributed.flatMap((contribution, index) => {
    if (contribution.runtime === false) return []
    const namespaces = namespacesByIndex?.get(index)
    return [namespaces ? { ...contribution, namespaces } : contribution]
  })
  return { agents, content, documents, entries, sectionOverrides, manualSchedules, operations, ...(pluginSections.length ? { pluginSections } : {}), ...(viewers.length ? { viewers } : {}) }
}

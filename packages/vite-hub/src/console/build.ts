import { describeViteHubConsoleSection, readViteHubConsoleSection } from "@vite-hub/internal/console"
import { flattenPluginOptions } from "@vite-hub/internal/contributions"
import { collectOperationContributions, createOperationRegistry } from "@vite-hub/internal/operations"
import { loadOperationContributions } from "@vite-hub/internal/operations-vite"

import { requireOptionalOwner } from "../internal/optional-owners.ts"
import { ownerModules } from "../internal/owner-modules.ts"
import { consoleContributedSections, consoleDocumentEditorSectionIds, discoverConsoleEntrySections } from "./contributions.ts"
import { insertConsoleSection } from "./runtime/sections.ts"
import { servedSkillsConsoleSection } from "../skills/console.ts"
import { findServedSkillsEntry } from "../skills/vite.ts"

import type { CollectedOperationContribution } from "@vite-hub/internal/operations"
import type { OperationModuleResolution } from "@vite-hub/internal/operations-vite"
import type { ConsoleSectionDiscoveryContext } from "./contributions.ts"
import type { ConsoleSectionContent } from "./runtime/definitions.ts"
import type { ConsoleSectionId } from "./runtime/sections.ts"

export type ConsoleAgentEntry = { handler: string; name: string }
/** A Schedule whose source does not rule out a manual run. */
type ConsoleScheduleEntry = { handler: string; name: string }

export interface ConsoleBuildCatalog {
  agents: readonly ConsoleAgentEntry[]
  manualSchedules?: readonly ConsoleScheduleEntry[]
  /** Content of the `databases` section and of each enabled contributed section, keyed by section id. */
  content: Record<ConsoleSectionId, ConsoleSectionContent>
  /** Application module of each document editor section that discovery found, such as `server/content.ts`. */
  documents?: Record<ConsoleSectionId, string>
  /** The operations that Vite plugins contribute through `vitehub.operations`. */
  operations?: readonly CollectedOperationContribution[]
  /** Record table sections whose application module exists, such as Comments with `server/comments.ts`. */
  entries?: readonly ConsoleSectionId[]
  /** Per-app view descriptors when a contribution supports multiple entry forms. */
  sectionOverrides?: Record<ConsoleSectionId, ReturnType<typeof describeViteHubConsoleSection>>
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

/**
 * Fails the build when two operations share a name or a CLI command. With `resolution`, Vite loads the modules that Node
 * cannot, as the CLI does. A contribution that still fails to load is skipped here and checked again when the app starts.
 */
export async function assertUniqueOperationNames(contributions: readonly CollectedOperationContribution[], resolution?: OperationModuleResolution): Promise<void> {
  const { loadConsoleOperations } = await import("./operation-modules.ts")
  const loaded = await loadOperationContributions(contributions, resolution)
  createOperationRegistry([
    { operations: await loadConsoleOperations(), plugin: "vite-hub" },
    ...contributions.flatMap((contribution, index) => {
      const result = loaded[index]!
      return result.status === "fulfilled" ? [{ operations: result.value, plugin: contribution.plugin }] : []
    }),
  ])
}

/**
 * Reads section content from the owner packages. `vitehub inspect definitions` uses the same owner functions,
 * so the Console and the CLI show the same data.
 */
export async function discoverConsoleBuildCatalog(options: ConsoleSectionDiscoveryContext & {
  databaseDiscoveryRoot?: string
  /** List the implicit default Database when the app has no Database Definition. The Vite Database plugin uses one. */
  databaseImplicitDefault?: boolean
  sections: readonly ConsoleSectionId[]
}): Promise<ConsoleBuildCatalog> {
  const { projectRoot, sections, serverDirs } = options
  const agents = sections.includes("agents")
    ? requireOptionalOwner(ownerModules.agentVite, "agent").discoverAgentDefinitionEntries(options.discoveryRoot, serverDirs)
    : []
  const content: Record<ConsoleSectionId, ConsoleSectionContent> = {}
  if (sections.includes("databases")) {
    content.databases = {
      definitions: await requireOptionalOwner(ownerModules.databaseVite, "database").inspectDatabaseDefinitions({
        implicitDefault: options.databaseImplicitDefault,
        plugins: options.plugins,
        projectRoot,
        rootDir: options.databaseDiscoveryRoot ?? options.discoveryRoot,
        serverDirs: options.databaseDiscoveryRoot ? undefined : serverDirs,
        viteRoot: options.discoveryRoot,
      }),
      kind: "definition-catalog",
    }
  }
  for (const section of sections) {
    const contributed = consoleContributedSections.get(section)
    if (contributed && !contributed.documents) content[section] = await contributed.read(options)
  }
  // The Schedule Definitions that run, or none when the project does not enable Schedule.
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
  // `server/comments.ts`, or `vitehub({ comments })`, runs the comment operations, so the Console section lists threads
  // through them.
  if (commentsVite && (sections.includes("comments") || commentsVite.findCommentsEntry({ projectRoot, serverDirs }))) {
    content.comments = await readViteHubConsoleSection(commentsVite.commentsOperationsConsoleSection, undefined)
    sectionOverrides.comments = describeViteHubConsoleSection(commentsVite.commentsOperationsConsoleSection)
  }
  // The Workspaces section browses the files of each Workspace through `workspaces.files`, not only its Definition.
  const workspaceVite = ownerModules.workspaceVite
  if (workspaceVite && sections.includes("workspaces")) {
    const workspaces = describeViteHubConsoleSection(workspaceVite.workspaceConsoleSection)
    sectionOverrides.workspaces = {
      ...workspaces,
      view: { kind: "workspace-browser", notice: "Files, refs, and revisions come from the Workspace Store when you open them. Without retained history, the browser shows the mounted files." },
    }
  }
  // `connections` runs the Connections operations, so the Console section lists and connects them through them.
  const connectionsVite = ownerModules.connectionsVite
  if (connectionsVite && sections.includes("connections")) {
    content.connections = await readViteHubConsoleSection(connectionsVite.connectionsConsoleSection, undefined)
    sectionOverrides.connections = describeViteHubConsoleSection(connectionsVite.connectionsConsoleSection)
  }
  // `server/forms/` runs the forms operations, so the Console section lists submissions through them.
  const formsVite = ownerModules.formsVite
  if (formsVite?.usesForms({ projectRoot, ...(serverDirs ? { serverDirs } : {}) })) {
    content.forms = await readViteHubConsoleSection(formsVite.formsConsoleSection, undefined)
    sectionOverrides.forms = describeViteHubConsoleSection(formsVite.formsConsoleSection)
    // No section registers Forms, so the folder turns it on here.
    if (!entries.includes("forms")) entries.push("forms")
  }
  // `server/webhooks/` and member endpoints run the webhooks operations, so the Console section lists webhooks, member
  // endpoints, and deliveries through them. A plugin such as Comments with `send: true` turns on member endpoints.
  const webhooksVite = ownerModules.webhooksVite
  const webhooksContext = { projectRoot, ...(serverDirs ? { serverDirs } : {}) }
  if (webhooksVite && (webhooksVite.usesWebhooks(webhooksContext) || (await webhooksVite.collectWebhooksUses(options.plugins, { ...webhooksContext, root: projectRoot })).length > 0)) {
    content.webhooks = await readViteHubConsoleSection(webhooksVite.webhooksConsoleSection, undefined)
    sectionOverrides.webhooks = describeViteHubConsoleSection(webhooksVite.webhooksConsoleSection)
    // No section registers Webhooks, so the folder turns it on here.
    if (!entries.includes("webhooks")) entries.push("webhooks")
  }
  // `server/skills.ts` runs the served skill operations, so the Console section lists the skills with a switch each.
  if (findServedSkillsEntry({ projectRoot, ...(serverDirs ? { serverDirs } : {}) })) {
    content["served-skills"] = await readViteHubConsoleSection(servedSkillsConsoleSection, undefined)
    sectionOverrides["served-skills"] = describeViteHubConsoleSection(servedSkillsConsoleSection)
    if (!entries.includes("served-skills")) entries.push("served-skills")
  }
  const manualSchedules = (schedules ?? [])
    .filter(definition => definition.manual !== false)
    .map(definition => ({ handler: definition.handler, name: definition.name }))
  const contributed = await collectOperationContributions(await flattenPluginOptions(options.plugins))
  await assertUniqueOperationNames(contributed)
  const operations = contributed.filter(contribution => contribution.runtime !== false)
  return { agents, content, documents, entries, sectionOverrides, manualSchedules, operations }
}

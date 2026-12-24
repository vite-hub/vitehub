import { describeViteHubConsoleDocumentActions, describeViteHubConsoleRuntimeReader, describeViteHubConsoleSection, isViteHubConsoleDocumentEditorSection, isViteHubConsoleRuntimeSection, readViteHubConsoleSection, resolveViteHubConsoleSectionPages } from "@vite-hub/internal/console"

import { ownerModules } from "../internal/owner-modules.ts"

import type { ViteHubConsoleDocumentSetup, ViteHubConsoleSectionContribution } from "@vite-hub/internal/console"
import type { RateLimitVitePlugin } from "@vite-hub/rate-limit/vite"
import type { ResolvedConfig } from "vite"
import type { ConsoleContributedSection, ConsoleSectionContent } from "./runtime/definitions.ts"
import type { ConsoleSectionId } from "./runtime/sections.ts"

/** Discovery roots that the host passes to owner section readers. */
export interface ConsoleSectionDiscoveryContext {
  contentImportBase?: string
  discoveryRoot: string
  /** Resolved Vite plugins. Owner packages read build-time contributions from them, for example contributed Workspaces. */
  plugins?: readonly unknown[]
  projectRoot: string
  queueDiscoveryRoot?: string
  rateLimitConfig?: ResolvedConfig
  rateLimitDiscoveryRoot?: string
  rateLimitScanDirs?: string[]
  rateLimitServerDirs?: string[]
  sandboxTaskDiscoveryRoot?: string
  scheduleDiscoveryRoot?: string
  /** Files of the Schedule Definitions that run. Undefined when the project does not enable Schedule. */
  scheduleDefinitions?: readonly string[]
  serverDirs?: string[]
  workspaceDiscoveryRoot?: string
  workflowDiscoveryRoot?: string
}

/** Server module export that reads section records on each Console request. */
export interface ConsoleRuntimeReader {
  /** Named export that returns the runtime records. */
  export: string
  /** The absolute path of the owner module that the generated Nitro plugin imports. */
  module: string
}

/** How the host installs a document editor section. */
export interface ConsoleDocumentEditorRegistration {
  /** Owner factory export and the absolute path of its module. */
  readonly actions: ConsoleRuntimeReader
  /** Finds the application module that the actions open. The section is shown only when it finds one. */
  entry(context: ConsoleSectionDiscoveryContext): Promise<string | undefined>
  /** Reads what the project lacks for some editor features, at build time. */
  inspect?(context: ConsoleSectionDiscoveryContext, entry: string): Promise<ViteHubConsoleDocumentSetup>
}

export interface ConsoleRegisteredSection {
  readonly descriptor: ReturnType<typeof describeViteHubConsoleSection>
  read(context: ConsoleSectionDiscoveryContext): Promise<ConsoleSectionContent>
  /** Request-time reader. The Console adds its records to the build-time content on each request. */
  readonly runtime?: ConsoleRuntimeReader
  /** Present for a document editor section. */
  readonly documents?: ConsoleDocumentEditorRegistration
  /** Finds the application module that turns a record table section on. The section is shown only when it finds one. */
  readonly entry?: (context: ConsoleSectionDiscoveryContext) => Promise<string | undefined>
}

function registerConsoleSection<TOptions>(
  section: ViteHubConsoleSectionContribution<TOptions>,
  options: (context: ConsoleSectionDiscoveryContext) => TOptions | Promise<TOptions>,
): ConsoleRegisteredSection {
  const descriptor = describeViteHubConsoleSection(section)
  const runtime = describeViteHubConsoleRuntimeReader(section)
  const actions = describeViteHubConsoleDocumentActions(section)
  const registered: { -readonly [K in keyof ConsoleRegisteredSection]: ConsoleRegisteredSection[K] } = {
    descriptor,
    read: async (context) => {
      const content: ConsoleSectionContent = await readViteHubConsoleSection(section, await options(context))
      return content
    },
  }
  if (runtime) registered.runtime = { export: runtime.export, module: runtime.module }
  if (isViteHubConsoleRuntimeSection(section) && section.entry) {
    const entry = section.entry
    registered.entry = async context => await entry(await options(context))
  }
  if (actions && isViteHubConsoleDocumentEditorSection(section)) {
    const inspect = section.inspect
    registered.documents = {
      actions: { export: actions.export, module: actions.module },
      entry: async context => await section.entry(await options(context)),
      ...(inspect ? { inspect: async (context: ConsoleSectionDiscoveryContext, entry: string) => await inspect(await options(context), entry) } : {}),
    }
  }
  return registered
}

const { analyticsVite, authConsole, cmsVite, commentsVite, contentVite, emailVite, queueVite, rateLimitVite, sandboxTaskVite, scheduleVite, workflowVite, workspaceVite } = ownerModules

async function rateLimitInspectionOptions(config?: ResolvedConfig) {
  if (!config) return
  // SAFETY: The Rate Limit owner registers this API under its canonical plugin name.
  const plugin = config.plugins?.find(plugin => plugin.name === "@vite-hub/rate-limit/vite") as RateLimitVitePlugin | undefined
  return await plugin?.api?.getInspectionOptions?.(config)
}

const registeredSections: readonly ConsoleRegisteredSection[] = [
  analyticsVite && registerConsoleSection(analyticsVite.analyticsConsoleSection, () => undefined),
  authConsole && registerConsoleSection(authConsole.authConsoleSection, () => undefined),
  contentVite && registerConsoleSection(contentVite.contentConsoleSection, context => ({
    contentImportBase: context.contentImportBase,
    projectRoot: context.projectRoot,
    schedules: context.scheduleDefinitions,
    scheduling: cmsVite?.cmsStore({ projectRoot: context.projectRoot, serverDirs: context.serverDirs }) !== "github",
    serverDirs: context.serverDirs,
  })),
  commentsVite && registerConsoleSection(commentsVite.commentsConsoleSection, context => ({ projectRoot: context.projectRoot, serverDirs: context.serverDirs })),
  emailVite && registerConsoleSection(emailVite.emailConsoleSection, () => undefined),
  rateLimitVite && registerConsoleSection(rateLimitVite.rateLimitConsoleSection, async context => ({
    counterDriver: false,
    projectRoot: context.projectRoot,
    rootDir: context.rateLimitDiscoveryRoot ?? context.projectRoot,
    scanDirs: context.rateLimitScanDirs,
    serverDirs: context.rateLimitDiscoveryRoot === undefined ? context.rateLimitServerDirs : undefined,
    ...await rateLimitInspectionOptions(context.rateLimitConfig),
  })),
  sandboxTaskVite && registerConsoleSection(sandboxTaskVite.sandboxTaskConsoleSection, context => ({
    projectRoot: context.projectRoot,
    rootDir: context.sandboxTaskDiscoveryRoot ?? context.projectRoot,
  })),
  workspaceVite && registerConsoleSection(workspaceVite.workspaceConsoleSection, context => ({
    plugins: context.plugins,
    projectRoot: context.projectRoot,
    rootDir: context.discoveryRoot,
    serverDirs: context.serverDirs,
    serverRootDir: context.workspaceDiscoveryRoot ?? context.projectRoot,
  })),
  workflowVite && registerConsoleSection(workflowVite.workflowConsoleSection, context => ({
    projectRoot: context.projectRoot,
    rootDir: context.workflowDiscoveryRoot ?? context.discoveryRoot,
    serverDirs: context.serverDirs,
  })),
  queueVite && registerConsoleSection(queueVite.queueConsoleSection, context => ({
    projectRoot: context.projectRoot,
    rootDir: context.queueDiscoveryRoot ?? context.discoveryRoot,
    serverDirs: context.serverDirs,
  })),
  scheduleVite && registerConsoleSection(scheduleVite.scheduleConsoleSection, context => ({
    plugins: context.plugins,
    projectRoot: context.projectRoot,
    rootDir: context.discoveryRoot,
    serverDirs: context.serverDirs,
    serverRootDir: context.scheduleDiscoveryRoot ?? context.projectRoot,
  })),
].filter(section => section !== undefined)

/**
 * Iconify names that the contributed sections use. Owner packages declare these icons outside the Console icon scan, so
 * the Console build (`console.vite.config.ts`) bundles this list. The prebuilt Console then never fetches an icon at
 * runtime. The client adds the whole `vitehub` set itself, so its `i-vitehub-*` icons are not in the list.
 */
export const consoleContributedSectionIcons: readonly string[] = [...new Set(registeredSections.flatMap(section => [section.descriptor.icon, ...section.descriptor.pages?.map(page => page.icon) ?? []]))]
  .filter(icon => !icon.startsWith("i-vitehub-"))

export const consoleContributedSections: ReadonlyMap<ConsoleSectionId, ConsoleRegisteredSection> = new Map(
  registeredSections.map(section => [section.descriptor.id, section]),
)

export function isConsoleContributedSectionId(section: ConsoleSectionId): boolean {
  return consoleContributedSections.has(section)
}

/**
 * Returns the descriptors of the enabled contributed sections in navigation order. Each keeps only the pages whose
 * required sections are enabled too, such as Content Media with Blob.
 */
export function describeConsoleContributedSections(sections: readonly ConsoleSectionId[]): ConsoleContributedSection[] {
  return sections.flatMap((section) => {
    const registered = consoleContributedSections.get(section)
    if (!registered) return []
    const { pages: _pages, ...descriptor } = registered.descriptor
    const pages = resolveViteHubConsoleSectionPages(registered.descriptor, sections)
    return [pages.length ? { ...descriptor, pages } : descriptor]
  })
}

/** Returns the request-time readers of the enabled contributed sections in navigation order. */
export function describeConsoleRuntimeReaders(sections: readonly ConsoleSectionId[]): Array<ConsoleRuntimeReader & { section: ConsoleSectionId }> {
  return sections.flatMap((section) => {
    const runtime = consoleContributedSections.get(section)?.runtime
    return runtime ? [{ ...runtime, section }] : []
  })
}

/** Ids of the contributed document editor sections. Discovery adds each one whose application module exists. */
export const consoleDocumentEditorSectionIds: readonly ConsoleSectionId[] = registeredSections.flatMap(section => section.documents ? [section.descriptor.id] : [])

/** Ids of the contributed record table sections that an application module turns on, such as `server/comments.ts`. */
export const consoleEntrySectionIds: readonly ConsoleSectionId[] = registeredSections.flatMap(section => section.entry ? [section.descriptor.id] : [])

/** The entry sections whose application module exists. */
export async function discoverConsoleEntrySections(context: ConsoleSectionDiscoveryContext): Promise<ConsoleSectionId[]> {
  const found = await Promise.all(consoleEntrySectionIds.map(async section => await consoleContributedSections.get(section)?.entry?.(context) ? [section] : []))
  return found.flat()
}

/** Returns the document editor sections of the enabled sections with their application module, in navigation order. */
export function describeConsoleDocumentEditors(
  sections: readonly ConsoleSectionId[],
  entries: Readonly<Record<ConsoleSectionId, string>>,
): Array<ConsoleRuntimeReader & { entry: string, section: ConsoleSectionId }> {
  return sections.flatMap((section) => {
    const documents = consoleContributedSections.get(section)?.documents
    const entry = Object.hasOwn(entries, section) ? entries[section] : undefined
    return documents && entry ? [{ ...documents.actions, entry, section }] : []
  })
}

import { describeViteHubConsoleDocumentActions, describeViteHubConsoleRuntimeReader, describeViteHubConsoleSection, isViteHubConsoleDocumentEditorSection, isViteHubConsoleRuntimeSection, readViteHubConsoleSection, resolveViteHubConsoleSectionPages } from "@vite-hub/internal/console"

import { hasOwnerModule, ownerModules } from "../internal/owner-modules.ts"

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

async function rateLimitInspectionOptions(config?: ResolvedConfig) {
  if (!config) return
  // SAFETY: The Rate Limit owner registers this API under its canonical plugin name.
  const plugin = config.plugins?.find(plugin => plugin.name === "@vite-hub/rate-limit/vite") as RateLimitVitePlugin | undefined
  return await plugin?.api?.getInspectionOptions?.(config)
}

type SectionFactory = () => ConsoleRegisteredSection | undefined

const sectionEntries: ReadonlyArray<readonly [ConsoleSectionId, SectionFactory]> = [
  ["analytics", () => ownerModules.analyticsVite && registerConsoleSection(ownerModules.analyticsVite.analyticsConsoleSection, () => undefined)],
  ["auth", () => ownerModules.authConsole && registerConsoleSection(ownerModules.authConsole.authConsoleSection, () => undefined)],
  ["content", () => ownerModules.contentVite && registerConsoleSection(ownerModules.contentVite.contentConsoleSection, context => ({
    contentImportBase: context.contentImportBase,
    projectRoot: context.projectRoot,
    schedules: context.scheduleDefinitions,
    scheduling: hasOwnerModule("cmsVite") ? ownerModules.cmsVite?.cmsStore({ projectRoot: context.projectRoot, serverDirs: context.serverDirs }) !== "github" : true,
    serverDirs: context.serverDirs,
  }))],
  ["comments", () => ownerModules.commentsVite && registerConsoleSection(ownerModules.commentsVite.commentsConsoleSection, context => ({ projectRoot: context.projectRoot, serverDirs: context.serverDirs }))],
  ["email", () => ownerModules.emailVite && registerConsoleSection(ownerModules.emailVite.emailConsoleSection, () => undefined)],
  ["rate-limits", () => ownerModules.rateLimitVite && registerConsoleSection(ownerModules.rateLimitVite.rateLimitConsoleSection, async context => ({
    counterDriver: false,
    projectRoot: context.projectRoot,
    rootDir: context.rateLimitDiscoveryRoot ?? context.projectRoot,
    scanDirs: context.rateLimitScanDirs,
    serverDirs: context.rateLimitDiscoveryRoot === undefined ? context.rateLimitServerDirs : undefined,
    ...await rateLimitInspectionOptions(context.rateLimitConfig),
  }))],
  ["sandbox-tasks", () => ownerModules.sandboxTaskVite && registerConsoleSection(ownerModules.sandboxTaskVite.sandboxTaskConsoleSection, context => ({
    projectRoot: context.projectRoot,
    rootDir: context.sandboxTaskDiscoveryRoot ?? context.projectRoot,
  }))],
  ["workspaces", () => ownerModules.workspaceVite && registerConsoleSection(ownerModules.workspaceVite.workspaceConsoleSection, context => ({
    plugins: context.plugins,
    projectRoot: context.projectRoot,
    rootDir: context.discoveryRoot,
    serverDirs: context.serverDirs,
    serverRootDir: context.workspaceDiscoveryRoot ?? context.projectRoot,
  }))],
  ["workflows", () => ownerModules.workflowVite && registerConsoleSection(ownerModules.workflowVite.workflowConsoleSection, context => ({
    projectRoot: context.projectRoot,
    rootDir: context.workflowDiscoveryRoot ?? context.discoveryRoot,
    serverDirs: context.serverDirs,
  }))],
  ["queues", () => ownerModules.queueVite && registerConsoleSection(ownerModules.queueVite.queueConsoleSection, context => ({
    projectRoot: context.projectRoot,
    rootDir: context.queueDiscoveryRoot ?? context.discoveryRoot,
    serverDirs: context.serverDirs,
  }))],
  ["schedules", () => ownerModules.scheduleVite && registerConsoleSection(ownerModules.scheduleVite.scheduleConsoleSection, context => ({
    plugins: context.plugins,
    projectRoot: context.projectRoot,
    rootDir: context.discoveryRoot,
    serverDirs: context.serverDirs,
    serverRootDir: context.scheduleDiscoveryRoot ?? context.projectRoot,
  }))],
]

const sectionFactories = new Map<ConsoleSectionId, SectionFactory>(sectionEntries)
const sectionCache = new Map<ConsoleSectionId, ConsoleRegisteredSection | undefined>()
let allSectionsCache: Map<ConsoleSectionId, ConsoleRegisteredSection> | undefined

function getSection(id: ConsoleSectionId): ConsoleRegisteredSection | undefined {
  if (sectionCache.has(id)) return sectionCache.get(id)
  const factory = sectionFactories.get(id)
  if (!factory) return undefined
  const registered = factory()
  sectionCache.set(id, registered)
  return registered
}

function getAllSections(): Map<ConsoleSectionId, ConsoleRegisteredSection> {
  if (allSectionsCache) return allSectionsCache
  const map = new Map<ConsoleSectionId, ConsoleRegisteredSection>()
  for (const [id] of sectionEntries) {
    const registered = getSection(id)
    if (registered) map.set(registered.descriptor.id, registered)
  }
  allSectionsCache = map
  return map
}

function lazyReadonlyArray<T>(resolve: () => readonly T[]): readonly T[] {
  const target: T[] = []
  let hydrated = false
  const hydrate = (): readonly T[] => {
    if (!hydrated) {
      target.push(...resolve())
      hydrated = true
    }
    return target
  }
  return new Proxy(target, {
    get(_target, property) {
      const list = hydrate()
      const value: unknown = Reflect.get(list, property, list)
      return typeof value === "function" ? value.bind(list) : value
    },
    getOwnPropertyDescriptor(_target, property) {
      return Reflect.getOwnPropertyDescriptor(hydrate(), property)
    },
    has(_target, property) {
      return Reflect.has(hydrate(), property)
    },
    ownKeys() {
      return Reflect.ownKeys(hydrate())
    },
  })
}

/**
 * Iconify names that the contributed sections use. Owner packages declare these icons outside the Console icon scan, so
 * the Console build (`console.vite.config.ts`) bundles this list. The prebuilt Console then never fetches an icon at
 * runtime. The client adds the whole `vitehub` set itself, so its `i-vitehub-*` icons are not in the list.
 */
export const consoleContributedSectionIcons: readonly string[] = lazyReadonlyArray(() =>
  [...new Set([...getAllSections().values()].flatMap(section => [section.descriptor.icon, ...section.descriptor.pages?.map(page => page.icon) ?? []]))]
    .filter(icon => !icon.startsWith("i-vitehub-")),
)

export const consoleContributedSections: ReadonlyMap<ConsoleSectionId, ConsoleRegisteredSection> = {
  get size() { return getAllSections().size },
  get(key) { return getSection(key) },
  has(key) { return getSection(key) !== undefined },
  entries() { return getAllSections().entries() },
  keys() { return getAllSections().keys() },
  values() { return getAllSections().values() },
  forEach(callbackfn, thisArg) { getAllSections().forEach(callbackfn, thisArg) },
  [Symbol.iterator]() { return getAllSections()[Symbol.iterator]() },
}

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
export const consoleDocumentEditorSectionIds: readonly ConsoleSectionId[] = lazyReadonlyArray(() =>
  [...getAllSections().values()].flatMap(section => section.documents ? [section.descriptor.id] : []),
)

/** Ids of the contributed record table sections that an application module turns on, such as `server/comments.ts`. */
export const consoleEntrySectionIds: readonly ConsoleSectionId[] = lazyReadonlyArray(() =>
  [...getAllSections().values()].flatMap(section => section.entry ? [section.descriptor.id] : []),
)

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

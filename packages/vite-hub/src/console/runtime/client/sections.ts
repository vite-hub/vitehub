import type { ConsoleContributedSection } from "../definitions"
import type { ConsoleSectionDetails, ConsoleSectionId } from "../sections"
import type { RouteLocationNormalized, RouteLocationRaw, RouteRecordRaw, Router } from "vue-router"

import { parseConsoleContributedSection } from "../definitions"
import { consoleSectionDetails, consoleSectionRouteName, insertConsoleSection, isConsoleBuiltinSectionId, isConsoleSectionId } from "../sections"
import { requestConsole } from "./request"

export interface ConsoleNavigation {
  /** Descriptors of the installed sections that owner packages contribute, keyed by section id. */
  contributions: Readonly<Record<ConsoleSectionId, ConsoleContributedSection>>
  /** Optional page actions and views available to this access, such as `workflow.start`. */
  operations: readonly string[]
  projectName?: string
  /** Installed sections that the access may only read. Their write actions are hidden. */
  readOnly: ConsoleSectionId[]
  /** The access may use only some installed sections. The Console then does not call other sections "not enabled". */
  scoped: boolean
  sections: ConsoleSectionId[]
  /** The route of the dev Setup endpoints. Only a development server sends it. */
  setup?: string
}

/** The Console path of `sections.list`. Views pass it as `sectionsBase`, and the navigation cache keys on it. */
export const consoleSectionsPath = "/_vitehub/api/sections"

const navigationRequests = new Map<string, Promise<ConsoleNavigation | undefined>>()
const navigationSubscribers = new Map<string, Set<(navigation: ConsoleNavigation) => void>>()
const navigationErrors = new Map<string, unknown>()
const navigationValues = new Map<string, ConsoleNavigation>()

/** Read an untrusted `sections.list` answer. Unknown sections and fields are left out. */
export function parseConsoleNavigation(value: unknown): ConsoleNavigation {
  // SAFETY: Reading an optional property is safe for every non-null JavaScript value; the property remains unknown until validated below.
  const response = value as { contributions?: unknown, operations?: unknown, projectName?: unknown, readOnly?: unknown, scoped?: unknown, sections?: unknown, setup?: unknown } | null | undefined
  const contributions: Record<ConsoleSectionId, ConsoleContributedSection> = {}
  for (const entry of Array.isArray(response?.contributions) ? response.contributions : []) {
    const section = parseConsoleContributedSection(entry)
    if (section && isConsoleSectionId(section.id) && !isConsoleBuiltinSectionId(section.id)) contributions[section.id] = section
  }
  const sections = Array.isArray(response?.sections)
    ? response.sections.filter((section): section is ConsoleSectionId =>
        isConsoleBuiltinSectionId(section) || (isConsoleSectionId(section) && Object.hasOwn(contributions, section)))
    : []
  return {
    contributions,
    operations: Array.isArray(response?.operations) ? response.operations.filter((name): name is string => typeof name === "string") : [],
    ...(typeof response?.projectName === "string" && response.projectName.trim()
      ? { projectName: response.projectName.trim() }
      : {}),
    readOnly: Array.isArray(response?.readOnly) ? response.readOnly.filter((section): section is ConsoleSectionId => isConsoleSectionId(section)) : [],
    scoped: response?.scoped === true,
    sections,
    ...(typeof response?.setup === "string" && response.setup.startsWith("/") && !response.setup.startsWith("//") ? { setup: response.setup } : {}),
  }
}

/** Returns the label, icon, description, and route name of a built-in or contributed section. */
export function resolveConsoleSectionDetails(
  navigation: Pick<ConsoleNavigation, "contributions"> | undefined,
  section: ConsoleSectionId,
): ConsoleSectionDetails | undefined {
  if (isConsoleBuiltinSectionId(section)) return consoleSectionDetails[section]
  const contributed = navigation && Object.hasOwn(navigation.contributions, section) ? navigation.contributions[section] : undefined
  return contributed
    ? { description: contributed.description, icon: contributed.icon, label: contributed.label, routeName: consoleSectionRouteName(section), ...contributed.view.kind === "console-app" ? { letter: contributed.label.charAt(0) } : {} }
    : undefined
}

let mcpAnnounced = false

function withMcpSection(navigation: ConsoleNavigation): ConsoleNavigation {
  return mcpAnnounced && !navigation.sections.includes("mcp") ? { ...navigation, sections: insertConsoleSection(navigation.sections, "mcp") } : navigation
}

/**
 * Show the MCP section in the navigation of `base`, and in every later answer, or stop. The app does not list it: the
 * Console server learns from the app's OAuth protected resource metadata that the app serves an MCP server.
 */
export function setConsoleMcpSection(base: string, announced: boolean): void {
  mcpAnnounced = announced
  const known = navigationValues.get(base)
  if (!known) return
  const sections = announced ? known.sections : known.sections.filter(section => section !== "mcp")
  seedConsoleNavigation(base, { ...known, sections })
}

export async function loadConsoleNavigation(base: string): Promise<ConsoleNavigation | undefined> {
  let request = navigationRequests.get(base)
  if (!request) {
    request = requestConsole(base)
      .then((value) => {
        navigationErrors.delete(base)
        const navigation = withMcpSection(parseConsoleNavigation(value))
        navigationValues.set(base, navigation)
        for (const subscriber of navigationSubscribers.get(base) || []) subscriber(navigation)
        return navigation
      })
      .catch((error: unknown) => {
        navigationRequests.delete(base)
        navigationErrors.set(base, error)
        return undefined
      })
    navigationRequests.set(base, request)
  }
  return await request
}

/**
 * Keep the navigation that `project.get` sent with the project, so the rail and the Overview show it without a
 * `sections.list` call. A newer answer, such as the answer of this visit after a stored one, replaces it, and the
 * subscribers get it when it changed.
 */
export function seedConsoleNavigation(base: string, answer: ConsoleNavigation): void {
  const navigation = withMcpSection(answer)
  const known = navigationValues.get(base)
  navigationErrors.delete(base)
  navigationRequests.set(base, Promise.resolve(navigation))
  navigationValues.set(base, navigation)
  if (known && JSON.stringify(known) === JSON.stringify(navigation)) return
  for (const subscriber of navigationSubscribers.get(base) || []) subscriber(navigation)
}

/**
 * Drop the navigation of `base` that a `project.get` answer gave, such as a stored one, when a newer answer has none.
 * The sections come from `sections.list` again, and the subscribers get them.
 */
export function reloadConsoleNavigation(base: string): void {
  if (!navigationValues.has(base)) return
  navigationRequests.delete(base)
  void loadConsoleNavigation(base)
}

/**
 * Whether a route shows a section that the navigation does not have, such as one that the access lost. The MCP page
 * says by itself that the app serves no MCP server, so a link to it works before the Console knows that.
 */
export function isConsoleSectionRevoked(section: unknown, navigation: Pick<ConsoleNavigation, "sections">): boolean {
  return isConsoleSectionId(section) && section !== "mcp" && !navigation.sections.includes(section)
}

/** Why the last navigation request of `base` failed, such as a 401 when no one is signed in. */
export function consoleNavigationError(base: string): unknown {
  return navigationErrors.get(base)
}

export function subscribeConsoleNavigation(
  base: string,
  subscriber: (navigation: ConsoleNavigation) => void,
): () => void {
  const subscribers = navigationSubscribers.get(base) || new Set()
  subscribers.add(subscriber)
  navigationSubscribers.set(base, subscribers)
  const known = navigationValues.get(base)
  if (known) subscriber(known)
  return () => {
    subscribers.delete(subscriber)
    if (subscribers.size === 0) navigationSubscribers.delete(base)
  }
}

export function createConsoleSectionLoader(base: string): () => Promise<ConsoleSectionId[] | undefined> {
  return async () => (await loadConsoleNavigation(base))?.sections
}

/**
 * Matches every path until the navigation response adds the routes of the contributed sections, so a deep link such
 * as `/queues` does not log a Vue Router "No match found" warning. It never renders: the guard of
 * `resolveConsoleSectionDeepLink` always sends the navigation on.
 */
export const consolePendingSectionRoute: RouteRecordRaw & { name: string } = {
  component: { render: () => null },
  name: "vitehub-console-pending-section",
  path: "/:pathMatch(.*)*",
}

/**
 * Router guard step for a path that only `consolePendingSectionRoute` matches. It waits for `addSectionRoutes`, then
 * sends the navigation to the real route, or to the Overview when the path is still unknown.
 */
export async function resolveConsoleSectionDeepLink(
  router: Router,
  to: RouteLocationNormalized,
  addSectionRoutes: () => Promise<void>,
): Promise<RouteLocationRaw | undefined> {
  if (to.name !== consolePendingSectionRoute.name) return undefined
  await addSectionRoutes()
  return router.resolve(to.fullPath).name === consolePendingSectionRoute.name ? { name: "vitehub-console" } : to.fullPath
}

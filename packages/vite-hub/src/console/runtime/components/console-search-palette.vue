<script setup lang="ts">
import { Command, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList, CommandPage, createCommandController } from "@ui-sdk/vue/command";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/vue/dialog";
import { useShortcut, useShortcutHint } from "@ui-sdk/vue/shortcuts";
import { Empty, Status } from "@vite-hub/ui";
import { useCollection } from "vite-hub/source/client";
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";

import type { CommandActionDetails, CommandPagesChangeReason, CommandQueryChangeReason } from "@ui-sdk/vue/command"
import type { ConsoleCommand, ConsoleCommandGroup } from "../client/command-search"
import { filterConsoleCommandGroups } from "../client/command-search"
import type { Collection } from "@vite-hub/source"
import type { ConsoleDocumentSearchResult, ConsoleDocumentState } from "../client/documents"
import type { ConsoleDocumentCollection } from "../definitions"
import type { AgentInvocationListItem } from "./invocation"
import type { ConsoleSectionId } from "../sections"
import { consoleAddablePrimitives, openConsoleAddPrimitive } from "../client/add-primitive"
import { consoleAppearanceKey, consoleAppearanceOptions, consoleAppearances, consoleDarkSchemeQuery } from "../client/appearance"
import { consoleDocumentDestination, consoleDocumentStateColor, consoleDocumentStateLabel, consoleErrorMessage, consolePublishMismatches, consoleSingularLabel, createConsoleDocumentsClient } from "../client/documents"
import { switchConsoleProject, useConsoleProjects } from "../client/project-session"
import { consoleProject } from "../client/project"
import { consoleProjectHost, consoleProjectName } from "../client/projects"
import { publishConsoleDocumentChanges } from "../client/publish"
import { loadConsoleKVPages, requestConsole } from "../client/request"
import {
  consoleSearchPaletteCacheTtlMs,
  deleteConsoleSearchPaletteCache,
  readConsoleSearchPaletteCache,
  writeConsoleSearchPaletteCache,
  type ConsoleDefinitionSearchItem,
  type ConsoleDocumentSearchSection,
  type ConsoleKVSearchItem,
} from "../client/search-palette-cache"
import { consoleNavigationError, loadConsoleNavigation, resolveConsoleSectionDetails } from "../client/sections"
import type { ConsoleNavigation } from "../client/sections"
import { recentTimestamp } from "../client/format"
import { useConsoleToast } from "../client/toast"
import { encodeAgentRouteParam, resolveConsoleRouteName, routableAgentName } from "../console-route"
import { parseConsoleSectionContent } from "../definitions"
import { consoleOverviewShortcut, consoleSectionDetails, consoleSectionPageRouteName, consoleSectionRouteName, consoleSectionShortcut, groupConsoleSections } from "../sections"
import ConsoleState from "./console-state.vue";
import Icon from "./console-icon.vue";
import ConsoleSectionIcon from "./console-section-icon.vue";
import { resolveConsoleAgentCatalog } from "./console-agent-list";
import { invocationStatusLabel } from "./invocation/agent-invocation-list";

interface ConsoleSearchFilter {
  search?: string;
}

interface ConsoleSearchItem {
  agentName?: string;
  context: string;
  excerpt?: string;
  id: string;
  status: AgentInvocationListItem["status"];
  updatedAt: string;
}

interface ConsoleDocumentSearchItem {
  collection: ConsoleDocumentCollection
  id: string
  section: ConsoleDocumentSearchSection
  state?: ConsoleDocumentState
  title: string
}

const pageKeywords: Readonly<Record<string, readonly string[]>> = {
  "document-dashboard": ["home", "overview", "stats", "activity", "scheduled", "schedule"],
  "document-settings": ["settings", "site", "config", "configuration", "preferences", "singleton"],
  "document-trash": ["trash", "deleted", "restore", "bin", "purge"],
  "media-library": ["images", "files", "uploads", "assets", "library"],
}

declare global {
  interface ViteHubCollectionMap {
    "vitehub-console-search": Collection<
      ConsoleSearchItem,
      ConsoleSearchFilter,
      ConsoleSearchFilter
    >;
  }
}

const props = defineProps<{
  actions?: ConsoleCommand[]
  extraGroups?: ConsoleCommandGroup[]
  agentNames?: string[]
  historicalAgentNames?: string[]
  agentsBase: string
  definitionsBase: string
  kvBase: string
  searchBase: string
  sectionsBase: string
}>()
const route = useRoute()
const router = useRouter()
const appearance = inject(consoleAppearanceKey, undefined)
const open = defineModel<boolean>("open", { default: false })
const searchTerm = ref("")
const debouncedSearchTerm = ref("")
const sections = ref<ConsoleSectionId[]>([])
const installedNavigation = shallowRef<ConsoleNavigation>()
const discoveredAgentNames = ref<string[]>([])
const discoveredHistoricalAgentNames = ref<string[]>([])
const definitionItems = ref<ConsoleDefinitionSearchItem[]>([])
const kvItems = ref<ConsoleKVSearchItem[]>([])
const kvSearchTruncated = ref(false)
const navigationLoading = ref(true)
const navigationError = shallowRef<{ error: unknown, retry: () => Promise<void> }>()
const sessionSearchEnabled = ref(false)
let navigationRequest: AbortController | undefined
let sessionRequest: AbortController | undefined
let searchTimer: ReturnType<typeof setTimeout> | undefined
const emit = defineEmits<{ changed: []; selectPage: []; selectSession: [] }>()
const toast = useConsoleToast()
const documentsBase = props.sectionsBase.replace(/\/sections$/, "/documents")
const documentSections = ref<ConsoleDocumentSearchSection[]>([])
const documentResults = ref<ConsoleDocumentSearchItem[]>([])
const documentSearchPending = ref(false)
const documentSearchError = ref<unknown>()
const publishingAll = ref(false)
let documentRequest: AbortController | undefined

const agentsEnabled = computed(() => sections.value.includes("agents"));
const availableAgentNames = computed(() => props.agentNames ?? discoveredAgentNames.value);
const availableHistoricalAgentNames = computed(() =>
  props.agentNames ? props.historicalAgentNames ?? [] : discoveredHistoricalAgentNames.value,
);
const inactiveSearchFilter: ConsoleSearchFilter = {};
const searchFilter = computed<ConsoleSearchFilter>(() => {
  if (!agentsEnabled.value || !sessionSearchEnabled.value) return inactiveSearchFilter;
  return debouncedSearchTerm.value ? { search: debouncedSearchTerm.value } : {};
});
const sessionSearch = useCollection("vitehub-console-search", {
  filter: searchFilter,
  immediate: false,
  limit: 12,
  request: async (_endpoint, options) => {
    const controller = new AbortController()
    sessionRequest = controller
    const abort = () => controller.abort()
    options.signal?.addEventListener("abort", abort, { once: true })
    try {
      return await requestConsole(props.searchBase, { ...options, signal: controller.signal })
    }
    finally {
      options.signal?.removeEventListener("abort", abort)
      if (sessionRequest === controller) sessionRequest = undefined
    }
  },
});
const sessionItems = computed<ConsoleCommand[]>(() =>
  sessionSearch.pending.value
    ? []
    : sessionSearch.items.value.map((item) => ({
        description: itemDescription(item),
        icon: "i-lucide-message-square-text",
        label: item.excerpt || (item.agentName ? `${item.agentName} session` : "Agent Invocation"),
        onSelect: () => selectSession(item),
      })),
)
const definitionSearchItems = computed<ConsoleCommand[]>(() =>
  definitionItems.value.map(item => ({
    description: `${item.details.label.slice(0, -1)} · ${item.file}`,
    icon: item.details.icon,
    label: item.name,
    kind: "section",
    onSelect: () => selectDefinition(item),
  })),
)
const kvSearchItems = computed<ConsoleCommand[]>(() =>
  kvItems.value.map(item => ({
    description: item.store,
    icon: consoleSectionDetails.kv.icon,
    kind: "section",
    label: item.key || "(empty key)",
    onSelect: () => selectKVKey(item),
  })),
)
const paletteError = computed(() => {
  if (navigationError.value && !navigationLoading.value)
    return { title: "Some Console results are unavailable", ...navigationError.value }
  if (documentSearchError.value)
    return { title: "Document search unavailable", error: documentSearchError.value, retry: () => searchDocuments(searchTerm.value.trim()) }
  if (agentsEnabled.value && sessionSearch.error.value && !sessionSearch.pending.value)
    return { title: "Session search unavailable", error: sessionSearch.error.value, retry: () => sessionSearch.refresh() }
})

function retrySearch() {
  command.focus()
  void paletteError.value?.retry()
}

function documentRoute(item: Pick<ConsoleDocumentSearchItem, "collection" | "id" | "section">) {
  return {
    name: resolveConsoleRouteName(route.name, consoleSectionRouteName(item.section.details.id)),
    params: { collection: item.collection.name, document: item.id.split("/") },
    query: {},
  }
}

function opensNewTab(event?: Event): boolean {
  const original: unknown = event instanceof CustomEvent ? Reflect.get(Object(event.detail), "originalEvent") : event
  return original instanceof KeyboardEvent || original instanceof MouseEvent ? original.metaKey || original.ctrlKey : false
}

async function openLocation(location: Parameters<typeof router.push>[0], event?: Event): Promise<void> {
  open.value = false
  if (opensNewTab(event)) {
    window.open(router.resolve(location).href, "_blank", "noopener")
    return
  }
  emit("selectPage")
  await router.push(location)
}

function documentItem(item: ConsoleDocumentSearchItem): ConsoleCommand {
  return {
    label: item.title,
    suffix: `${item.collection.label} · ${item.id}`,
    kind: "document",
    state: item.state,
    stateLabel: item.state ? consoleDocumentStateLabel(item.state) : undefined,
    onSelect: (event: Event) => void openLocation(documentRoute(item), event),
  }
}

const recentDocumentItems = computed<ConsoleDocumentSearchItem[]>(() => {
  const seen = new Set<string>()
  return documentSections.value.flatMap(section => (section.overview?.activity ?? []).flatMap((entry) => {
    if (entry.action === "remove") return []
    return entry.documents.flatMap((document) => {
      const collection = section.collections.find(candidate => candidate.name === document.collection)
      const key = `${section.details.id}:${document.collection}/${document.id}`
      if (!collection || seen.has(key)) return []
      seen.add(key)
      const change = section.overview?.collections.find(candidate => candidate.name === document.collection)?.changes.find(candidate => candidate.id === document.id)
      return [{ collection, id: document.id, section, state: change?.state ?? "published", title: document.title }]
    })
  })).slice(0, 5)
})

const pendingPublish = computed(() => documentSections.value.flatMap(section => (section.overview?.collections ?? []).flatMap((entry) => {
  const collection = section.collections.find(candidate => candidate.name === entry.name)
  return collection?.access.publish ? entry.changes.map(change => ({ change, collection, section })) : []
})))

async function publishAll(): Promise<void> {
  const targets = pendingPublish.value
  if (publishingAll.value || !targets.length) return
  open.value = false
  publishingAll.value = true
  try {
    let count = 0
    for (const section of new Set(targets.map(entry => entry.section))) {
      const client = createConsoleDocumentsClient(documentsBase, section.details.id)
      count += await publishConsoleDocumentChanges(client, targets.filter(entry => entry.section === section).map(entry => ({ change: entry.change, collection: entry.collection.name })))
    }
    toast.show({ title: count === 1 ? "Change published" : `${count} changes published` })
    deleteConsoleSearchPaletteCache(paletteCacheKey())
  }
  catch (publishError) {
    const moved = consolePublishMismatches(publishError)
    toast.error(moved ? "A draft changed after search loaded it. Open search and publish again." : `Couldn't publish. ${consoleErrorMessage(publishError, "Try again.")}`)
  }
  finally {
    publishingAll.value = false
    emit("changed")
  }
}

const contentActions = computed<ConsoleCommand[]>(() => [
  ...documentSections.value.flatMap(section => section.collections.filter(collection => collection.access.write && collection.kind !== "singleton").map((collection): ConsoleCommand => {
    const noun = consoleSingularLabel(collection)
    return {
      icon: "i-lucide-plus",
      keywords: ["create", "add", "write", "draft", collection.name, collection.label],
      label: `New ${noun === "Document" ? `${collection.label} document` : noun.toLowerCase()}`,
      onSelect: (event: Event) => void openLocation({
        name: resolveConsoleRouteName(route.name, consoleSectionRouteName(section.details.id)),
        params: { collection: collection.name, document: [] },
        query: { new: "1" },
      }, event),
    }
  })),
  ...(pendingPublish.value.length
    ? [{
        children: [
          {
            icon: "i-lucide-upload",
            label: pendingPublish.value.length === 1 ? "Publish 1 change" : `Publish ${pendingPublish.value.length} changes`,
            loading: publishingAll.value,
            onSelect: () => void publishAll(),
          },
          ...pendingPublish.value.map(({ change, collection, section }) => ({
            label: change.title,
            suffix: `${collection.label} · ${change.id}`,
            kind: "document",
            state: change.state,
            stateLabel: consoleDocumentStateLabel(change.state),
            onSelect: (event: Event) => void openLocation(change.state === "deleted"
              ? { name: resolveConsoleRouteName(route.name, consoleSectionRouteName(section.details.id)), params: { collection: collection.name, document: [] }, query: {} }
              : documentRoute({ collection, id: change.id, section }), event),
          })),
        ],
        icon: "i-lucide-upload",
        keywords: ["deploy", "release", "ship", "go live", "changes"],
        label: "Publish all changes",
        placeholder: "Review the changes, then publish…",
        suffix: String(pendingPublish.value.length),
      }]
    : []),
])

const themeActions = computed<ConsoleCommand[]>(() => appearance
  ? [
      {
        icon: "i-lucide-sun-moon",
        keywords: ["dark", "light", "mode", "appearance", "theme"],
        label: "Toggle theme",
        onSelect: () => {
          const dark = appearance.preference.value === "dark" || (appearance.preference.value === "system" && window.matchMedia(consoleDarkSchemeQuery).matches)
          appearance.select(dark ? "light" : "dark")
        },
      },
      {
        children: consoleAppearances.map(option => ({
          active: appearance.preference.value === option,
          icon: consoleAppearanceOptions[option].icon,
          label: consoleAppearanceOptions[option].label,
          onSelect: () => appearance.select(option),
        })),
        icon: consoleAppearanceOptions[appearance.preference.value].icon,
        keywords: ["appearance", "system", "dark", "light"],
        label: "Change theme…",
        placeholder: "Choose a theme…",
      },
    ]
  : [])

const projects = useConsoleProjects()
const projectActions = computed<ConsoleCommand[]>(() => projects.mode !== "embedded"
  ? [{
      children: [
        ...projects.projects.value.map(project => ({
          active: project.id === projects.current.value?.id,
          icon: project.id === projects.current.value?.id ? "i-lucide-check" : "i-lucide-box",
          label: consoleProjectName(project),
          suffix: consoleProjectHost(project),
          onSelect: () => {
            if (project.id !== projects.current.value?.id) switchConsoleProject(project.id)
          },
        })),
        { icon: "i-lucide-link", label: "Link project", onSelect: () => { projects.linkOpen.value = true } },
      ],
      icon: "i-lucide-arrow-left-right",
      keywords: ["project", "projects", "app", "link", "change"],
      label: "Switch project…",
      placeholder: "Choose a project…",
    }]
  : [])

const hasQuery = computed(() => Boolean(searchTerm.value.trim()))
const addPrimitiveItems = computed<ConsoleCommand[]>(() => {
  if (!installedNavigation.value) return []
  const add = (choice?: ConsoleSectionId) => {
    open.value = false
    openConsoleAddPrimitive(choice)
  }
  return [
    { icon: "i-lucide-plus", keywords: ["add", "enable", "install", "primitive", "vitehub add"], label: "Add primitive…", onSelect: () => add() },
    ...(hasQuery.value
      ? consoleAddablePrimitives(sections.value).map(entry => ({
          description: entry.pitch,
          icon: entry.icon,
          keywords: ["add", "enable", entry.id, ...(entry.feature ? [entry.feature] : [])],
          label: `Set up ${entry.label}`,
          kind: "section" as const,
          onSelect: () => add(entry.id),
        }))
      : []),
  ]
})

function documentSectionItems(section: ConsoleSectionId): ConsoleCommand[] {
  const entry = documentSections.value.find(candidate => candidate.details.id === section)
  const details = installedNavigation.value?.contributions[section]
  if (!details) return []
  return [
    ...(details.pages ?? []).filter(page => page.view.kind !== "document-settings" || entry?.collections.some(collection => consoleDocumentDestination(collection) === "settings")).map(page => ({
      icon: page.icon,
      keywords: [...pageKeywords[page.view.kind] ?? []],
      label: page.label,
      suffix: details.label,
      onSelect: (event: Event) => void openLocation(page.index
        ? { name: resolveConsoleRouteName(route.name, consoleSectionRouteName(section)), params: page.view.kind === "console-app" ? {} : { collection: "", document: [] }, query: {} }
        : { name: resolveConsoleRouteName(route.name, consoleSectionPageRouteName(section, page.id)), query: {} }, event),
    })),
    ...(entry?.collections ?? []).map((collection) => {
      const destination = consoleDocumentDestination(collection)
      return {
        icon: destination === "settings" ? "i-lucide-settings-2" : destination === "page" ? "i-lucide-file-text" : "i-lucide-files",
        keywords: [destination, destination === "collection" ? "documents" : "edit", collection.name, collection.path],
        label: collection.label,
        suffix: `${details.label} ${destination}`,
        onSelect: (event: Event) => void openLocation({
          name: resolveConsoleRouteName(route.name, consoleSectionRouteName(section)),
          params: { collection: collection.name, document: [] },
          query: {},
        }, event),
      }
    }),
  ]
}
const recentCommands = computed(() => recentDocumentItems.value.map(documentItem))
const groups = computed<ConsoleCommandGroup[]>(() => [
  ...props.extraGroups ?? [],
  ...(documentSections.value.length
    ? [{
        id: "documents",
        ignoreFilter: true,
        get items() { return debouncedSearchTerm.value ? documentCommands.value : [] },
        label: "Content",
      }]
    : []),
  ...(props.actions?.length || contentActions.value.length || projectActions.value.length || themeActions.value.length
    ? [{ id: "actions", items: [...props.actions ?? [], ...contentActions.value, ...projectActions.value, ...themeActions.value], label: "Actions" }]
    : []),
  {
    id: "go-to",
    items: [
      {
        icon: "i-lucide-gauge",
        kbds: [...consoleOverviewShortcut],
        keywords: ["home", "sections", "start"],
        label: "Overview",
        onSelect: () => selectPage("vitehub-console"),
      },
      ...groupConsoleSections(sections.value.map(id => ({ id }))).flat().flatMap(({ id: section }) => {
        const details = resolveConsoleSectionDetails(installedNavigation.value, section)
        const shortcut = consoleSectionShortcut(section)
        return details
          ? [{
              icon: details.icon,
              ...(shortcut ? { kbds: [...shortcut] } : {}),
              label: details.label,
              ...(details.letter ? { letter: details.letter } : {}),
              kind: "section",
              onSelect: () => selectPage(details.routeName),
            }, ...documentSectionItems(section)]
          : []
      }),
    ],
    label: "Go to",
  },
  ...(addPrimitiveItems.value.length
    ? [{ id: "add-primitive", items: addPrimitiveItems.value, label: "Add to this app" }]
    : []),
  ...(recentCommands.value.length
    ? [{
        id: "documents",
        ignoreFilter: true,
        get items() { return debouncedSearchTerm.value ? [] : recentCommands.value },
        label: "Recent documents",
      }]
    : []),
  ...(agentsEnabled.value && availableAgentNames.value.length
    ? [{
        id: "agents",
        items: availableAgentNames.value.map(name => ({
          icon: consoleSectionDetails.agents.icon,
          label: name,
          kind: "section",
          onSelect: () => selectAgent(name),
        })),
        label: "Agents",
      }]
    : []),
  ...(agentsEnabled.value && availableHistoricalAgentNames.value.length
    ? [{
        id: "historical-agents",
        items: availableHistoricalAgentNames.value.map(name => ({
          icon: "i-lucide-history",
          label: name,
          onSelect: () => selectAgent(name),
        })),
        label: "Invocation history",
      }]
    : []),
  ...(definitionSearchItems.value.length
    ? [{ id: "definitions", items: definitionSearchItems.value, label: "Definitions" }]
    : []),
  ...(kvSearchItems.value.length
    ? [{
        id: "kv",
        items: kvSearchItems.value,
        label: "KV keys",
      }]
    : []),
  ...(kvSearchTruncated.value
    ? [{
        id: "kv-status",
        ignoreFilter: true,
        items: [{ disabled: true, icon: "i-lucide-triangle-alert", label: "More matching keys may exist" }],
        label: "KV status",
      }]
    : []),
  ...(agentsEnabled.value
    ? [
        {
          id: "sessions",
          ignoreFilter: true,
          get items() { return sessionItems.value },
          get label() { return debouncedSearchTerm.value ? "Sessions" : "Recent sessions" },
        },
      ]
    : []),
])
const documentCommands = computed<ConsoleCommand[]>(() =>
  documentSearchPending.value && !documentResults.value.length
    ? [{ disabled: true, icon: "i-lucide-loader-circle", label: "Searching documents…" }]
    : documentResults.value.map(documentItem),
)
const loading = computed(() =>
  navigationLoading.value || documentSearchPending.value || (agentsEnabled.value && sessionSearch.pending.value),
)

function record(value: unknown): Record<string, unknown> | undefined {
  return value instanceof Object && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;
}

function itemDescription(item: ConsoleSearchItem): string {
  const age = recentTimestamp(item.updatedAt, Date.now());
  return [item.agentName, invocationStatusLabel(item.status), age === "now" ? "just now" : age, item.excerpt ? undefined : item.context]
    .filter(Boolean)
    .join(" · ");
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : []
}

async function loadDocumentSections(installed: ConsoleSectionId[], signal: AbortSignal): Promise<void> {
  const sections = installed.flatMap((section) => {
    const details = installedNavigation.value?.contributions[section]
    return details?.view.kind === "document-editor" ? [details] : []
  })
  const loaded = await Promise.all(sections.map(async (details): Promise<ConsoleDocumentSearchSection> => {
    const client = createConsoleDocumentsClient(documentsBase, details.id)
    const [content, overview] = await Promise.all([
      requestConsole(props.definitionsBase, { query: { section: details.id }, signal }).then(value => parseConsoleSectionContent(value, details.id)),
      client.overview({ activity: 10 }).catch(() => undefined),
    ])
    const entry: ConsoleDocumentSearchSection = { collections: content?.kind === "document-editor" ? [...content.collections] : [], details }
    if (overview) entry.overview = overview
    return entry
  }))
  if (signal.aborted) return
  documentSections.value = loaded
  if (debouncedSearchTerm.value) void searchDocuments(debouncedSearchTerm.value)
}

async function searchDocuments(term: string): Promise<void> {
  documentRequest?.abort()
  documentResults.value = []
  documentSearchError.value = undefined
  if (!term || !documentSections.value.length) {
    documentSearchPending.value = false
    return
  }
  const controller = new AbortController()
  documentRequest = controller
  documentSearchPending.value = true
  try {
    const found = await Promise.all(documentSections.value.map(async section => (await createConsoleDocumentsClient(documentsBase, section.details.id).search(term, { limit: 8, signal: controller.signal }))
      .flatMap((result: ConsoleDocumentSearchResult) => {
        const collection = section.collections.find(candidate => candidate.name === result.collection)
        return collection ? [{ collection, id: result.id, section, state: result.state, title: result.title }] : []
      })))
    if (documentRequest !== controller) return
    documentResults.value = found.flat()
  }
  catch (error) {
    if (error instanceof Object && "name" in error && error.name === "AbortError") return
    if (documentRequest === controller) documentSearchError.value = error
  }
  finally {
    if (documentRequest === controller) {
      documentRequest = undefined
      documentSearchPending.value = false
    }
  }
}

async function loadDefinitions(installed: ConsoleSectionId[], signal: AbortSignal): Promise<void> {
  const definitionSections = installed.flatMap((section) => {
    const details = resolveConsoleSectionDetails(installedNavigation.value, section)
    const catalog = section === "databases"
      || ["definition-catalog", "workspace-browser"].includes(installedNavigation.value?.contributions[section]?.view.kind ?? "")
    return details && catalog ? [{ details, section }] : []
  })
  const catalogs = await Promise.all(definitionSections.map(async ({ details, section }) => ({
    details,
    section,
    value: record(await requestConsole(props.definitionsBase, {
      query: { section },
      signal,
    })),
  })))
  if (signal.aborted) return
  definitionItems.value = catalogs.flatMap(({ details, section, value }) =>
    Array.isArray(value?.definitions)
      ? value.definitions.flatMap((entry) => {
          const definition = record(entry)
          return typeof definition?.name === "string"
            && typeof definition.file === "string"
            && typeof definition.source === "string"
            ? [{ details, file: definition.file, name: definition.name, section, source: definition.source }]
            : []
        })
      : [],
  )
}

async function loadKeys(installed: ConsoleSectionId[], signal: AbortSignal): Promise<void> {
  if (!installed.includes("kv")) return
  const query = { limit: 500 }
  const first = record(await requestConsole(props.kvBase, { query, signal }))
  const firstStore = typeof first?.store === "string" ? first.store : "default"
  const stores = strings(first?.stores)
  const remainingStores = stores.filter(store => store !== firstStore)
  const storesWithFirstPage = [firstStore, ...remainingStores]
  const results = await Promise.all(storesWithFirstPage.map((store, index) =>
    loadConsoleKVPages(props.kvBase, store, signal, index === 0 ? first : undefined, {
      limit: query.limit,
      maxKeys: 500,
      maxPages: 10,
    }),
  ))
  if (signal.aborted) return
  kvItems.value = results.flatMap(({ pages }, index) =>
    pages.flatMap(value => strings(value.keys).map(key => ({ key, store: storesWithFirstPage[index]! }))),
  )
  kvSearchTruncated.value = results.some(result => result.truncated)
}

async function loadAgentNames(installed: ConsoleSectionId[], signal: AbortSignal) {
  if (props.agentNames !== undefined || !installed.includes("agents")) return
  const catalog = resolveConsoleAgentCatalog(record(await requestConsole(props.agentsBase, { signal })))
  if (signal.aborted) return
  discoveredAgentNames.value = catalog.agents
  discoveredHistoricalAgentNames.value = catalog.historicalAgents
}

async function loadSources(sources: (typeof loadDefinitions)[], signal: AbortSignal, background = false) {
  if (!background) navigationLoading.value = true
  const results = await Promise.allSettled(sources.map(load => load(sections.value, signal)))
  if (signal.aborted) return
  const failure = results.find(result => result.status === "rejected")
  navigationError.value = failure ? {
    error: failure.reason,
    retry: () => loadSources(sources.filter((_, index) => results[index]?.status === "rejected"), signal),
  } : undefined
  if (!failure && installedNavigation.value) {
    writeConsoleSearchPaletteCache(paletteCacheKey(), {
      definitionItems: definitionItems.value,
      discoveredAgentNames: discoveredAgentNames.value,
      discoveredHistoricalAgentNames: discoveredHistoricalAgentNames.value,
      documentSections: documentSections.value,
      fetchedAt: Date.now(),
      kvItems: kvItems.value,
      kvSearchTruncated: kvSearchTruncated.value,
      navigation: installedNavigation.value,
      sections: sections.value,
    })
  }
  navigationLoading.value = false
}

async function selectPage(routeName: string): Promise<void> {
  open.value = false;
  emit("selectPage");
  await router.push({ name: resolveConsoleRouteName(route.name, routeName) });
}

async function selectAgent(name: string): Promise<void> {
  open.value = false;
  emit("selectSession");
  await router.push({
    name: resolveConsoleRouteName(route.name, "vitehub-console-agent"),
    params: { agent: encodeAgentRouteParam(name) },
  });
}

async function selectDefinition(item: ConsoleDefinitionSearchItem): Promise<void> {
  open.value = false
  await router.push({
    name: resolveConsoleRouteName(route.name, item.details.routeName),
    ...(item.details.routeName === consoleSectionDetails.databases.routeName
      ? { params: { database: item.name } }
      : { query: { definition: item.name } }),
  })
}

async function selectKVKey(item: ConsoleKVSearchItem): Promise<void> {
  open.value = false
  await router.push({
    name: resolveConsoleRouteName(route.name, consoleSectionDetails.kv.routeName),
    query: { key: item.key, store: item.store },
  })
}

async function selectSession(item: ConsoleSearchItem): Promise<void> {
  const agent = routableAgentName(item.agentName);
  open.value = false;
  emit("selectSession");
  await router.push(agent ? {
    name: resolveConsoleRouteName(route.name, "vitehub-console-invocation"),
    params: { agent: encodeAgentRouteParam(agent), invocation: item.id },
  } : { name: resolveConsoleRouteName(route.name, "vitehub-console-agents"), query: { invocation: item.id } });
}

watch(searchTerm, (value) => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = undefined
  if (!open.value) return
  searchTimer = setTimeout(() => {
    searchTimer = undefined
    if (open.value) debouncedSearchTerm.value = value.trim()
    if (open.value) void searchDocuments(debouncedSearchTerm.value)
  }, 150)
})

function paletteCacheKey(): string {
  const project = consoleProject()
  return `${project.origin}\0${project.base}\0${props.sectionsBase}\0${props.definitionsBase}\0${props.kvBase}\0${props.agentsBase}`
}

function clearSearchState(): void {
  discoveredAgentNames.value = []
  discoveredHistoricalAgentNames.value = []
  definitionItems.value = []
  kvItems.value = []
  kvSearchTruncated.value = false
  documentSections.value = []
  documentResults.value = []
  documentSearchError.value = undefined
}

watch(open, (value) => {
  if (!value) {
    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = undefined
    navigationRequest?.abort()
    sessionRequest?.abort()
    documentRequest?.abort()
    return
  }
  const cached = readConsoleSearchPaletteCache(paletteCacheKey())
  if (cached) {
    installedNavigation.value = cached.navigation
    sections.value = cached.sections
    discoveredAgentNames.value = cached.discoveredAgentNames
    discoveredHistoricalAgentNames.value = cached.discoveredHistoricalAgentNames
    definitionItems.value = cached.definitionItems
    kvItems.value = cached.kvItems
    kvSearchTruncated.value = cached.kvSearchTruncated
    documentSections.value = cached.documentSections
    documentResults.value = []
    documentSearchError.value = undefined
    navigationError.value = undefined
    navigationLoading.value = false
    const fresh = Date.now() - cached.fetchedAt < consoleSearchPaletteCacheTtlMs
    if (agentsEnabled.value) syncSessionSearch()
    if (!fresh) void loadSearch(true)
    return
  }
  clearSearchState()
  void loadSearch(false)
}, { immediate: true });

function syncSessionSearch(): void {
  const nextSearchTerm = searchTerm.value.trim()
  const searchChanged = debouncedSearchTerm.value !== nextSearchTerm
  debouncedSearchTerm.value = nextSearchTerm
  if (!sessionSearchEnabled.value) sessionSearchEnabled.value = true
  else if (!searchChanged) void sessionSearch.refresh()
}

async function loadSearch(background = false) {
  navigationRequest?.abort()
  navigationRequest = new AbortController()
  const { signal } = navigationRequest
  if (!background) navigationLoading.value = true
  const navigation = await loadConsoleNavigation(props.sectionsBase)
  if (signal.aborted) return
  if (!navigation) {
    if (!background) navigationError.value = { error: consoleNavigationError(props.sectionsBase), retry: () => loadSearch(false) }
    navigationLoading.value = false
    return
  }
  installedNavigation.value = navigation
  sections.value = [...new Set(navigation.sections)]
  void loadSources([loadAgentNames, loadDocumentSections, loadDefinitions, loadKeys], signal, background)
  if (!agentsEnabled.value || background) return;
  syncSessionSearch()
}

const filterTerm = ref(searchTerm.value)
let filterTimer: ReturnType<typeof setTimeout> | undefined
watch(searchTerm, (value) => {
  if (filterTimer) clearTimeout(filterTimer)
  filterTimer = setTimeout(() => {
    filterTimer = undefined
    filterTerm.value = value
  }, 100)
})

const command = createCommandController()
const pages = ref<string[]>([])
const inputRow = useTemplateRef<HTMLElement>("inputRow")

const commandValues = computed(() => {
  const values = new Map<ConsoleCommand, string>()
  const commands = new Map<string, ConsoleCommand>()
  const add = (item: ConsoleCommand, value: string) => {
    values.set(item, value)
    commands.set(value, item)
    item.children?.forEach((child, index) => add(child, `${value}/${index}`))
  }
  for (const group of groups.value) group.items.forEach((item, index) => add(item, `${group.id}:${index}`))
  return { commands, values }
})
const valueOf = (item: ConsoleCommand) => commandValues.value.values.get(item) ?? item.label
const currentPage = computed(() => {
  const value = pages.value.at(-1)
  return value === undefined ? undefined : commandValues.value.commands.get(value)
})
const filterGroups = computed<ConsoleCommandGroup[]>(() => {
  const page = currentPage.value
  return page ? [{ id: valueOf(page), items: page.children ?? [], label: page.label }] : groups.value
})
const shownGroups = computed(() => filterConsoleCommandGroups(filterGroups.value, filterTerm.value, { keywords: true, preserveGroupOrder: true, tokens: true }))
const shownCommands = computed(() => shownGroups.value.flatMap(group => group.items))
const placeholder = computed(() => currentPage.value?.placeholder ?? "Search the Console…")

watch(shownGroups, () => {
  void nextTick(() => {
    const first = shownCommands.value.find(item => !item.disabled)
    if (first) command.setValue(valueOf(first))
  })
})

function runCommand(value: string, details: CommandActionDetails): void {
  const item = commandValues.value.commands.get(value)
  if (!item || item.disabled || item.children?.length) return
  item.onSelect?.(details.event)
  open.value = false
  searchTerm.value = ""
}

function onQueryChange(_query: string, details: { reason: CommandQueryChangeReason, cancel: () => void }): void {
  if (details.reason === "escape-key") {
    details.cancel()
    open.value = false
  }
  else if (details.reason === "back") details.cancel()
}

function onPagesChange(_pages: string[], details: { reason: CommandPagesChangeReason, cancel: () => void }): void {
  if (details.reason !== "escape-key") return
  details.cancel()
  open.value = false
}

function back(): void {
  command.pop()
  command.setQuery("")
  command.focus()
}

function onInputKeydown(event: KeyboardEvent): void {
  if ((event.key !== "Home" && event.key !== "End") || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
  const enabled = shownCommands.value.filter(item => !item.disabled)
  const target = event.key === "Home" ? enabled[0] : enabled.at(-1)
  if (!target) return
  event.preventDefault()
  command.setValue(valueOf(target))
}

useShortcut("mod+k", () => { open.value = false }, () => ({ allowInInput: true, layer: inputRow.value }))

let returnFocus: Element | null = null
watch(open, (value) => {
  if (value) returnFocus = "document" in globalThis ? document.activeElement : null
  else pages.value = []
}, { flush: "sync", immediate: true })
const finalFocus = () => (returnFocus instanceof HTMLElement && returnFocus.isConnected ? returnFocus : undefined)

function openHighlightedInNewTab(event: KeyboardEvent): void {
  if (!open.value || event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.isComposing) return
  const highlighted = inputRow.value?.closest('[data-slot="command"]')?.querySelector('[role="option"][data-highlighted]')
  if (!(highlighted instanceof HTMLElement)) return
  event.preventDefault()
  event.stopPropagation()
  highlighted.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: event.ctrlKey, metaKey: event.metaKey }))
}

const kbdClass = "inline-flex items-center justify-center rounded-sm border-0 bg-default px-1 py-0 font-sans text-xs font-medium text-default uppercase ring ring-inset ring-accented"
const footerKbdClass = [kbdClass, "h-4 min-w-[16px]"]
const { text: modKey } = useShortcutHint("mod")

const browserWindow = (): Window | undefined => ("window" in globalThis ? window : undefined)

onMounted(() => {
  browserWindow()?.addEventListener("keydown", openHighlightedInNewTab, true)
});

onBeforeUnmount(() => {
  browserWindow()?.removeEventListener("keydown", openHighlightedInNewTab, true);
  navigationRequest?.abort();
  sessionRequest?.abort();
  documentRequest?.abort();
  if (searchTimer) clearTimeout(searchTimer);
  if (filterTimer) clearTimeout(filterTimer);
});
</script>

<template>
  <!--
    A ui-sdk scope root. The dialog renders here, in the top layer, so the kit styles reach it. The palette is read, so it
    and its backdrop open and close at once (docs/design/motion.md). Results change at once as the person types: they
    are read, and a list that moves on each key would delay the reading.
  -->
  <div class="ui-sdk contents">
    <Dialog v-model:open="open">
      <DialogBackdrop class="fixed inset-0 bg-black/40 dark:bg-black/60" />
      <DialogContent
        :final-focus="finalFocus"
        initial-focus="input"
        class="vitehub-console__search-dialog fixed top-4 left-1/2 m-0 flex max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 flex-col gap-0 overflow-hidden rounded-xl border-0 bg-default p-0 text-sm/6 text-default shadow-(--vh-shadow-dialog) sm:max-h-[calc(100dvh-4rem)] sm:max-w-3xl"
        :class="shownGroups.length ? 'h-full sm:h-(--search-height)' : 'h-fit'"
      >
        <DialogTitle class="sr-only">Search console</DialogTitle>
        <DialogDescription class="sr-only">Run actions and search pages, documents, Agents, definitions, KV keys, and sessions.</DialogDescription>
        <Command
          v-model:query="searchTerm"
          v-model:pages="pages"
          :controller="command"
          :filter="false"
          :loop="false"
          class="flex min-h-0 w-auto max-w-none flex-1 flex-col divide-y divide-default rounded-none border-0 bg-transparent text-sm"
          :on-action="runCommand"
          @query-change="onQueryChange"
          @pages-change="onPagesChange"
        >
          <div ref="inputRow" class="relative m-0 inline-flex items-center p-0">
            <span class="absolute inset-y-0 start-0 flex items-center ps-2.5">
              <button v-if="pages.length" type="button" aria-label="Back" class="inline-flex items-center rounded-md p-0 text-xs text-muted hover:text-default" @click="back">
                <Icon name="i-lucide-arrow-left" class="size-4 shrink-0 opacity-80" />
              </button>
              <Icon v-else-if="loading" name="i-lucide-loader-circle" class="size-4 shrink-0 animate-spin text-dimmed opacity-80" />
              <Icon v-else name="i-lucide-search" class="size-4 shrink-0 text-dimmed opacity-80" />
            </span>
            <CommandInput
              aria-label="Search the Console"
              :placeholder="placeholder"
              autocomplete="off"
              class="h-12 w-full appearance-none rounded-md border-0 bg-transparent px-2.5 py-1.5 ps-8 pe-8 text-sm/4 text-highlighted placeholder:text-dimmed pointer-coarse:text-base"
              @keydown="onInputKeydown"
            />
            <span class="absolute inset-y-0 end-0 flex items-center pe-2.5">
              <DialogClose aria-label="Close" class="inline-flex h-auto items-center gap-1.5 rounded-md border-0 bg-transparent p-1.5 text-xs font-medium text-default transition-colors hover:bg-elevated active:bg-elevated motion-reduce:transition-none">
                <Icon name="i-lucide-x" class="size-4 shrink-0 opacity-80" />
              </DialogClose>
            </span>
          </div>
          <div class="relative flex flex-1 flex-col overflow-y-auto">
            <div v-if="paletteError" class="shrink-0 p-2">
              <ConsoleState compact :title="paletteError.title" :error="paletteError.error" :retry="retrySearch" />
            </div>
            <CommandList v-show="shownGroups.length" aria-label="Results" class="relative max-h-none flex-1 scroll-py-1 overflow-y-auto p-0">
              <CommandPage :key="pages.at(-1) ?? ''" :value="pages.at(-1)">
                <CommandGroup v-for="group in shownGroups" :key="group.id" class="isolate p-1">
                  <CommandGroupLabel class="p-1.5 text-xs font-semibold text-highlighted">{{ group.label }}</CommandGroupLabel>
                  <CommandItem
                    v-for="item in group.items"
                    :key="valueOf(item)"
                    :value="valueOf(item)"
                    :label="item.label"
                    :disabled="item.disabled"
                    :page="item.children?.length ? valueOf(item) : undefined"
                    class="group relative isolate flex min-h-0 w-full items-start gap-1.5 rounded-none bg-transparent p-1.5 text-sm outline-none select-none before:absolute before:inset-px before:z-[-1] before:rounded-md data-disabled:cursor-not-allowed data-disabled:opacity-75 data-highlighted:bg-transparent"
                    :class="item.active ? 'text-highlighted before:bg-elevated' : 'text-default transition-colors data-highlighted:not-data-disabled:text-highlighted'"
                  >
                    <!--
                      The highlight. Each row has one and shows it while it is highlighted, so the select effect of the
                      motion layer moves it from the old row to the new one.
                    -->
                    <span v-if="!item.active" data-motion-indicator aria-hidden="true" class="pointer-events-none absolute inset-px z-[-1] rounded-md bg-elevated/50 opacity-0 group-data-highlighted:not-group-data-disabled:opacity-100" />
                    <!-- Documents lead with their state dot, as in the Content list. The label next to it is for screen readers. -->
                    <span v-if="item.kind === 'document'" class="flex size-5 shrink-0 items-center justify-center">
                      <Status :tone="consoleDocumentStateColor(item.state ?? 'draft')" />
                      <span v-if="item.stateLabel" class="sr-only">{{ item.stateLabel }}</span>
                    </span>
                    <Icon v-else-if="item.loading" name="i-lucide-loader-circle" class="size-4 shrink-0 animate-spin text-dimmed" />
                    <!-- Section commands show the same section icon as the rail and the Overview. -->
                    <ConsoleSectionIcon v-else-if="item.kind === 'section' && item.icon" :icon="item.icon" :letter="item.letter" class="size-4 shrink-0" />
                    <Icon v-else-if="item.icon" :name="item.icon" class="size-4 shrink-0 transition-colors" :class="item.active ? 'text-default' : 'text-dimmed group-data-highlighted:not-group-data-disabled:text-default'" />
                    <span class="flex min-w-0 flex-1 flex-col text-start">
                      <span class="space-x-1 wrap-anywhere text-dimmed">
                        <span class="text-highlighted">{{ item.label }}</span>
                        <span v-if="item.suffix" class="text-dimmed">{{ item.suffix }}</span>
                      </span>
                      <span v-if="item.description" class="truncate text-muted">{{ item.description }}</span>
                    </span>
                    <span class="ms-auto inline-flex items-center gap-1.5">
                      <Icon v-if="item.children?.length" name="i-lucide-chevron-right" class="size-5 shrink-0" />
                      <span v-else-if="item.kbds?.length" class="hidden shrink-0 items-center gap-0.5 lg:inline-flex">
                        <kbd v-for="key in item.kbds" :key="key" :class="[kbdClass, 'h-5 min-w-[20px]']">{{ key }}</kbd>
                      </span>
                    </span>
                  </CommandItem>
                </CommandGroup>
              </CommandPage>
            </CommandList>
            <template v-if="!shownGroups.length && !paletteError">
              <p v-if="loading" role="status" class="p-4 text-center text-sm text-muted">Searching…</p>
              <Empty v-else size="sm" title="No matches" :description="searchTerm.trim() ? 'Try a page, document, Agent, definition, key, or session.' : 'No Console results are available yet.'">
                <template #icon><Icon name="i-lucide-search-x" /></template>
              </Empty>
            </template>
          </div>
          <div v-if="shownGroups.length" class="vitehub-console__search-footer px-3 py-2">
            <span><kbd :class="footerKbdClass">↑</kbd><kbd :class="footerKbdClass">↓</kbd> Navigate</span>
            <span><kbd :class="footerKbdClass">↵</kbd> Select</span>
            <span><kbd :class="footerKbdClass">{{ modKey }}</kbd><kbd :class="footerKbdClass">↵</kbd> New tab</span>
            <span><kbd :class="footerKbdClass">⌫</kbd> Back</span>
            <span><kbd :class="footerKbdClass">Esc</kbd> Close</span>
            <span class="vitehub-console__search-footer-end"><kbd :class="footerKbdClass">g</kbd> then a key to go to a page</span>
          </div>
        </Command>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style>
@media (min-width: 40rem) {
  .vitehub-console__search-dialog {
    --search-height: calc(112 * var(--spacing));
    top: max(8 * var(--spacing), (100dvh - var(--search-height)) / 2);
  }
}

.vitehub-console__search-footer {
  align-items: center;
  color: var(--ui-text-dimmed);
  display: flex;
  flex-wrap: wrap;
  font-size: 0.75rem;
  gap: 1rem;
  width: 100%;
}

@media (pointer: coarse) {
  .vitehub-console__search-footer {
    display: none;
  }
}

.vitehub-console__search-footer > span {
  align-items: center;
  display: inline-flex;
  gap: 0.25rem;
}

.vitehub-console__search-footer-end {
  margin-inline-start: auto;
}
</style>

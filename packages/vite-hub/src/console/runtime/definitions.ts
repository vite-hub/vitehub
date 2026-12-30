import type { ViteHubConsoleDocumentComponent } from "@vite-hub/internal/console"
import { isConsoleComponentEntry, parseConsoleViewSpec, type ConsoleViewSpec } from "@vite-hub/internal/console-view-spec"

export interface ConsoleViewerBundle {
  section: string
  entry: string
  code: string
  css: string
}

export const consoleViewerMaxBytes: number = 1024 * 1024

export function parseConsoleViewer(value: unknown, section: string, entry: string): ConsoleViewerBundle | undefined {
  const bundle = record(value)
  if (bundle?.section !== section || bundle.entry !== entry || !text(bundle.code) || typeof bundle.css !== "string") return
  if (new Blob([bundle.code, bundle.css]).size > consoleViewerMaxBytes) return
  return { section, entry, code: bundle.code, css: bundle.css }
}

export interface ConsoleDefinitionField {
  label: string
  value: string
}

export interface ConsoleDefinitionSummary {
  fields: readonly ConsoleDefinitionField[]
  file: string
  name: string
  source: string
  /** The Console can run this manual Schedule Definition. */
  runnable?: boolean
}

export interface ConsoleRecordColumn {
  /** The table filters by the values of this column. */
  filter?: boolean
  key: string
  label: string
}

export interface ConsoleRecordActivity {
  author: string
  at: string
  text: string
}

export interface ConsoleRecord {
  cells: Readonly<Record<string, string>>
  fields: readonly ConsoleDefinitionField[]
  id: string
  /** The Console can run this record when it represents a runnable Schedule Definition. */
  runnable?: boolean
  /** Where the record lives in the app. `href` is an app path or an `https:` URL. */
  link?: { href: string, label: string }
  /** Entries in time order, such as the comments of a thread. */
  activity?: readonly ConsoleRecordActivity[]
}

export type ConsoleOperationTone = "error" | "info" | "neutral" | "success" | "warning"

export interface ConsoleOperationColumn {
  format?: "datetime" | "excerpt" | "status" | "switch"
  key: string
  label: string
  secondary?: string
  /** The tone of each value of a `status` column. */
  tones?: Readonly<Record<string, ConsoleOperationTone>>
  /** The operation that a `switch` column calls, and its input keys as dot paths of the item. */
  switch?: { operation: string, input: Readonly<Record<string, string>> }
}

export interface ConsoleOperationFilter {
  id: string
  input: Readonly<Record<string, unknown>>
  label: string
}

/** Mirrors `ViteHubConsoleOperationAction`. */
export interface ConsoleOperationAction {
  confirm?: string
  input: Readonly<Record<string, string>>
  label: string
  operation: string
  resume?: true
  tab?: true
  when?: Readonly<Record<string, readonly string[]>>
}

/** Mirrors `ViteHubConsoleSpecDetail`. */
export interface ConsoleSpecDetail {
  kind: "spec"
  version: 1
  operation: string
  spec: ConsoleViewSpec
}

/** Mirrors `ViteHubConsoleOperationView`. */
export interface ConsoleOperationView {
  actionCommand?: string
  actions?: readonly ConsoleOperationAction[]
  columns: readonly ConsoleOperationColumn[]
  detail?: { kind: "comment-thread" } | ConsoleSpecDetail
  filters?: readonly ConsoleOperationFilter[]
  kind: "operation-view"
  component?: string
  layout?: "entries"
  link?: { label?: string, template: string, when?: { equals: string, path: string } }
  notice: string
  operation: string
  pagination?: { limit: number, cursor: Readonly<Record<string, string>> }
}

export type ConsoleSectionView =
  | ConsoleOperationView
  | { kind: "console-app", notice: string }
  | { kind: "auth-management"; notice: string }
  | { kind: "webhooks", notice: string, personalOnly?: boolean, personalReadOnly?: boolean }
  | { kind: "analytics", notice: string }
  | { kind: "definition-catalog", notice: string }
  | { kind: "workspace-browser", notice: string }
  | { columns: readonly ConsoleRecordColumn[], kind: "record-table", notice: string }
  | { kind: "document-editor", notice: string }

/** What the signed-in user may do with one collection. It mirrors `ViteHubConsoleDocumentAccess`. */
export interface ConsoleDocumentAccess {
  read: boolean
  write: boolean
  publish: boolean
}

/** One editable collection. It mirrors `ViteHubConsoleDocumentCollection`. */
export interface ConsoleDocumentCollection {
  access: ConsoleDocumentAccess
  label: string
  /** Name of one document, such as `Person`. Without it, the Console makes `label` singular. */
  singularLabel?: string
  name: string
  path: string
  /** Every glob of the collection, when it has several. The new-document form offers a folder for each. */
  paths?: readonly string[]
  schema: Record<string, unknown>
  titleField?: string
  /** The order that the list starts with. */
  sort?: { field: string, direction: "asc" | "desc" }
  /** Comark components that bodies may use, for the body editor's insert menu. */
  components?: readonly ConsoleDocumentComponent[]
  /** `singleton` for one document at a fixed path, which the editor opens without a list. */
  kind?: "documents" | "singleton"
  /** The id of the one document when `kind` is `singleton`. */
  document?: string
  /** A singleton can have a page URL that depends on its fields. */
  routable?: boolean
  /** The page of a singleton with a fixed `url`, such as `/about`. The sidebar lists these singletons as pages. */
  url?: string
  /** `json` and `yaml` documents have fields only, without a Markdown body. */
  format?: "markdown" | "json" | "yaml"
  /** Locales of a translated collection, source locale first. The editor offers a locale switcher. */
  locales?: readonly string[]
}

/** A Comark component that document bodies may use, as the project's Console connection describes it. */
export type ConsoleDocumentComponent = ViteHubConsoleDocumentComponent

const componentPropTypes = ["boolean", "file", "image", "json", "number", "string"] as const

function parseConsoleDocumentComponents(value: unknown): ConsoleDocumentComponent[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const component = record(entry)
    if (!component || !text(component.name) || !/^[a-z][a-z0-9-]*$/.test(component.name)) return []
    const props: ConsoleDocumentComponent["props"] = {}
    for (const [name, prop] of Object.entries(record(component.props) ?? {})) {
      const hints = record(prop)
      if (!hints) continue
      const type = componentPropTypes.find(entry => entry === hints.type)
      if (!type) continue
      const entry: ConsoleDocumentComponent["props"][string] = { type }
      if (hints.default !== undefined) entry.default = hints.default
      if (text(hints.description)) entry.description = hints.description
      if (type === "string" && Array.isArray(hints.options) && hints.options.every(text)) entry.options = hints.options
      const store = hints.store
      if ((type === "file" || type === "image") && text(store)) entry.store = store
      props[name] = entry
    }
    const parsed: ConsoleDocumentComponent = {
      kind: component.kind === "inline" ? "inline" : "block",
      label: text(component.label) ? component.label : component.name,
      name: component.name,
      props,
    }
    if (text(component.description)) parsed.description = component.description
    if (parsed.kind === "block" && text(component.template)) parsed.template = component.template
    return [parsed]
  })
}

/** A view that the Console renders for a section page. It mirrors `ViteHubConsoleSectionPageView`. */
export type ConsoleSectionPageView = { kind: "console-app" } | { kind: "document-dashboard" } | { kind: "document-settings" } | { kind: "document-trash" } | { kind: "media-library" }

/**
 * A page next to the main view of a section. It mirrors `ViteHubConsoleSectionPage` after the host dropped the pages
 * whose required sections the project does not enable.
 */
export interface ConsoleSectionPage {
  group?: string
  icon: string
  id: string
  /** The page opens at the section root. */
  index?: boolean
  label: string
  view: ConsoleSectionPageView
}

/** Serializable descriptor of a Console section that an owner package contributes. */
export interface ConsoleContributedSection {
  description: string
  icon: string
  id: string
  label: string
  /** Pages next to the main view, in sidebar order. */
  pages?: readonly ConsoleSectionPage[]
  view: ConsoleSectionView
}

export type ConsoleSectionContent =
  | { kind: "console-app" }
  | { kind: "operation-view" }
  | { kind: "auth-management" }
  | { kind: "webhooks" }
  | { kind: "analytics" }
  | { definitions: readonly ConsoleDefinitionSummary[], kind: "definition-catalog" }
  | { kind: "record-table", records: readonly ConsoleRecord[] }
  | { collections: readonly ConsoleDocumentCollection[], kind: "document-editor", setup?: ConsoleDocumentSetup, tenants?: readonly string[] }

/** A fix that the owner names for a feature the project lacks. It mirrors `ViteHubConsoleDocumentHint`. */
export interface ConsoleDocumentHint {
  /** Text in backticks shows as code. */
  message: string
  docs?: string
}

/** What the project lacks for some editor features. It mirrors `ViteHubConsoleDocumentSetup`. */
export interface ConsoleDocumentSetup {
  /** The project has GitHub Sources but no document collections. */
  sourceHeadsOnly?: true
  /** No user can read anything because the owner has no access policy. */
  access?: ConsoleDocumentHint
  /** Nothing runs scheduled publishes. */
  schedule?: ConsoleDocumentHint
  /** Live co-editing: the Realtime Definition whose rooms are `<collection>/<id>`, or why the host cannot run it. */
  live?: { definition: string, signed?: true } | { unavailable: string }
}

/** Reads the records of one section on each Console request. It mirrors `ViteHubConsoleRuntimeRecordReader`. */
export type ConsoleRuntimeRecordReader = () => readonly ConsoleRecord[] | Promise<readonly ConsoleRecord[]>

/**
 * Section data for one project: descriptors of contributed sections, the build-time content of each section, and the
 * request-time readers of record-table sections.
 */
export interface ConsoleSectionCatalog {
  content: Readonly<Record<string, ConsoleSectionContent>>
  readers?: Readonly<Record<string, ConsoleRuntimeRecordReader>>
  sections: readonly ConsoleContributedSection[]
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value instanceof Object && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined
}

function text(value: unknown): value is string {
  return typeof value === "string"
}

export function parseConsoleDefinitionFields(value: unknown): ConsoleDefinitionField[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const field = record(entry)
    return text(field?.label) && text(field.value) ? [{ label: field.label, value: field.value }] : []
  })
}

const operationTones: ReadonlySet<string> = new Set<ConsoleOperationTone>(["error", "info", "neutral", "success", "warning"])

function parseOperationDetail(value: unknown, section: string): ConsoleOperationView["detail"] {
  const detail = record(value)
  if (detail?.kind === "comment-thread") return { kind: "comment-thread" }
  if (detail?.kind !== "spec" || detail.version !== 1 || !text(detail.operation) || !detail.operation.startsWith(`${section}.`)) return
  const spec = parseConsoleViewSpec(detail.spec)
  if (spec) return { kind: "spec", operation: detail.operation, spec, version: 1 }
}

function parseConsoleOperationView(view: Record<string, unknown>, section: string): ConsoleOperationView | undefined {
  if (!text(view.operation) || !Array.isArray(view.columns) || !text(view.notice)) return undefined
  const columns = view.columns.flatMap((entry): ConsoleOperationColumn[] => {
    const column = record(entry)
    if (!text(column?.key) || !text(column.label)) return []
    const toggle = record(column.switch)
    const toggleInput = Object.entries(record(toggle?.input) ?? {}).filter((entry): entry is [string, string] => text(entry[1]))
    const format = column.format === "datetime" || column.format === "excerpt" || column.format === "status" || (column.format === "switch" && text(toggle?.operation)) ? column.format : undefined
    const tones = format === "status" ? record(column.tones) : undefined
    return [{
      key: column.key,
      label: column.label,
      ...(format ? { format } : {}),
      ...(text(column.secondary) ? { secondary: column.secondary } : {}),
      ...(tones ? { tones: Object.fromEntries(Object.entries(tones).filter((entry): entry is [string, ConsoleOperationTone] => operationTones.has(String(entry[1])))) } : {}),
      ...(format === "switch" && text(toggle?.operation) ? { switch: { input: Object.fromEntries(toggleInput), operation: toggle.operation } } : {}),
    }]
  })
  if (view.component !== undefined && (!columns.length || !view.operation.startsWith(`${section}.`))) return
  const filters = Array.isArray(view.filters)
    ? view.filters.flatMap((entry): ConsoleOperationFilter[] => {
        const filter = record(entry)
        return text(filter?.id) && text(filter.label) && record(filter.input) ? [{ id: filter.id, input: { ...record(filter.input) }, label: filter.label }] : []
      })
    : []
  const actions = Array.isArray(view.actions)
    ? view.actions.flatMap((entry): ConsoleOperationAction[] => {
        const action = record(entry)
        if (!text(action?.label) || !text(action.operation)) return []
        const input = Object.entries(record(action.input) ?? {}).filter((entry): entry is [string, string] => text(entry[1]))
        const when = Object.entries(record(action.when) ?? {}).flatMap(([path, values]): Array<[string, string[]]> => Array.isArray(values) ? [[path, values.filter(text)]] : [])
        return [{
          input: Object.fromEntries(input),
          label: action.label,
          operation: action.operation,
          ...(text(action.confirm) ? { confirm: action.confirm } : {}),
          ...(action.resume === true ? { resume: true as const } : {}),
          ...(action.tab === true ? { tab: true as const } : {}),
          ...(when.length ? { when: Object.fromEntries(when) } : {}),
        }]
      })
    : []
  const detail = parseOperationDetail(view.detail, section)
  const link = record(view.link)
  const when = record(link?.when)
  const pagination = record(view.pagination)
  const cursor = record(pagination?.cursor)
  const cursorPaths = Object.entries(cursor ?? {}).filter((entry): entry is [string, string] => text(entry[1]))
  return {
    columns,
    kind: "operation-view",
    notice: view.notice,
    operation: view.operation,
    ...(isConsoleComponentEntry(view.component) && !detail && !actions.length && !link && !filters.length && !pagination && !columns.some(column => column.switch) ? { component: view.component } : {}),
    ...(view.layout === "entries" && !detail && !actions.length && !link && columns.length && columns.every(column => !column.format) ? { layout: view.layout } : {}),
    ...(typeof pagination?.limit === "number" && Number.isInteger(pagination.limit) && pagination.limit > 0 && cursorPaths.length
      ? { pagination: { limit: pagination.limit, cursor: Object.fromEntries(cursorPaths) } }
      : {}),
    ...(filters.length ? { filters } : {}),
    ...(text(view.actionCommand) ? { actionCommand: view.actionCommand } : {}),
    ...(actions.length ? { actions } : {}),
    ...(detail ? { detail } : {}),
    ...(text(link?.template) ? { link: { template: link.template, ...(text(link.label) ? { label: link.label } : {}), ...(text(when?.path) && text(when.equals) ? { when: { equals: when.equals, path: when.path } } : {}) } } : {}),
  }
}

function parseConsoleSectionView(value: unknown, section: string): ConsoleSectionView | undefined {
  const view = record(value)
  if (!text(view?.notice)) return undefined
  if (view.kind === "webhooks") {
    return {
      kind: view.kind,
      notice: view.notice,
      ...view.personalOnly === true ? { personalOnly: true } : {},
      ...typeof view.personalReadOnly === "boolean" ? { personalReadOnly: view.personalReadOnly } : {},
    }
  }
  if (
    view.kind === "console-app" ||
    view.kind === "analytics" ||
    view.kind === "auth-management" ||
    view.kind === "definition-catalog" ||
    view.kind === "document-editor" ||
    view.kind === "workspace-browser"
  )
    return { kind: view.kind, notice: view.notice }
  if (view.kind === "operation-view") return parseConsoleOperationView(view, section)
  if (view.kind !== "record-table" || !Array.isArray(view.columns)) return undefined
  const columns = view.columns.flatMap((entry) => {
    const column = record(entry)
    if (!text(column?.key) || !text(column.label)) return []
    return [column.filter === true ? { filter: true, key: column.key, label: column.label } : { key: column.key, label: column.label }]
  })
  return { columns, kind: "record-table", notice: view.notice }
}

const pageViewKinds: ReadonlySet<unknown> = new Set<ConsoleSectionPageView["kind"]>(["console-app", "document-dashboard", "document-settings", "document-trash", "media-library"])
const pageIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

function parseConsoleSectionPages(value: unknown, kind: ConsoleSectionView["kind"]): ConsoleSectionPage[] {
  if (!Array.isArray(value)) return []
  const pages: ConsoleSectionPage[] = []
  for (const entry of value) {
    const page = record(entry)
    const view = record(page?.view)
    if (!page || !text(page.id) || !pageIdPattern.test(page.id) || !text(page.label) || !text(page.icon) || !pageViewKinds.has(view?.kind)) continue
    if ((kind === "console-app") !== (view?.kind === "console-app")) continue
    if (pages.some(candidate => candidate.id === page.id)) continue
    // SAFETY: `pageViewKinds` holds exactly the page view kinds.
    const parsed: ConsoleSectionPage = { icon: page.icon, id: page.id, label: page.label, view: { kind: view!.kind as ConsoleSectionPageView["kind"] } }
    if (page.index === true && !pages.some(candidate => candidate.index)) parsed.index = true
    if (text(page.group) && page.group.trim()) parsed.group = page.group.trim()
    pages.push(parsed)
  }
  return pages
}

/** Reads a contributed section descriptor from untrusted JSON. */
export function parseConsoleContributedSection(value: unknown): ConsoleContributedSection | undefined {
  const section = record(value)
  if (!section || !text(section.id)) return undefined
  const view = parseConsoleSectionView(section.view, section.id)
  if (!view || !text(section.label) || !text(section.icon) || !text(section.description)) return undefined
  const parsed: ConsoleContributedSection = { description: section.description, icon: section.icon, id: section.id, label: section.label, view }
  const pages = parseConsoleSectionPages(section.pages, view.kind)
  if (pages.length) parsed.pages = pages
  return parsed
}

export function parseConsoleDefinitionSummaries(value: unknown): ConsoleDefinitionSummary[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const definition = record(entry)
    if (!text(definition?.name) || !text(definition.file) || !text(definition.source)) return []
    const parsed: ConsoleDefinitionSummary = {
      fields: parseConsoleDefinitionFields(definition.fields),
      file: definition.file,
      name: definition.name,
      source: definition.source,
    }
    if (definition.runnable === true) parsed.runnable = true
    return [parsed]
  })
}

function parseConsoleRecords(value: unknown): ConsoleRecord[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const row = record(entry)
    const cells = record(row?.cells)
    if (!row || !cells || !text(row.id)) return []
    const parsed: ConsoleRecord = {
      cells: Object.fromEntries(Object.entries(cells).filter((cell): cell is [string, string] => text(cell[1]))),
      fields: parseConsoleDefinitionFields(row.fields),
      id: row.id,
      runnable: row.runnable === true ? true : undefined,
    }
    const link = parseConsoleRecordLink(row.link)
    if (link) parsed.link = link
    const activity = parseConsoleRecordActivity(row.activity)
    if (activity.length) parsed.activity = activity
    return [parsed]
  })
}

/** A record link that the Console may open: an app path, or an `https:` URL. Other schemes, such as `javascript:`, drop. */
export function parseConsoleRecordLink(value: unknown): ConsoleRecord["link"] {
  const link = record(value)
  if (!link || !text(link.href) || !text(link.label)) return undefined
  if (!/^\/(?!\/)/.test(link.href) && !/^https:\/\//i.test(link.href)) return undefined
  if (link.href.startsWith("/") && /[\\\t\n\r]/.test(link.href)) return undefined
  return { href: link.href, label: link.label }
}

export function parseConsoleRecordActivity(value: unknown): ConsoleRecordActivity[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const item = record(entry)
    return item && text(item.author) && text(item.at) && text(item.text) ? [{ author: item.author, at: item.at, text: item.text }] : []
  })
}

function parseConsoleDocumentHint(value: unknown): ConsoleDocumentHint | undefined {
  const hint = record(value)
  if (!text(hint?.message) || !hint.message.trim()) return undefined
  return text(hint.docs) && /^https?:\/\//.test(hint.docs) ? { docs: hint.docs, message: hint.message } : { message: hint.message }
}

/** Reads the setup hints of a document editor from untrusted JSON, or undefined when it names none. */
export function parseConsoleDocumentSetup(value: unknown): ConsoleDocumentSetup | undefined {
  const source = record(value)
  const setup: ConsoleDocumentSetup = {}
  if (source?.sourceHeadsOnly === true) setup.sourceHeadsOnly = true
  for (const key of ["access", "schedule"] as const) {
    const hint = parseConsoleDocumentHint(source?.[key])
    if (hint) setup[key] = hint
  }
  const live = record(source?.live)
  if (text(live?.definition) && live.definition) {
    setup.live = { definition: live.definition }
    if (live.signed === true && live.definition === "content") setup.live.signed = true
  }
  else if (text(live?.unavailable) && live.unavailable) setup.live = { unavailable: live.unavailable }
  return Object.keys(setup).length ? setup : undefined
}

/** Reads document collections from untrusted JSON. A collection without a name or schema is dropped. */
export function parseConsoleDocumentCollections(value: unknown): ConsoleDocumentCollection[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const collection = record(entry)
    const schema = record(collection?.schema)
    const access = record(collection?.access)
    if (!collection || !schema || !text(collection.name) || !text(collection.label) || !text(collection.path)) return []
    const parsed: ConsoleDocumentCollection = {
      access: { publish: access?.publish === true, read: access?.read === true, write: access?.write === true },
      label: collection.label,
      name: collection.name,
      path: collection.path,
      schema,
    }
    if (Array.isArray(collection.paths) && collection.paths.every(text)) parsed.paths = [...collection.paths]
    if (Array.isArray(collection.locales) && collection.locales.length && collection.locales.every(text)) parsed.locales = [...collection.locales]
    if (text(collection.titleField)) parsed.titleField = collection.titleField
    if (text(collection.singularLabel) && collection.singularLabel.trim()) parsed.singularLabel = collection.singularLabel
    const sort = record(collection.sort)
    if (text(sort?.field) && sort.field && (sort.direction === "asc" || sort.direction === "desc")) parsed.sort = { field: sort.field, direction: sort.direction }
    const components = parseConsoleDocumentComponents(collection.components)
    if (components.length) parsed.components = components
    if (collection.format === "markdown" || collection.format === "json" || collection.format === "yaml") parsed.format = collection.format
    if (collection.kind === "singleton" && text(collection.document)) {
      parsed.kind = "singleton"
      parsed.document = collection.document
      if (collection.routable === true) parsed.routable = true
      if (text(collection.url) && collection.url.startsWith("/")) parsed.url = collection.url
    }
    else if (collection.kind === "documents") parsed.kind = "documents"
    return [parsed]
  })
}

/** Reads `/_vitehub/api/definitions` content for one section, or returns undefined when it does not match. */
export function parseConsoleSectionContent(value: unknown, section: string): ConsoleSectionContent | undefined {
  const source = record(value)
  if (source?.section !== section) return undefined
  if (source.kind === "auth-management") return { kind: "auth-management" };
  if (source.kind === "webhooks") return { kind: "webhooks" }
  if (source.kind === "analytics") return { kind: "analytics" }
  if (source.kind === "document-editor") {
    if (!Array.isArray(source.collections)) return undefined
    const setup = parseConsoleDocumentSetup(source.setup)
    const tenants = Array.isArray(source.tenants) && source.tenants.length && source.tenants.every(text) ? [...source.tenants] : undefined
    return { collections: parseConsoleDocumentCollections(source.collections), kind: "document-editor", ...setup ? { setup } : {}, ...tenants ? { tenants } : {} }
  }
  if (source.kind === "console-app") return { kind: "console-app" }
  if (source.kind === "operation-view") return { kind: "operation-view" }
  if (source.kind === "record-table") {
    return Array.isArray(source.records) ? { kind: "record-table", records: parseConsoleRecords(source.records) } : undefined
  }
  if (source.kind !== undefined && source.kind !== "definition-catalog") return undefined
  return Array.isArray(source.definitions)
    ? { definitions: parseConsoleDefinitionSummaries(source.definitions), kind: "definition-catalog" }
    : undefined
}

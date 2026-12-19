import { createViteHubConsoleActionError } from "@vite-hub/internal/console"
import { siteDraftLink } from "@vite-hub/internal/site-token"
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import type {
  ViteHubConsoleActionFailure,
  ViteHubConsoleDocument,
  ViteHubConsoleDocumentActionContext,
  ViteHubConsoleDocumentActions,
  ViteHubConsoleDocumentSetup,
  ViteHubConsoleDocumentActionsFactory,
  ViteHubConsoleDocumentActivity,
  ViteHubConsoleDocumentChange,
  ViteHubConsoleDocumentCollection,
  ViteHubConsoleDocumentComponent,
  ViteHubConsoleDocumentLink,
  ViteHubConsoleDocumentListInput,
  ViteHubConsoleDocumentOverviewCollection,
  ViteHubConsoleDocumentPage,
  ViteHubConsoleDocumentPendingChange,
  ViteHubConsoleDocumentPublishExpectation,
  ViteHubConsoleDocumentReference,
  ViteHubConsoleDocumentReferences,
  ViteHubConsoleDocumentRevision,
  ViteHubConsoleDocumentSearchResult,
  ViteHubConsoleDocumentSchedule,
  ViteHubConsoleDocumentScheduled,
  ViteHubConsoleDocumentTrashEntry,
  ViteHubConsoleDocumentRecent,
  ViteHubConsoleDocumentScheduledChange,
  ViteHubConsoleDocumentPresence,
  ViteHubConsoleDocumentSession,
  ViteHubConsoleDocumentSessionAction,
  ViteHubConsoleDocumentSessions,
  ViteHubConsoleDocumentSessionUser,
  ViteHubConsoleDocumentState,
  ViteHubConsoleDocumentSummary,
  ViteHubConsoleMediaAccess,
} from "@vite-hub/internal/console"
import type { ContentAction, ContentDocumentsRuntime } from "../index.ts"

type CollectionAction = Exclude<ContentAction, "read">
import type { AnyContentCollection, ContentDocument, ContentDocumentStatus, ContentDocumentSummary, ContentListOptions, ContentPage } from "../collections-types.ts"
import type { ContentDocumentSchedule, ContentSchedule } from "../schedules.ts"
import type { ContentSession } from "../sessions.ts"
import { contentCollectionsRuntimeOf } from "../documents.ts"
import { contentErrorDiagnostics } from "../error-diagnostics.ts"
import { markdownUsesPathname, usesPathname } from "./console-references.ts"
import { titleCase, titleOf } from "../title-case.ts"
import { contentDefinitionErrorCodes, contentInputErrorCodes } from "../input-errors.ts"
import { contentLive } from "../live.ts"
import { contentPreviewDraftTag, contentPreviewFrameParameter } from "../preview.ts"
import { mapContentReferrers } from "../reference.ts"
import { revisionDocuments } from "../renames.ts"
import { contentConsoleTenantActions } from "./console-tenants.ts"

type ContentRuntime = Pick<ContentDocumentsRuntime, "can" | "collection" | "collections" | "publish" | "resolve" | "revisions" | "supportsScheduling" | "schedule" | "schedules" | "tenant" | "tenants" | "trash" | "unschedule">
  & Partial<Pick<ContentDocumentsRuntime, "hasPolicy" | "live" | "preview" | "sessions">>

const sessionActions: readonly ViteHubConsoleDocumentSessionAction[] = ["report", "acquire", "takeover", "release"]

const documentStates: readonly ViteHubConsoleDocumentState[] = ["draft", "published", "changed", "deleted"]
const maximumListLimit = 200
const maximumActivity = 50
const maximumRecent = 3
const maximumActivityScanPerRef = 500
const maximumSearchLimit = 50
const maximumReferencePathnames = 100
const referencePageSize = 1_000

function isContentRuntime(value: unknown): value is ContentRuntime {
  return isRecord(value)
    && value.collection instanceof Function
    && value.collections instanceof Function
    && value.can instanceof Function
    && value.publish instanceof Function
    && value.revisions instanceof Function
    && value.supportsScheduling instanceof Function
    && value.schedule instanceof Function
    && value.schedules instanceof Function
    && value.tenant instanceof Function
    && value.trash instanceof Function
    && value.unschedule instanceof Function
}

function contentRuntime(value: unknown): ContentRuntime {
  if (!isContentRuntime(value)) throw contentErrorDiagnostics.CONTENT_RUNTIME_EXPORT_INVALID()
  return value
}

function failure(status: ViteHubConsoleActionFailure["status"], code: string, message: string, details?: Record<string, unknown>): Error {
  return createViteHubConsoleActionError(details ? { status, code, message, details } : { status, code, message })
}

function invalidInput(message: string): Error {
  return failure(400, "CONTENT_CONSOLE_INPUT", message)
}

function text(value: unknown, name: string): string {
  if (String(value) !== value || !value) throw invalidInput(`${name} must be a non-empty string.`)
  return value
}

function optionalText(value: unknown, name: string): string | undefined {
  return value === undefined ? undefined : text(value, name)
}

function digest(value: unknown, name = "ifDigest"): string | null {
  if (value === null) return null
  return text(value, name)
}

function json<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null))
}

function fieldValues(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw invalidInput("data must be an object of field values.")
  return value
}

function publishMismatches(details: Record<string, unknown>): Array<{ id: string, expected: string | null, actual: string | null }> | undefined {
  if (!Array.isArray(details.documents)) return
  return details.documents.flatMap((entry: unknown) => {
    if (!isRecord(entry) || String(entry.id) !== entry.id) return []
    const digestOrNull = (value: unknown) => String(value) === value ? value : null
    return [{ id: entry.id, expected: digestOrNull(entry.expected), actual: digestOrNull(entry.actual) }]
  })
}

function translate(error: unknown): never {
  const code: unknown = Reflect.get(Object(error), "code")
  const details: unknown = Reflect.get(Object(error), "details")
  const message = error instanceof Error ? error.message : String(error)
  if (code === "CONTENT_INVALID" && isRecord(details)) {
    const id = String(details.id) === details.id ? details.id : undefined
    const documents = Array.isArray(details.documents)
      ? details.documents.flatMap((entry: unknown) => isRecord(entry) && String(entry.id) === entry.id ? [{ id: entry.id, issues: json(entry.issues ?? []) }] : [])
      : undefined
    const message = documents && documents.length > 1 ? `${documents.length} documents have invalid fields.` : id ? `${id} has invalid fields.` : "Some fields are invalid."
    const result: Record<string, unknown> = id ? { id, issues: json(details.issues ?? []) } : { issues: json(details.issues ?? []) }
    if (documents) result.documents = documents
    throw failure(422, "CONTENT_INVALID", message, result)
  }
  if (code === "WORKSPACE_CONFLICT") {
    const conflict = isRecord(details) ? details : {}
    const documents = publishMismatches(conflict)
    const count = documents?.length === 1 ? "1 document" : `${documents?.length} documents`
    if (documents && conflict.ref === "published") {
      throw failure(409, "WORKSPACE_CONFLICT", `${count} also changed on the site after the draft started from ${documents.length === 1 ? "it" : "them"}. Nothing was published.`, { documents, ref: "published" })
    }
    if (documents) {
      throw failure(409, "WORKSPACE_CONFLICT", `${count} changed since you reviewed them. Nothing was published.`, { documents, ref: "draft" })
    }
    throw failure(409, "WORKSPACE_CONFLICT", "This document changed since you opened it.", {
      actual: conflict.actual ?? null,
      expected: conflict.expected ?? null,
      ref: conflict.ref ?? null,
    })
  }
  if (code === "CONTENT_NOT_FOUND") throw failure(404, "CONTENT_NOT_FOUND", "This document does not exist.")
  if (code === "CONTENT_RENAME_TARGET_EXISTS") throw failure(409, code, "A document with this id already exists.")
  if (code === "CONTENT_RENAME_PUBLISH_PAIR_REQUIRED") throw failure(409, code, "Open the collection and publish both the new draft and the old id’s deletion together.")
  if (code === "CONTENT_RENAME_SCHEDULED") throw failure(409, code, "A schedule publishes this document. Cancel the schedule, then rename it.")
  if (code === "CONTENT_LEASE_HELD" && isRecord(details) && isRecord(details.holder)) {
    const holder = details.holder
    const user = isRecord(holder.user) ? holder.user : {}
    const name = String(user.name) === user.name && user.name ? user.name : String(user.id ?? "Someone")
    const view = { user: { id: String(user.id ?? ""), name, ...(String(user.image) === user.image && user.image ? { image: user.image } : {}) }, since: holder.since ?? null } satisfies Record<string, unknown>
    throw failure(409, "CONTENT_LEASE_HELD", `${name} is editing this document.`, { holder: view })
  }
  if (String(code) === code && (/^(?:CONTENT|SOURCE)_R\d+$/.test(code) || contentInputErrorCodes.has(code) || contentDefinitionErrorCodes.has(code))) throw failure(400, code, message)
  throw error
}

const previewMaxAge = 15 * 60

async function attempt<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  }
  catch (error) {
    translate(error)
  }
}

function expectations(value: readonly unknown[]): ViteHubConsoleDocumentPublishExpectation[] {
  return value.map((entry: unknown) => {
    if (!isRecord(entry)) throw invalidInput("Each expect entry must be { id, digest }.")
    return { id: text(entry.id, "expect.id"), digest: digest(entry.digest, "expect.digest"), ...localeInput(entry) }
  })
}

function localeInput(input: Record<string, unknown>): { locale?: string } {
  const locale = optionalText(input.locale, "locale")
  return locale === undefined ? {} : { locale }
}

function writeSession(input: Record<string, unknown>): { session?: string } {
  const session = optionalText(input.session, "session")
  return session ? { session } : {}
}

function author(context: ViteHubConsoleDocumentActionContext): Record<string, string> | undefined {
  const user = context.user
  if (!user) return
  const fields = Object.fromEntries(["id", "name", "email"].flatMap((key) => {
    const value = user[key]
    return String(value) === value && value ? [[key, value]] : []
  }))
  return Object.keys(fields).length ? fields : undefined
}

function writeMetadata(context: ViteHubConsoleDocumentActionContext): Record<string, unknown> {
  const by = author(context)
  return by ? { author: by, source: "console" } : { source: "console" }
}

function scheduleFailure(code: string): string {
  if (code === "WORKSPACE_CONFLICT") return "A document changed after it was scheduled, so nothing was published."
  if (code === "CONTENT_INVALID") return "A document has invalid fields, so nothing was published."
  return "Nothing was published."
}

function scheduleView(schedule: ContentDocumentSchedule | ContentSchedule): ViteHubConsoleDocumentSchedule {
  const result: ViteHubConsoleDocumentSchedule = { id: schedule.id, at: schedule.at, status: schedule.status }
  if (schedule.failure) result.failure = scheduleFailure(schedule.failure.code)
  return result
}

function personName(by: unknown): string | undefined {
  if (!isRecord(by)) return
  for (const key of ["name", "email", "id"]) {
    const value = by[key]
    if (String(value) === value && value) return value
  }
}

function revisionAuthor(metadata: Record<string, unknown> | undefined): string | undefined {
  const editors = Array.isArray(metadata?.editors) ? metadata.editors.map(personName).filter(name => name !== undefined) : []
  if (editors.length > 1) return `${editors.slice(0, -1).join(", ")} and ${editors.at(-1)}`
  return personName(metadata?.author)
}

function revisionAction(metadata: Record<string, unknown> | undefined): string {
  const content = metadata?.content
  const action = isRecord(content) ? content.action : undefined
  return String(action) === action ? action : "change"
}

function sessionUser(context: ViteHubConsoleDocumentActionContext): ViteHubConsoleDocumentSessionUser | null {
  const user = context.user
  if (!user) return null
  const read = (key: string) => String(user[key]) === user[key] && user[key] ? user[key] as string : undefined
  const id = read("id") ?? read("email")
  if (!id) return null
  const result: ViteHubConsoleDocumentSessionUser = { id, name: read("name") ?? read("email") ?? id }
  const image = read("image")
  if (image) result.image = image
  return result
}

function sessionView(entry: ContentSession, session: string | undefined): ViteHubConsoleDocumentSession {
  const user: ViteHubConsoleDocumentSessionUser = { id: entry.user.id, name: entry.user.name ?? entry.user.id }
  if (entry.user.image) user.image = entry.user.image
  return { collection: entry.collection, id: entry.id, user, kind: entry.kind, since: entry.since, self: entry.session === session }
}

function sessionsUnavailable(error: unknown): string | undefined {
  if (Reflect.get(Object(error), "code") !== "CONTENT_R0012") return
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^\[vitehub\]\s*/, "")
}

/**
 * Create the Console document actions for the default export of `server/content.ts`. Every action checks
 * `content.can()` with the signed-in Console user before it calls the trusted runtime method.
 */
export const createContentConsoleActions: ViteHubConsoleDocumentActionsFactory = module => contentConsoleTenantActions(contentRuntime(module.default), contentConsoleActions, translate)

/** The Console document actions of one Content runtime, without the tenant picker of {@link createContentConsoleActions}. */
export function contentConsoleActions(content: ContentRuntime): ViteHubConsoleDocumentActions {
  const collectionsRuntime = contentCollectionsRuntimeOf(content)

  function canReadDocument(context: ViteHubConsoleDocumentActionContext) {
    return (collection: string, id: string) => content.can({ user: context.user, collection, action: "read-draft", id })
  }

  function open(name: unknown): AnyContentCollection {
    const collectionName = text(name, "collection")
    if (!content.collections().some(collection => collection.name === collectionName)) {
      throw failure(404, "CONTENT_COLLECTION_NOT_FOUND", `Content has no collection named ${JSON.stringify(collectionName)}.`)
    }
    return content.collection(collectionName)
  }

  async function allow(context: ViteHubConsoleDocumentActionContext, collection: AnyContentCollection, action: CollectionAction, id?: string): Promise<void> {
    const allowed = await content.can(id === undefined
      ? { user: context.user, collection: collection.name, action }
      : { user: context.user, collection: collection.name, action, id })
    if (!allowed) {
      throw failure(403, "CONTENT_FORBIDDEN", `You cannot ${action === "read-draft" ? "read drafts of" : action === "write" ? "edit" : "publish"} this ${id === undefined ? "collection" : "document"}.`)
    }
  }

  /**
   * A restore or delete from a tab in the live room of the document. The room holds the lease for everyone in it, so
   * the write passes that lease, and only that one: a single editor's lease still refuses it. The room then reloads.
   */
  async function liveWrite(input: Record<string, unknown>, collection: AnyContentCollection, id: string): Promise<{ lease?: "override" }> {
    if (input.live !== true || !content.sessions) return {}
    try {
      const holder = (await content.sessions.list(collection.name)).find(entry => entry.id === id && entry.kind !== "view")
      return holder?.kind === "live" ? { lease: "override" } : {}
    }
    catch {
      return {}
    }
  }

  /** Every document status of a collection, or the one status of a singleton. */
  async function statusesOf(collection: AnyContentCollection): Promise<ContentDocumentStatus[]> {
    if (collection.kind === "documents") return await collection.status()
    const status = await collection.status()
    return status ? [status] : []
  }

  /** The ids the user may read. The Console checks each document so a list, count, or title never shows one it hides. */
  async function readableIds(context: ViteHubConsoleDocumentActionContext, collection: AnyContentCollection, ids: Iterable<string>): Promise<Set<string>> {
    const list = [...new Set(ids)]
    const allowed = await Promise.all(list.map(id => content.can({ user: context.user, collection: collection.name, action: "read-draft", id })))
    return new Set(list.filter((_id, index) => allowed[index]))
  }

  /** {@link statusesOf}, without the documents the user may not read. */
  async function readableStatusesOf(context: ViteHubConsoleDocumentActionContext, collection: AnyContentCollection): Promise<ContentDocumentStatus[]> {
    const statuses = await statusesOf(collection)
    const ids = await readableIds(context, collection, statuses.map(status => status.id))
    return statuses.filter(status => ids.has(status.id))
  }

  /**
   * The editor view of a document. `locale` is the requested locale: a translation that does not exist yet reads as the
   * source version with `fallback`, and has no state of its own.
   */
  async function view(collection: AnyContentCollection, document: ContentDocument, locale?: string): Promise<ViteHubConsoleDocument> {
    const result: ViteHubConsoleDocument = {
      collection: document.collection,
      id: document.id,
      path: document.path,
      data: json(document.data),
      body: document.body,
      digest: document.digest,
      revision: document.revision,
      updatedAt: document.updatedAt,
    }
    if (document.url !== undefined) result.url = document.url
    if (document.url) result.draftSharePath = siteDraftLink("", { section: "content", collection: collection.name, id: document.id })
    if (document.issues?.length) result.issues = json(document.issues)
    if (document.locale !== undefined) result.locale = document.locale
    if (document.fallback) result.fallback = true
    if (document.source) result.source = { ...document.source }
    const translated = collection.kind === "documents" && locale !== undefined && locale !== collection.locales?.[0]
    const [status, source] = await Promise.all([
      collection.kind === "documents" && locale !== undefined ? collection.status(document.id, { locale }) : collection.status(document.id),
      translated ? collection.status(document.id) : undefined,
    ])
    if (status) result.state = status.state
    if (status?.renamedFrom !== undefined || status?.renamedTo !== undefined) result.pendingRename = true
    if (status?.schedule) result.schedule = scheduleView(status.schedule)
    if (status?.conflict) result.conflict = { published: status.published }
    if (status?.origin) result.origin = status.origin
    if (status?.base?.changed) result.baseChanged = true
    const translations = (source ?? status)?.translations
    if (translations) result.translations = { ...translations }
    return result
  }

  async function linksTo(context: ViteHubConsoleDocumentActionContext, collection: AnyContentCollection, id: string): Promise<ViteHubConsoleDocumentLink[]> {
    const links = await mapContentReferrers(content.collections(), collection.name, id, "draft",
      (name, id) => content.can({ user: context.user, collection: name, action: "read-draft", ...(id === undefined ? {} : { id }) }),
      ({ collection, id, locale }, source, document) => ({ collection, id, ...(locale === undefined ? {} : { locale }), title: titleOf(source, document.data, id) }))
    return [...new Map(links.map(link => [JSON.stringify([link.collection, link.id, link.locale]), link])).values()]
  }

  async function readable(context: ViteHubConsoleDocumentActionContext): Promise<AnyContentCollection[]> {
    const collections = content.collections()
    const allowed = await Promise.all(collections.map(async (collection) => {
      const collectionAllowed = await content.can({ user: context.user, collection: collection.name, action: "read-draft" })
      if (!collectionAllowed || collection.kind !== "singleton") return collectionAllowed
      return await content.can({ user: context.user, collection: collection.name, action: "read-draft", id: collection.id })
    }))
    return collections.filter((_collection, index) => allowed[index])
  }

  /** Summaries of some documents in one read per ref: drafts from `draft`, documents deleted on the draft from `published`. */
  async function summaries(collection: AnyContentCollection, ids: ReadonlySet<string>, statuses: ReadonlyMap<string, ContentDocumentStatus>): Promise<Map<string, ContentDocumentSummary>> {
    const onDraft = [...ids].filter(id => statuses.get(id)?.draft != null)
    const onPublished = [...ids].filter(id => statuses.get(id)?.draft == null && statuses.get(id)?.published != null)
    const read = async (ref: "draft" | "published", list: string[]): Promise<ContentDocumentSummary[]> => list.length
      ? (await collection.list({ ref, filter: { id: list }, limit: Math.min(list.length, 1_000) })).items
      : []
    const pages = await Promise.all([read("draft", onDraft), read("published", onPublished)])
    return new Map(pages.flat().map(item => [item.id, item]))
  }

  async function recentDocuments(collection: AnyContentCollection, statuses: readonly ContentDocumentStatus[]): Promise<ViteHubConsoleDocumentRecent[]> {
    const draft: string[] = []
    const published: string[] = []
    for (const status of statuses) {
      if (status.state === "deleted") continue
      const ids = status.state === "published" && status.draft !== status.published ? published : draft
      ids.push(status.id)
    }
    const list = async (ref: "draft" | "published", ids: string[]) => ids.length
      ? (await collection.list({ ref, filter: { id: ids }, sort: { field: "updatedAt", direction: "desc" }, limit: maximumRecent })).items
      : []
    const pages = await Promise.all([list("draft", draft), list("published", published)])
    return pages.flat()
      .flatMap(({ id, data, updatedAt }) => updatedAt ? [{ id, title: titleOf(collection, data, id), updatedAt }] : [])
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id))
      .slice(0, maximumRecent)
  }

  const actions: ViteHubConsoleDocumentActions = {
    async collections(context) {
      const collections: ViteHubConsoleDocumentCollection[] = []
      for (const collection of content.collections()) {
        const id = collection.kind === "singleton" ? collection.id : undefined
        const [read, write, publish] = await Promise.all((["read-draft", "write", "publish"] as const).map(action =>
          content.can({ user: context.user, collection: collection.name, action, ...(id === undefined ? {} : { id }) })))
        if (!read) continue
        if (collection.kind === "singleton" && !await content.can({ user: context.user, collection: collection.name, action: "read-draft", id: collection.id })) continue
        const schema = json(collection.schema)
        const entry: ViteHubConsoleDocumentCollection = {
          name: collection.name,
          label: collection.label,
          path: collection.path,
          paths: collection.paths.slice(0, collection.paths.length / (collection.locales?.length ?? 1)),
          kind: collection.kind,
          format: collection.format,
          schema,
          access: { read: Boolean(read), write: Boolean(write), publish: Boolean(publish) },
        }
        if (collection.kind === "singleton") entry.document = collection.id
        if (collection.kind === "singleton" && collection.urlPattern) entry.url = collection.urlPattern
        if (collection.kind === "documents" && collection.singularLabel) entry.singularLabel = collection.singularLabel
        if (collection.kind === "documents" && collection.locales) entry.locales = [...collection.locales]
        if (collection.titleField) entry.titleField = collection.titleField
        if (collection.kind === "documents" && collection.sort) entry.sort = { ...collection.sort }
        const components = Object.entries(collection.components).map(([name, component]) => {
          const described: ViteHubConsoleDocumentComponent = { name, kind: component.kind ?? "block", label: component.label ?? titleCase(name), props: json(component.props ?? {}) }
          if (component.description) described.description = component.description
          if (component.template) described.template = component.template
          return described
        })
        if (components.length) entry.components = components
        collections.push(entry)
      }
      return collections
    },

    async setup() {
      const setup: ViteHubConsoleDocumentSetup = {}
      if (content.collections().length > 0 && !await content.supportsScheduling()) {
        setup.schedule = { message: "The GitHub store does not support scheduled publishing. Publish documents with Publish instead." }
      }
      if (content.hasPolicy === false) {
        setup.access = { message: "Add `authorize` to `defineContent()` to decide who may read, edit, and publish documents.", docs: "https://vitehub.dev/docs/content/configure#access" }
      }
      if (content.live !== false && content.collections().some(collection => collection.format === "markdown")) {
        const live = contentLive()
        setup.live = live
          ? { definition: live.definition, ...(live.signed ? { signed: live.signed } : {}) }
          : { unavailable: "Live editing needs Realtime on a host with a room authority, such as a Node server or Cloudflare Durable Objects." }
      }
      return setup
    },

    async list(input: ViteHubConsoleDocumentListInput, context): Promise<ViteHubConsoleDocumentPage> {
      if (!isRecord(input)) throw invalidInput("list() requires { collection }.")
      const collection = open(input.collection)
      await allow(context, collection, "read-draft")
      if (input.state !== undefined && !documentStates.includes(input.state)) throw invalidInput("state must be draft, published, changed, or deleted.")
      const limit = input.limit ?? 50
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximumListLimit) throw invalidInput(`limit must be an integer from 1 to ${maximumListLimit}.`)
      return await attempt(async () => {
        const authorizedStatuses = await readableStatusesOf(context, collection)
        const states: Record<ViteHubConsoleDocumentState, number> = { draft: 0, published: 0, changed: 0, deleted: 0 }
        const statusById = new Map(authorizedStatuses.map(status => [status.id, status]))
        const changes: ViteHubConsoleDocumentChange[] = []
        let scheduled = 0
        for (const status of authorizedStatuses) {
          states[status.state]++
          if (status.schedule) scheduled++
          if (status.state !== "published") changes.push({ id: status.id, state: status.state, digest: status.draft, ...(status.issues ? { issues: status.issues } : {}) })
        }
        const filter: NonNullable<ContentListOptions["filter"]> = {}
        for (const [field, value] of Object.entries(isRecord(input.filter) ? input.filter : {})) {
          const values = Array.isArray(value) ? value : [value]
          if (!values.every(entry => String(entry) === entry)) throw invalidInput("filter values must be strings.")
          if (values.length) Object.assign(filter, { [field]: values })
        }
        let ref: "draft" | "published" = "draft"
        const ids = input.state || input.scheduled
          ? authorizedStatuses.filter(status => (!input.state || status.state === input.state) && (!input.scheduled || status.schedule)).map(status => status.id)
          : authorizedStatuses.map(status => status.id)
        if (!ids.length) return { items: [], nextCursor: null, total: 0, states, changes, scheduled }
        Object.assign(filter, { id: ids })
        if (input.state === "deleted") ref = "published"
        const options: ContentListOptions = { ref, filter, limit }
        const searchValue = optionalText(input.search, "search")
        const search = searchValue?.trim() || undefined
        if (search) options.search = search
        if (input.cursor !== undefined) options.cursor = text(input.cursor, "cursor")
        if (input.sort) options.sort = { field: text(input.sort.field, "sort.field"), direction: input.sort.direction === "desc" ? "desc" : "asc" }
        if (input.facets !== undefined && !Array.isArray(input.facets)) throw invalidInput("facets must be an array.")
        if (input.facets?.length) options.facets = input.facets.map(field => text(field, "facets"))
        const page = await collection.list(options)
        const result: ViteHubConsoleDocumentPage = {
          items: page.items.map((item) => {
            const status = statusById.get(item.id)
            const summary: ViteHubConsoleDocumentSummary = {
              id: item.id,
              path: item.path,
              title: titleOf(collection, item.data, item.id),
              state: status?.state ?? (ref === "published" ? "deleted" : "draft"),
              data: json(item.data),
              digest: status ? status.draft : ref === "draft" ? item.digest : null,
              updatedAt: item.updatedAt,
            }
            if (status?.schedule) summary.schedule = scheduleView(status.schedule)
            if (status?.issues) summary.issues = status.issues
            if (status?.conflict) summary.conflict = { published: status.published }
            if (status?.translations) summary.translations = { ...status.translations }
            if (status?.origin) summary.origin = status.origin
            if (status?.hidden) summary.hidden = true
            if (status?.base?.changed) summary.baseChanged = true
            return summary
          }),
          nextCursor: page.nextCursor,
          total: page.total,
          states,
          changes,
          scheduled,
        }
        if (page.facets) result.facets = json(page.facets)
        return result
      })
    },

    async get(input, context) {
      if (!isRecord(input)) throw invalidInput("get() requires { collection, id }.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      const ref = input.ref ?? "draft"
      if (ref !== "draft" && ref !== "published") throw invalidInput("ref must be draft or published.")
      await allow(context, collection, "read-draft", id)
      const { locale } = localeInput(input)
      return await attempt(async () => {
        const document = await collection.get(id, locale === undefined ? { ref } : { ref, locale })
        if (!document) return null
        const linked = ref === "draft" && collection.kind === "documents" && !document.fallback
        const [result, links] = await Promise.all([view(collection, document, locale), linked ? linksTo(context, collection, id) : []])
        if (links.length) result.usedIn = links
        return result
      })
    },

    async preview(input, context) {
      if (!isRecord(input)) throw invalidInput("preview() requires { collection, id }.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      await allow(context, collection, "read-draft", id)
      if (!content.preview) throw failure(404, "CONTENT_PREVIEW_UNAVAILABLE", "This Content runtime has no draft preview.")
      const preview = content.preview
      return await attempt(async () => {
        const [{ token, expiresAt }, etag] = await Promise.all([preview.sign({ collection: collection.name, id, maxAge: previewMaxAge }), contentPreviewDraftTag(preview, collection.name, id)])
        return { parameter: contentPreviewFrameParameter, token, expiresAt: expiresAt.toISOString(), ...(etag ? { etag } : {}), ...(collection.kind === "singleton" ? { singleton: true as const } : {}) }
      })
    },

    async resolve(input, context) {
      if (!isRecord(input)) throw invalidInput("resolve() requires { path }.")
      const path = text(input.path, "path")
      return await attempt(async () => {
        for (const ref of ["published", "draft"] as const) {
          const found = await content.resolve(path, { ref })
          if (!found) continue
          if (!await content.can({ user: context.user, collection: found.collection, action: "read-draft", id: found.id })) return null
          const status = await content.collection(found.collection).status(found.id)
          return { collection: found.collection, id: found.id, state: status?.state ?? ref }
        }
        return null
      })
    },

    async raw(input, context) {
      if (!isRecord(input)) throw invalidInput("raw() requires { collection, id }.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      await allow(context, collection, "read-draft", id)
      const revision = optionalText(input.revision, "revision")
      return await attempt(async () => {
        const file = await collection.raw(id, revision ? { revision, ...localeInput(input), canReadDocument: canReadDocument(context) } : { ref: "draft", ...localeInput(input) })
        return file ? { ...file } : null
      })
    },

    async save(input, context) {
      if (!isRecord(input)) throw invalidInput("save() requires { collection, id, data, body, ifDigest }.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      await allow(context, collection, "write", id)
      if (String(input.body) !== input.body) throw invalidInput("body must be a Markdown string.")
      const data = fieldValues(input.data)
      const ifDigest = digest(input.ifDigest)
      const published = input.ifPublishedDigest === undefined ? {} : { ifPublishedDigest: digest(input.ifPublishedDigest, "ifPublishedDigest") }
      const locale = localeInput(input)
      const sourceDigest = optionalText(input.sourceDigest, "sourceDigest")
      const source = sourceDigest === undefined ? {} : { sourceDigest }
      return await attempt(async () => await view(collection, await collection.save(id, { data, body: input.body }, { ifDigest, ...published, metadata: writeMetadata(context), ...writeSession(input), ...await liveWrite(input, collection, id), ...locale, ...source }), locale.locale))
    },

    async remove(input, context) {
      if (!isRecord(input)) throw invalidInput("remove() requires { collection, id, ifDigest }.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      await allow(context, collection, "write", id)
      const ifDigest = text(input.ifDigest, "ifDigest")
      await attempt(async () => await collection.remove(id, { ifDigest, metadata: writeMetadata(context), ...writeSession(input), ...await liveWrite(input, collection, id), ...localeInput(input) }))
    },

    async rename(input, context) {
      if (!isRecord(input)) throw invalidInput("rename() requires { collection, id, to, ifDigest }.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      const to = text(input.to, "to")
      await allow(context, collection, "write", id)
      await allow(context, collection, "write", to)
      if (collection.kind !== "documents") throw invalidInput("A singleton has one fixed id, so it has no rename.")
      const ifDigest = text(input.ifDigest, "ifDigest")
      return await attempt(async () => await view(collection, await collection.rename(id, to, { ifDigest, metadata: writeMetadata(context), ...writeSession(input), ...await liveWrite(input, collection, id) })))
    },

    async publish(input, context) {
      if (!isRecord(input) || !Array.isArray(input.expect) || !input.expect.length) {
        throw invalidInput("publish() requires { collection, expect: [{ id, digest }] } with the draft digests that were reviewed.")
      }
      const collection = open(input.collection)
      const expected = expectations(input.expect)
      for (const { id } of expected) await allow(context, collection, "publish", id)
      return await attempt(async () => {
        const result = await content.publish({
          expect: expected.map(({ id, digest, locale }) => ({ collection: collection.name, id, digest, ...(locale === undefined ? {} : { locale }) })),
          requireRenamePairs: true,
          metadata: writeMetadata(context),
        })
        return {
          revision: result.revision?.id ?? null,
          documents: await Promise.all(result.documents.map(async ({ renamedFrom, ...document }) => renamedFrom !== undefined && await canReadDocument(context)(document.collection, renamedFrom) ? { ...document, renamedFrom } : document)),
          ...(result.pullRequest ? { pullRequest: { ...result.pullRequest } } : {}),
          ...(result.previews ? { previews: result.previews.map(preview => ({ ...preview, expiresAt: preview.expiresAt.toISOString() })) } : {}),
        }
      })
    },

    async schedule(input, context): Promise<ViteHubConsoleDocumentScheduled> {
      if (!isRecord(input) || !Array.isArray(input.expect) || !input.expect.length) {
        throw invalidInput("schedule() requires { collection, at, expect: [{ id, digest }] } with the draft digests that were reviewed.")
      }
      const collection = open(input.collection)
      const at = text(input.at, "at")
      const expected = expectations(input.expect)
      if (expected.some(entry => entry.locale !== undefined)) throw invalidInput("schedule() publishes the source locale only. Publish translations with publish().")
      for (const { id } of expected) await allow(context, collection, "publish", id)
      for (const { id } of expected) {
        const status = await collection.status(id)
        if (status?.renamedFrom !== undefined || status?.renamedTo !== undefined) {
          throw failure(409, "CONTENT_RENAME_PUBLISH_PAIR_REQUIRED", "Publish both sides of the rename from the collection before scheduling this document.")
        }
      }
      return await attempt(async () => {
        const schedule = await content.schedule({
          at,
          expect: expected.map(({ id, digest }) => ({ collection: collection.name, id, digest })),
          metadata: writeMetadata(context),
        })
        return { ...scheduleView(schedule), documents: schedule.expect.map(({ id, digest }) => ({ id, digest })) }
      })
    },

    async unschedule(input, context) {
      if (!isRecord(input)) throw invalidInput("unschedule() requires { collection, schedule }.")
      const collection = open(input.collection)
      const id = text(input.schedule, "schedule")
      await allow(context, collection, "read-draft")
      const schedule = (await attempt(() => content.schedules({ collection: collection.name }))).find(entry => entry.id === id)
      if (!schedule) throw failure(404, "CONTENT_SCHEDULE_NOT_FOUND", "This schedule already ran or was cancelled.")
      for (const document of schedule.expect) await allow(context, open(document.collection), "publish", document.id)
      await attempt(async () => {
        try {
          await content.unschedule(id, { metadata: writeMetadata(context) })
        }
        catch (error) {
          if (Reflect.get(Object(error), "code") === "CONTENT_NOT_FOUND") throw failure(404, "CONTENT_SCHEDULE_NOT_FOUND", "This schedule already ran or was cancelled.")
          throw error
        }
      })
    },

    async revisions(input, context) {
      if (!isRecord(input)) throw invalidInput("revisions() requires { collection, id }.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      await allow(context, collection, "read-draft", id)
      const cursor = optionalText(input.cursor, "cursor")
      return await attempt(async () => {
        const locale = localeInput(input)
        const access = { canReadDocument: canReadDocument(context) }
        const [draft, published] = await Promise.all([
          content.revisions(collection.name, id, { ref: "draft", ...(cursor === undefined ? {} : { cursor }), ...locale, ...access }),
          cursor ? undefined : content.revisions(collection.name, id, { ref: "published", ...locale, ...access }),
        ])
        const revisions: ViteHubConsoleDocumentRevision[] = [...draft.revisions, ...published?.revisions ?? []]
          .map((revision) => {
            const entry: ViteHubConsoleDocumentRevision = { id: revision.id, ref: revision.ref, createdAt: revision.createdAt.toISOString(), action: revisionAction(revision.metadata) }
            if (revision.message) entry.message = revision.message
            const by = revisionAuthor(revision.metadata)
            if (by) entry.author = by
            const renamedFrom = revisionDocuments(revision).find(document => document.collection === collection.name && typeof document.renamedFrom === "string")?.renamedFrom
            if (typeof renamedFrom === "string") entry.renamedFrom = renamedFrom
            return entry
          })
          .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        return draft.cursor ? { revisions, cursor: draft.cursor } : { revisions }
      })
    },

    async restore(input, context) {
      if (!isRecord(input)) throw invalidInput("restore() requires { collection, id, ifDigest } and a revision.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      await allow(context, collection, "write", id)
      const revision = optionalText(input.revision, "revision")
      const locale = localeInput(input)
      if (revision === undefined) return await attempt(async () => await view(collection, await collection.restore(id, { metadata: writeMetadata(context), ...writeSession(input), ...await liveWrite(input, collection, id), ...locale }), locale.locale))
      const ifDigest = digest(input.ifDigest)
      return await attempt(async () => await view(collection, await collection.restore(id, revision, { ifDigest, canReadDocument: canReadDocument(context), metadata: writeMetadata(context), ...writeSession(input), ...await liveWrite(input, collection, id), ...locale }), locale.locale))
    },

    async trash(input, context) {
      if (!isRecord(input)) throw invalidInput("trash() requires an object.")
      const name = optionalText(input.collection, "collection")
      const found = await attempt(async () => name === undefined ? await content.trash() : await open(name).trash())
      const entries: ViteHubConsoleDocumentTrashEntry[] = []
      for (const entry of found) {
        if (!await content.can({ user: context.user, collection: entry.collection, action: "read-draft", id: entry.id })) continue
        const author = revisionAuthor(entry.metadata)
        entries.push({ collection: entry.collection, id: entry.id, ...(entry.locale === undefined ? {} : { locale: entry.locale }), removedAt: entry.removedAt, published: entry.published, ...(author === undefined ? {} : { author }) })
      }
      return { entries }
    },

    async purge(input, context) {
      if (!isRecord(input)) throw invalidInput("purge() requires { collection, id }.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      await allow(context, collection, "publish", id)
      await attempt(async () => await collection.purge(id))
    },

    async session(input, context): Promise<ViteHubConsoleDocumentPresence> {
      if (!isRecord(input)) throw invalidInput("session() requires { collection, id, session, action }.")
      const collection = open(input.collection)
      const id = text(input.id, "id")
      const session = text(input.session, "session")
      const action = input.action
      if (!sessionActions.includes(action)) throw invalidInput("action must be report, acquire, takeover, or release.")
      await allow(context, collection, action === "acquire" || action === "takeover" ? "write" : "read-draft", id)
      if (input.kind !== undefined && input.kind !== "view" && input.kind !== "edit") throw invalidInput("kind must be view or edit.")
      const user = sessionUser(context)
      const sessionsUser = user ? { id: user.id, name: user.name, image: user.image ?? null } : { id: "anonymous", name: "Someone" }
      const presence = (result: Omit<ViteHubConsoleDocumentPresence, "user" | "lease">): ViteHubConsoleDocumentPresence =>
        ({ user, lease: collection.editing.lease, ...result })
      const sessions = content.sessions
      if (!sessions) return presence({ available: false, reason: "This Content runtime does not track sessions.", editing: true, holder: null, sessions: [], now: new Date().toISOString() })
      const { locale } = localeInput(input)
      const locales = collection.kind === "documents" ? collection.locales ?? [] : []
      if (locale !== undefined && !locales.includes(locale)) throw invalidInput(`locale must be one of ${JSON.stringify(locales)}.`)
      if (locale !== undefined && locale !== locales[0]) {
        return presence({ available: false, reason: "Translations have no edit lease yet. Saves still refuse to overwrite a newer version.", editing: true, holder: null, sessions: [], now: new Date().toISOString() })
      }
      try {
        if (action === "release") {
          await sessions.release(collection.name, id, { session })
          return presence({ available: true, editing: false, holder: null, sessions: [], now: new Date().toISOString() })
        }
        const [result, currentDigest] = await Promise.all([
          action === "report"
            ? sessions.report(collection.name, id, { session, user: sessionsUser, kind: input.kind ?? "view", input: input.input === true })
            : sessions.acquire(collection.name, id, { session, user: sessionsUser, takeover: action === "takeover" }),
          collectionsRuntime
            ? collectionsRuntime.documentDraftDigest(collection.name, id)
            : collection.status(id).then(status => status?.draft ?? null),
        ])
        return presence({
          digest: currentDigest,
          available: true,
          editing: result.editing,
          holder: result.holder ? sessionView(result.holder, session) : null,
          sessions: result.sessions.map(entry => sessionView(entry, session)),
          now: result.now,
        })
      }
      catch (error) {
        const reason = sessionsUnavailable(error)
        if (reason) return presence({ available: false, reason, editing: true, holder: null, sessions: [], now: new Date().toISOString() })
        translate(error)
      }
    },

    async sessions(input, context): Promise<ViteHubConsoleDocumentSessions> {
      const options = isRecord(input) ? input : {}
      const session = optionalText(options.session, "session")
      const collections = options.collection === undefined ? await readable(context) : [open(options.collection)]
      if (options.collection !== undefined) await allow(context, collections[0]!, "read-draft")
      const user = sessionUser(context)
      if (!content.sessions) return { user, available: false, reason: "This Content runtime does not track sessions.", sessions: [] }
      const names = new Set(collections.map(collection => collection.name))
      try {
        const listed = (await content.sessions.list(collections.length === 1 ? collections[0]!.name : undefined)).filter(entry => names.has(entry.collection))
        const readableByCollection = new Map(await Promise.all(collections.map(async collection => [
          collection.name,
          await readableIds(context, collection, listed.filter(entry => entry.collection === collection.name).map(entry => entry.id)),
        ] as const)))
        const visible = listed.filter(entry => readableByCollection.get(entry.collection)?.has(entry.id))
        return { user, available: true, sessions: visible.map(entry => sessionView(entry, session)) }
      }
      catch (error) {
        const reason = sessionsUnavailable(error)
        if (reason) return { user, available: false, reason, sessions: [] }
        translate(error)
      }
    },

    async overview(input, context) {
      const limit = isRecord(input) && input.activity !== undefined ? input.activity : 20
      if (!Number.isSafeInteger(limit) || limit < 0 || limit > maximumActivity) throw invalidInput(`activity must be an integer from 0 to ${maximumActivity}.`)
      const collections = await readable(context)
      const names = new Set(collections.map(collection => collection.name))
      return await attempt(async () => {
        const loadRevisions = async (ref: "draft" | "published") => {
          const revisions: Awaited<ReturnType<ContentDocumentsRuntime["revisions"]>>["revisions"] = []
          let cursor: string | undefined
          let scanned = 0
          do {
            const remaining = maximumActivityScanPerRef - scanned
            if (remaining <= 0) break
            const page = await content.revisions({ ref, limit: Math.min(maximumActivity, remaining), scanLimit: remaining, canReadDocument: canReadDocument(context), ...(cursor ? { cursor } : {}) })
            revisions.push(...page.revisions)
            scanned += page.scanned
            cursor = page.cursor
          } while (cursor && scanned < maximumActivityScanPerRef)
          return revisions
        }
        const [draft, published] = limit && names.size
          ? await Promise.all((["draft", "published"] as const).map(loadRevisions))
          : [[], []]
        const revisions = [...draft, ...published]
          .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
        const mentioned = new Map<string, Set<string>>()
        const activity: ViteHubConsoleDocumentActivity[] = revisions.flatMap((revision) => {
          const content = revision.metadata?.content
          const listed: unknown = isRecord(content) ? content.documents : undefined
          const documents = (Array.isArray(listed) ? listed : []).flatMap((document: unknown) => {
            if (!isRecord(document) || String(document.collection) !== document.collection || String(document.id) !== document.id || !names.has(document.collection)) return []
            ;(mentioned.get(document.collection) ?? mentioned.set(document.collection, new Set()).get(document.collection)!).add(document.id)
            return [{ collection: document.collection, id: document.id, title: document.id }]
          })
          if (!documents.length) return []
          const entry: ViteHubConsoleDocumentActivity = { id: revision.id, ref: revision.ref, createdAt: revision.createdAt.toISOString(), action: revisionAction(revision.metadata), documents }
          const by = revisionAuthor(revision.metadata)
          if (by) entry.author = by
          return [entry]
        })
        const titles = new Map<string, string>()
        const readableMentions = new Map<string, ReadonlySet<string>>()
        const overviews = await Promise.all(collections.map(async (collection): Promise<ViteHubConsoleDocumentOverviewCollection> => {
          const statuses = await readableStatusesOf(context, collection)
          const states: Record<ViteHubConsoleDocumentState, number> = { draft: 0, published: 0, changed: 0, deleted: 0 }
          for (const status of statuses) states[status.state]++
          const pending = statuses.filter(status => status.state !== "published")
          const byId = new Map(statuses.map(status => [status.id, status]))
          const mentions = [...mentioned.get(collection.name) ?? []]
          const others = await readableIds(context, collection, mentions.filter(id => !byId.has(id)))
          const visible = mentions.filter(id => byId.has(id) || others.has(id))
          readableMentions.set(collection.name, new Set(visible))
          const withSchedule = statuses.filter(status => status.schedule)
          const recent = limit ? await recentDocuments(collection, statuses) : []
          const found = await summaries(collection, new Set([...pending.map(status => status.id), ...withSchedule.map(status => status.id), ...visible]), byId)
          for (const [id, summary] of found) titles.set(`${collection.name}\u0000${id}`, titleOf(collection, summary.data, id))
          const changes: ViteHubConsoleDocumentPendingChange[] = pending.map((status) => {
            const summary = found.get(status.id)
            const change: ViteHubConsoleDocumentPendingChange = {
              id: status.id,
              // SAFETY: `pending` leaves out published documents.
              state: status.state as ViteHubConsoleDocumentPendingChange["state"],
              digest: status.draft,
              title: titleOf(collection, summary?.data, status.id),
              updatedAt: status.state === "deleted" ? null : summary?.updatedAt ?? null,
            }
            if (status.issues) change.issues = status.issues
            return change
          })
          changes.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "") || left.id.localeCompare(right.id))
          const scheduled: ViteHubConsoleDocumentScheduledChange[] = withSchedule
            .flatMap(status => status.schedule ? [{ id: status.id, title: titleOf(collection, found.get(status.id)?.data, status.id), schedule: scheduleView(status.schedule) }] : [])
            .sort((left, right) => left.schedule.at.localeCompare(right.schedule.at) || left.id.localeCompare(right.id))
          return { name: collection.name, states, changes, scheduled, recent }
        }))
        const visibleActivity = activity.flatMap((entry) => {
          const documents = entry.documents.filter(document => readableMentions.get(document.collection)?.has(document.id))
          for (const document of documents) document.title = titles.get(`${document.collection}\u0000${document.id}`) ?? document.id
          return documents.length ? [{ ...entry, documents }] : []
        }).slice(0, limit)
        return { collections: overviews, activity: visibleActivity }
      })
    },

    async references(input, context): Promise<ViteHubConsoleDocumentReferences> {
      if (!isRecord(input) || !Array.isArray(input.pathnames)) throw invalidInput("references() requires { pathnames }.")
      const pathnames = [...new Set(input.pathnames.map(pathname => text(pathname, "pathnames")))]
      if (pathnames.length > maximumReferencePathnames) throw invalidInput(`pathnames must list at most ${maximumReferencePathnames} pathnames.`)
      const wanted = new Set(pathnames)
      const collections = await readable(context)
      return await attempt(async () => {
        const found = new Map<string, Map<string, ViteHubConsoleDocumentReference>>(pathnames.map(pathname => [pathname, new Map()]))
        await Promise.all(collections.map(async (collection) => {
          const local = new Map<string, Map<string, ViteHubConsoleDocumentReference>>(pathnames.map(pathname => [pathname, new Map()]))
          const add = (pathname: string, item: Pick<ContentDocumentSummary, "data" | "id">, ref: "draft" | "published") => {
            const documents = local.get(pathname)!
            const reference = documents.get(item.id)
            if (reference) {
              if (!reference.refs.includes(ref)) reference.refs.push(ref)
              return
            }
            documents.set(item.id, { collection: collection.name, id: item.id, title: titleOf(collection, item.data, item.id), refs: [ref] })
          }
          if (collectionsRuntime) {
            const [draftIndex, publishedIndex] = await Promise.all([
              collectionsRuntime.indexedDocuments(collection.name, "draft"),
              collectionsRuntime.indexedDocuments(collection.name, "published"),
            ])
            const sameRevision = draftIndex.revision !== null && draftIndex.revision === publishedIndex.revision
            const byDigest = new Map<string, Set<string>>()
            const matchesFor = (item: { digest: string, data: Record<string, unknown>, body: string }) => {
              const cached = byDigest.get(item.digest)
              if (cached) return cached
              const used = new Set<string>()
              usesPathname(item.data, wanted, used)
              if (collection.format === "markdown" && item.body) {
                for (const pathname of pathnames) {
                  if (!used.has(pathname) && markdownUsesPathname(item.body, pathname)) used.add(pathname)
                }
              }
              byDigest.set(item.digest, used)
              return used
            }
            for (const item of draftIndex.items) {
              for (const pathname of matchesFor(item)) {
                add(pathname, item, "draft")
                if (sameRevision) add(pathname, item, "published")
              }
            }
            if (!sameRevision) {
              for (const item of publishedIndex.items) {
                for (const pathname of matchesFor(item)) add(pathname, item, "published")
              }
            }
          }
          else {
            for (const ref of ["draft", "published"] as const) {
              let cursor: string | undefined
              do {
                const page = await collection.list(cursor ? { ref, limit: referencePageSize, cursor } : { ref, limit: referencePageSize })
                for (const item of page.items) {
                  const used = new Set<string>()
                  usesPathname(item.data, wanted, used)
                  for (const pathname of used) add(pathname, item, ref)
                }
                cursor = page.nextCursor ?? undefined
              } while (cursor)
              if (collection.format !== "markdown") continue
              cursor = undefined
              do {
                const page: ContentPage = await collection.list(cursor ? { ref, limit: referencePageSize, cursor } : { ref, limit: referencePageSize })
                for (const item of page.items) {
                  const document = await collection.get(item.id, { ref })
                  if (!document) continue
                  for (const pathname of pathnames) {
                    if (markdownUsesPathname(document.body, pathname)) add(pathname, item, ref)
                  }
                }
                cursor = page.nextCursor ?? undefined
              } while (cursor)
            }
          }
          const ids = await readableIds(context, collection, [...local.values()].flatMap(documents => [...documents.keys()]))
          for (const [pathname, documents] of local) {
            for (const [id, reference] of documents) {
              if (ids.has(id)) found.get(pathname)!.set(`${collection.name}\u0000${id}`, reference)
            }
          }
        }))
        return { references: Object.fromEntries([...found].map(([pathname, documents]) => [pathname, [...documents.values()]])) }
      })
    },

    async mediaAccess(context): Promise<ViteHubConsoleMediaAccess> {
      const access = await Promise.all(content.collections().map(collection => Promise.all((["read-draft", "write", "publish"] as const).map(action =>
        content.can({ user: context.user, collection: collection.name, action })))))
      return {
        read: access.some(([read]) => read),
        write: access.some(([read, write]) => read && write),
        manage: access.some(([read, write, publish]) => read && write && publish),
      }
    },

    async search(input, context) {
      if (!isRecord(input)) throw invalidInput("search() requires { query }.")
      const query = String(input.query) === input.query ? input.query.trim() : ""
      if (!query) throw invalidInput("query must be a non-empty string.")
      const limit = input.limit ?? 20
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximumSearchLimit) throw invalidInput(`limit must be an integer from 1 to ${maximumSearchLimit}.`)
      const collections = await readable(context)
      const needle = query.toLowerCase()
      return await attempt(async () => {
        const found = await Promise.all(collections.map(async (collection) => {
          const statuses = await readableStatusesOf(context, collection)
          const readable = statuses.filter(status => status.draft !== null).map(status => status.id)
          if (!readable.length) return []
          const page = await collection.list({ ref: "draft", search: query, filter: { id: readable }, limit })
          const byId = new Map(statuses.map(status => [status.id, status]))
          const items = new Map(page.items.map(item => [item.id, item]))
          const idMatches = statuses.filter(status => status.draft !== null && !items.has(status.id) && status.id.toLowerCase().includes(needle)).slice(0, limit)
          if (idMatches.length) {
            for (const [id, item] of await summaries(collection, new Set(idMatches.map(status => status.id)), byId)) items.set(id, item)
          }
          return [...items.values()].map((item) => {
            const title = titleOf(collection, item.data, item.id)
            const lower = title.toLowerCase()
            const rank = lower.startsWith(needle) ? 0 : lower.includes(needle) ? 1 : item.id.toLowerCase().includes(needle) ? 2 : 3
            const result: ViteHubConsoleDocumentSearchResult = { collection: collection.name, id: item.id, title, state: byId.get(item.id)?.state ?? "draft", updatedAt: item.updatedAt }
            return { rank, result }
          })
        }))
        const items = found.flat()
          .sort((left, right) => left.rank - right.rank || (right.result.updatedAt ?? "").localeCompare(left.result.updatedAt ?? ""))
          .slice(0, limit)
          .map(({ result }) => result)
        return { items }
      })
    },
  }
  return actions
}

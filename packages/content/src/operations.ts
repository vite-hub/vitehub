import { isPlainRecord } from "@vite-hub/internal/object"
import { operationRpcPath } from "@vite-hub/internal/operation-rpc"
import { defineOperation } from "@vite-hub/internal/operations"
import { hostedConsoleUrl, ViteHubError } from "@vite-hub/runtime"
import { normalizeConsoleProjectUrl } from "@vite-hub/runtime/internal/console"
import * as v from "valibot"

import { compileDocumentsPath, parseDocumentFile, renderDocumentFile } from "./documents.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { contentInputErrorCodes } from "./input-errors.ts"
import { dispatchContentRender } from "./preview.ts"
import { contentDraftShareUrl } from "./share-link.ts"
import { siteOrigin } from "./sitemap.ts"
import { contentSourceHeadsRuntime } from "./source-heads.ts"

import type { AnyOperation, OperationContext } from "@vite-hub/internal/operations"
import type {
  AnyContentCollection,
  ContentDocumentState,
  ContentDocumentStatus,
  ContentListOptions,
  ContentPublishOptions,
  ContentRawDocument,
  ContentRevisionsOptions,
  ContentWriteOptions,
} from "./collections-types.ts"
import type { ContentCheckResult } from "./check.ts"
import type { ContentFieldIssue } from "./documents.ts"
import type { ContentAction, ContentDocumentsRuntime } from "./index.ts"

type CollectionAction = Exclude<ContentAction, "read">
import type { ContentScheduleStatus } from "./schedules.ts"
import type { ContentSourceHead, ContentSourceHeads } from "./source-heads.ts"
import type { ContentSourcePreviewRoutes as ContentPreviewRoutes } from "./ref-routes.ts"
import type {
  ContentDevCollection,
  ContentDevCollectionsResult,
  ContentDevDiffResult,
  ContentDevHeadResult,
  ContentDevListResult,
  ContentDevPreviewsResult,
  ContentDevPublishResult,
  ContentDevRenderResult,
  ContentDevRemoveResult,
  ContentDevRevisionsResult,
  ContentDevSaveResult,
  ContentDevSchedulesResult,
  ContentDevShareResult,
  ContentDevShowResult,
  ContentDevSitemapResult,
  ContentDevStatusResult,
  ContentDevUnscheduleResult,
} from "./results.ts"

type ContentOperationsRuntime = Pick<ContentDocumentsRuntime, "can" | "collection" | "collections" | "hasPolicy" | "head" | "publish" | "revisions" | "schedule" | "schedules" | "sitemap" | "unschedule"> & Partial<Pick<ContentDocumentsRuntime, "canRenderDraft" | "preview" | "seo">>

const runtimeMembers = ["can", "collection", "collections", "publish", "revisions", "schedule", "schedules", "sitemap", "unschedule"]

const contentModuleKey = Symbol.for("vitehub.content.module")

type ContentModuleLoader = () => Promise<Record<string, unknown>>

/**
 * Installs the loader of the app's `server/content.ts`. The generated operations module of Content calls it, so the
 * operations read the same file in a deployed app and in `vite dev`, with or without a Console Content section.
 */
export function installContentModule(load: ContentModuleLoader): void {
  Reflect.set(globalThis, contentModuleKey, load)
}

type ContentPageRender = (request: Request) => Promise<Response>

const contentRenderKey = Symbol.for("vitehub.content.render")

/**
 * Installs the in-process fetch of the app, which `content.render` uses to render a page. The generated operations
 * module passes Nitro's `serverFetch`, so the request goes through the same plugins as a visitor's request.
 */
export function installContentRender(render: ContentPageRender): void {
  Reflect.set(globalThis, contentRenderKey, render)
}

async function renderPage(request: Request): Promise<Response | undefined> {
  const render: unknown = Reflect.get(globalThis, contentRenderKey)
  if (!(render instanceof Function)) return undefined
  const response: unknown = await Reflect.apply(render, undefined, [request])
  if (!(response instanceof Response)) throw withStatus(new ViteHubError("CONTENT_INVALID", "The app render did not return a Response."), 500)
  return response
}

function isRuntime(value: unknown): value is ContentOperationsRuntime {
  return value !== null && Object(value) === value && runtimeMembers.every(member => Reflect.get(Object(value), member) instanceof Function)
}

function withStatus<TError extends Error>(error: TError, status: number, fix?: string): TError {
  return Object.defineProperties(error, {
    ...(fix ? { fix: { configurable: true, enumerable: false, value: fix, writable: true } } : {}),
    status: { configurable: true, enumerable: false, value: status, writable: true },
  })
}

const errorStatus = new Map([
  ["CONTENT_INVALID", 422],
  ["CONTENT_LEASE_HELD", 409],
  ["CONTENT_NOT_FOUND", 404],
  ["CONTENT_R0007", 409],
  ["CONTENT_R0009", 400],
  ["CONTENT_R0011", 400],
  ["CONTENT_R0013", 409],
  ["CONTENT_R0019", 422],
  ["CONTENT_R0020", 409],
  ["CONTENT_R0021", 409],
  ["CONTENT_R0022", 424],
  ["CONTENT_R0069", 400],
  ["WORKSPACE_CONFLICT", 409],
])

function errorCode(error: unknown): string | undefined {
  const code: unknown = Reflect.get(Object(error), "code")
  return String(code) === code ? code : undefined
}

async function attempt<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  }
  catch (error) {
    const code = errorCode(error)
    const status = code === undefined ? undefined : errorStatus.get(code) ?? (contentInputErrorCodes.has(code) ? 400 : undefined)
    if (status && Reflect.get(Object(error), "status") === undefined) Object.assign(Object(error), { status })
    throw error
  }
}

async function contentRuntime(): Promise<ContentOperationsRuntime> {
  const load = Reflect.get(globalThis, contentModuleKey) as ContentModuleLoader | undefined
  if (!load) {
    throw withStatus(new ViteHubError("CONTENT_UNDEFINED", "This app has no server/content.ts, so there is no Content to work on."), 409, "Create server/content.ts with `export default defineContent({ ... })`.")
  }
  const content = (await load()).default
  if (!isRuntime(content)) {
    throw withStatus(new ViteHubError("CONTENT_UNDEFINED", "server/content.ts does not default-export a defineContent() runtime."), 409, "Write `export default defineContent({ ... })`.")
  }
  return content
}

function trusted(context: OperationContext): boolean {
  return context.surface === "cli" && (context.access.mode === "local" || context.access.mode === "open") && context.development === true
}

interface Guard {
  allow(action: CollectionAction, collection: string, id?: string): Promise<void>
  can(action: CollectionAction, collection: string, id?: string): Promise<boolean>
  readable(collection: string, ids: Iterable<string>): Promise<Set<string>>
}

function guard(content: ContentOperationsRuntime, context: OperationContext): Guard {
  const can = async (action: CollectionAction, collection: string, id?: string): Promise<boolean> => {
    if (trusted(context)) return true
    return await content.can({
      action,
      collection,
      user: context.user,
      ...(context.actor ? { actor: context.actor as never } : {}),
      ...(id === undefined ? {} : { id }),
    })
  }
  return {
    can,
    async allow(action, collection, id) {
      if (await can(action, collection, id)) return
      throw withStatus(contentErrorDiagnostics.CONTENT_FORBIDDEN({ action: action === "read-draft" ? "read drafts of" : action === "write" ? "edit" : "publish", target: id === undefined ? "collection" : "document" }), 403,
        content.hasPolicy ? "Ask for access, or allow the action in defineContent({ authorize })." : "Add authorize to defineContent(). Without a policy nobody can use Content outside `vite dev`.")
    },
    async readable(collection, ids) {
      const list = [...new Set(ids)]
      const allowed = await Promise.all(list.map(id => can("read-draft", collection, id)))
      return new Set(list.filter((_id, index) => allowed[index]))
    },
  }
}

function modelSurface(context: OperationContext): boolean {
  return context.surface === "agent" || context.surface === "mcp"
}

function leaseOption(lease: "override" | undefined, context: OperationContext): Pick<ContentWriteOptions, "lease"> {
  if (lease === undefined) return {}
  if (modelSurface(context) && !context.overrideLeases) {
    throw withStatus(contentErrorDiagnostics.CONTENT_FORBIDDEN({}), 403, "Tell the person you work for who is editing it, and try again after they finish. A developer allows overrides with operations({ overrideLeases: true }).")
  }
  return { lease }
}

async function write<T>(context: OperationContext, work: () => Promise<T>): Promise<T> {
  try {
    return await attempt(work)
  }
  catch (error) {
    if (!modelSurface(context) || errorCode(error) !== "CONTENT_LEASE_HELD") throw error
    const details: unknown = Reflect.get(Object(error), "details")
    const holder: unknown = Reflect.get(Object(details), "holder")
    const user: unknown = Reflect.get(Object(holder), "user")
    const name: unknown = Reflect.get(Object(user), "name") ?? Reflect.get(Object(user), "id")
    const document = `${String(Reflect.get(Object(details), "collection"))}/${String(Reflect.get(Object(details), "id"))}`
    throw withStatus(new ViteHubError("CONTENT_LEASE_HELD", `${String(name) === name ? name : "Someone"} is editing Content document ${JSON.stringify(document)}. Nothing was saved.`, { details: { ...Object(details) } }), 409, "Tell the person you work for, and try again after they finish.")
  }
}

function metadata(context: OperationContext): Record<string, unknown> {
  const author = Object.fromEntries(["id", "name", "email"].flatMap((key) => {
    const value = context.user?.[key]
    return String(value) === value && value ? [[key, value]] : []
  }))
  return {
    source: context.surface,
    ...(Object.keys(author).length ? { author } : {}),
    ...(context.actor?.id ? { agent: { actor: context.actor.id } } : {}),
  }
}

async function statusesOf(collection: AnyContentCollection): Promise<ContentDocumentStatus[]> {
  if (collection.kind === "documents") return await collection.status()
  const status = await collection.status()
  return status ? [status] : []
}

function titleOf(collection: AnyContentCollection, data: Record<string, unknown> | undefined, id: string): string {
  if (collection.kind === "singleton") return collection.label
  const title = collection.titleField && data ? data[collection.titleField] : undefined
  return String(title) === title && title.trim() ? title : id
}

function notFound(collection: string, id: string): Error {
  return withStatus(new ViteHubError("CONTENT_NOT_FOUND", `Content document ${JSON.stringify(`${collection}/${id}`)} exists on neither draft nor published.`), 404)
}

function invalid(message: string, fix?: string): Error {
  return withStatus(contentErrorDiagnostics.CONTENT_R0014({ message }), 400, fix)
}

function documentId(collection: AnyContentCollection, id: string | undefined, operation: string): string {
  if (id !== undefined) return id
  if (collection.kind === "singleton") return collection.id
  throw invalid(`The ${operation} operation requires a document id.`, "Pass the document id after the collection.")
}

async function readableCollections(content: ContentOperationsRuntime, access: Guard): Promise<AnyContentCollection[]> {
  const collections = content.collections()
  const allowed = await Promise.all(collections.map(async (collection) => {
    if (!await access.can("read-draft", collection.name)) return false
    return collection.kind === "singleton" ? await access.can("read-draft", collection.name, collection.id) : true
  }))
  return collections.filter((_collection, index) => allowed[index])
}

function selected(content: ContentOperationsRuntime, name: string | undefined): AnyContentCollection[] {
  return name === undefined ? content.collections() : [content.collection(name)]
}

const text = v.pipe(v.string(), v.minLength(1))
const optionalText = v.optional(text)
const ref = v.picklist(["draft", "published"])
const digest = v.nullable(text)
const expectation = v.object({ collection: text, digest, id: text })
const expectations = v.pipe(v.array(expectation), v.minLength(1))
const limit = v.pipe(v.number(), v.integer(), v.minValue(1))

const pendingChange = { draft: "add", changed: "update", deleted: "delete" } as const

const collections = defineOperation({
  cli: { command: "collections" },
  description: "List collections and singletons with their fields and document counts.",
  input: v.strictObject({}),
  kind: "read",
  name: "content.collections",
  run: async (_input, context): Promise<ContentDevCollectionsResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const visible = await readableCollections(content, access)
    return {
      collections: await Promise.all(visible.map(async (collection): Promise<ContentDevCollection> => {
        const statuses = await statusesOf(collection)
        const readable = await access.readable(collection.name, statuses.map(status => status.id))
        const states: Record<ContentDocumentState, number> = { draft: 0, published: 0, changed: 0, deleted: 0 }
        let documents = 0
        for (const status of statuses) {
          if (!readable.has(status.id)) continue
          states[status.state]++
          documents++
        }
        const entry: ContentDevCollection = {
          documents,
          fields: [...collection.fields],
          format: collection.format,
          kind: collection.kind,
          label: collection.label,
          name: collection.name,
          path: collection.path,
          states,
        }
        if (collection.titleField) entry.titleField = collection.titleField
        if (collection.kind === "singleton") entry.id = collection.id
        return entry
      })),
    }
  }),
  section: "content",
})

const list = defineOperation({
  cli: { command: "list", positional: ["collection"] },
  description: "List the documents of a collection with their state, title, and field issues. Reads the draft unless ref is published.",
  input: v.strictObject({ collection: text, cursor: optionalText, limit: v.optional(limit), ref: v.optional(ref), search: optionalText }),
  kind: "read",
  name: "content.list",
  run: async (input, context): Promise<ContentDevListResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    await access.allow("read-draft", collection.name)
    const selectedRef = input.ref ?? "draft"
    const options: ContentListOptions = { limit: input.limit ?? 50, ref: selectedRef }
    if (input.search !== undefined) options.search = input.search
    if (input.cursor !== undefined) options.cursor = input.cursor
    const statuses = await statusesOf(collection)
    const byId = new Map(statuses.map(status => [status.id, status]))
    const readable = await access.readable(collection.name, byId.keys())
    if (!readable.size) return { collection: collection.name, items: [], ref: selectedRef, total: 0 }
    options.filter = { id: [...readable] }
    const page = await collection.list(options)
    const result: ContentDevListResult = {
      collection: collection.name,
      items: page.items.map((item) => {
        const status = byId.get(item.id)
        const entry: ContentDevListResult["items"][number] = {
          id: item.id,
          state: status?.state ?? (selectedRef === "draft" ? "draft" : "published"),
          title: titleOf(collection, item.data, item.id),
          updatedAt: item.updatedAt,
        }
        if (selectedRef === "draft" && status?.issues) entry.issues = status.issues
        if (item.url !== undefined) entry.url = item.url
        return entry
      }),
      ref: selectedRef,
      total: page.total,
    }
    if (page.nextCursor) result.cursor = page.nextCursor
    return result
  }),
  section: "content",
})

function normalizeUrl(value: string): string {
  const path = value.split(/[?#]/, 1)[0] ?? value
  return path.length > 1 ? path.replace(/\/+$/, "") || "/" : path
}

function routePattern(collection: AnyContentCollection): RegExp | null {
  if (collection.urlPattern === undefined) return null
  const pattern = normalizeUrl(collection.urlPattern)
  const token = /:[A-Za-z_$][\w$]*/.exec(pattern)
  const prefix = token ? normalizeUrl(pattern.slice(0, token.index)) : pattern
  const source = prefix.replaceAll(/[$()*+.?[\\\]^{|}]/g, "\\$&")
  return new RegExp(`^${source}${token ? "" : "$"}`)
}

interface PathIndex {
  byPath: Map<string, string>
  head: string
}

const pathIndexes = new WeakMap<object, Map<string, PathIndex>>()

async function pathIndexOf(content: ContentOperationsRuntime, collection: AnyContentCollection, selectedRef: "draft" | "published"): Promise<Map<string, string>> {
  const head = await (content as Partial<Pick<ContentOperationsRuntime, "head">>).head?.(selectedRef) ?? null
  if (selectedRef === "published" && head === null && typeof content.head === "function") return new Map()
  const key = `${selectedRef}:${collection.name}`
  const cached = pathIndexes.get(content)?.get(key)
  if (head !== null && cached?.head === head) return cached.byPath
  const byPath = new Map<string, string>()
  let cursor: string | undefined
  do {
    const page = await collection.list({ limit: 1_000, ref: selectedRef, ...(cursor === undefined ? {} : { cursor }) })
    for (const item of page.items) if (item.url !== undefined && item.url !== null) byPath.set(normalizeUrl(item.url), item.id)
    cursor = page.nextCursor ?? undefined
  } while (cursor !== undefined)
  if (head !== null) {
    const indexes = pathIndexes.get(content) ?? new Map<string, PathIndex>()
    indexes.set(key, { byPath, head })
    pathIndexes.set(content, indexes)
  }
  return byPath
}

const resolveDocument = defineOperation({
  cli: { command: "resolve", positional: ["path"] },
  description: "Find the document whose public URL is a path, for the Edit button of the comments overlay. Null when no readable document has it.",
  input: v.strictObject({ path: v.pipe(v.string(), v.minLength(1), v.maxLength(2_000)) }),
  kind: "read",
  name: "content.resolve",
  run: async (input, context): Promise<{ collection: string, id: string } | null> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const wanted = normalizeUrl(input.path)
    const candidates = content.collections().filter(collection => collection.routable && (routePattern(collection)?.test(wanted) ?? true))
    const selectedRef = content.preview?.active() ? "draft" : "published"
    for (const collection of candidates) {
      const id = (await pathIndexOf(content, collection, selectedRef)).get(wanted)
      if (id !== undefined && (await access.readable(collection.name, [id])).has(id)) return { collection: collection.name, id }
    }
    return null
  }),
  section: "content",
})

async function issuesOf(collection: AnyContentCollection, id: string, selectedRef: "draft" | "published"): Promise<ContentFieldIssue[] | undefined> {
  try {
    return (await collection.get(id, { ref: selectedRef }))?.issues
  }
  catch (error) {
    if (errorCode(error) !== "CONTENT_INVALID") throw error
    const issues: unknown = Reflect.get(Object(Reflect.get(Object(error), "details")), "issues")
    // SAFETY: Content puts the ContentFieldIssue list of the invalid document in `details.issues`.
    return Array.isArray(issues) ? issues as ContentFieldIssue[] : undefined
  }
}

function documentTemplate(collection: AnyContentCollection, id: string): { path: string, text: string } {
  const path = collection.kind === "singleton"
    ? collection.path
    : (({ base, extension }) => `${base}${id}${extension}`)(compileDocumentsPath(collection.paths.slice(0, collection.paths.length / (collection.locales?.length ?? 1))))
  return { path, text: renderDocumentFile(Object.fromEntries(collection.fields.map(field => [field, null])), "", collection.format) }
}

const show = defineOperation({
  cli: { command: "show", positional: ["collection", "id"] },
  description: "Print the stored file of one document, frontmatter included, and its field issues. Omit the id for a singleton.",
  input: v.strictObject({ collection: text, create: v.optional(v.boolean()), id: optionalText, ref: v.optional(ref) }),
  kind: "read",
  name: "content.show",
  run: async (input, context): Promise<ContentDevShowResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "show")
    await access.allow("read-draft", collection.name, id)
    const selectedRef = input.ref ?? "draft"
    const [raw, status] = await Promise.all([collection.raw(id, { ref: selectedRef }), collection.status(id)])
    if (!raw) {
      if (!input.create || selectedRef !== "draft") throw notFound(collection.name, id)
      return { collection: collection.name, digest: null, id, ref: selectedRef, ...documentTemplate(collection, id), status }
    }
    const result: ContentDevShowResult = { collection: collection.name, digest: raw.digest, id, path: raw.path, ref: selectedRef, status, text: raw.text }
    const issues = await issuesOf(collection, id, selectedRef)
    if (issues?.length) result.issues = issues
    return result
  }),
  section: "content",
})

const status = defineOperation({
  cli: { command: "status", positional: ["collection", "id"] },
  description: "Show whether each document is draft, published, changed, or deleted, with field issues and schedules.",
  input: v.strictObject({ collection: optionalText, id: optionalText }),
  kind: "read",
  name: "content.status",
  run: async (input, context): Promise<ContentDevStatusResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    if (input.id !== undefined) {
      if (input.collection === undefined) throw invalid("Status of one document needs its collection.", "Pass the collection before the id.")
      const collection = content.collection(input.collection)
      await access.allow("read-draft", collection.name, input.id)
      const one = await collection.status(input.id)
      if (!one) throw notFound(collection.name, input.id)
      return { documents: [one] }
    }
    const documents: ContentDocumentStatus[] = []
    for (const collection of selected(content, input.collection)) {
      if (!await access.can("read-draft", collection.name)) continue
      const statuses = await statusesOf(collection)
      const readable = await access.readable(collection.name, statuses.map(entry => entry.id))
      documents.push(...statuses.filter(entry => readable.has(entry.id)))
    }
    return { documents }
  }),
  section: "content",
})

function diffSide(raw: ContentRawDocument | null): { digest: string, text: string } | null {
  return raw ? { digest: raw.digest, text: raw.text } : null
}

const diff = defineOperation({
  cli: { command: "diff", positional: ["collection", "id"] },
  description: "Read both stored files of one document, published and draft, to compare them. Omit the id for a singleton.",
  input: v.strictObject({ collection: text, id: optionalText }),
  kind: "read",
  name: "content.diff",
  run: async (input, context): Promise<ContentDevDiffResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "diff")
    await access.allow("read-draft", collection.name, id)
    const [state, published, draft] = await Promise.all([
      collection.status(id),
      collection.raw(id, { ref: "published" }),
      collection.raw(id, { ref: "draft" }),
    ])
    const path = draft?.path ?? published?.path
    if (!state || !path) throw notFound(collection.name, id)
    return { collection: collection.name, draft: diffSide(draft), id, path, published: diffSide(published), state: state.state }
  }),
  section: "content",
})

function requestSite(request: Request | undefined): string | undefined {
  if (!request) return undefined
  const { origin, pathname } = new URL(request.url)
  const mount = pathname.endsWith(operationRpcPath) ? pathname.slice(0, -operationRpcPath.length) : ""
  return `${origin}${mount}`
}

function sharePageUrl(path: string, site: string | undefined): string | undefined {
  if (!site || !path.startsWith("/") || path.startsWith("//")) return contentDraftShareUrl(path, site && `${site}/`)
  const { origin, pathname } = new URL(site)
  const mount = pathname === "/" ? "" : pathname
  const pagePath = path.split(/[?#]/, 1)[0]
  return contentDraftShareUrl(pagePath === mount || pagePath.startsWith(`${mount}/`) ? `${origin}${path}` : `${site}${path}`)
}

const share = defineOperation({
  cli: { command: "share", positional: ["collection", "id"] },
  description: "Return a token-free link to the draft of one document. It opens the Content tool on the published page, or opens the Console preview directly for an unpublished or moved page. The person who opens it must have draft read access. Omit the id for a singleton.",
  input: v.strictObject({ collection: text, id: optionalText }),
  kind: "read",
  name: "content.share",
  run: async (input, context): Promise<ContentDevShareResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "share")
    await access.allow("read-draft", collection.name, id)
    const state = await collection.status(id)
    if (!state) throw notFound(collection.name, id)
    if (state.state === "deleted") throw withStatus(new ViteHubError("CONTENT_NOT_FOUND", `Content document ${JSON.stringify(`${collection.name}/${id}`)} has no draft, because it is deleted on the draft.`), 404, "Restore the document with `vitehub content restore`, or share a document that has a draft.")
    const draft = await collection.get(id, { ref: "draft" })
    if (!draft) throw notFound(collection.name, id)
    const document = `${collection.name}/${id}`
    if (typeof draft.url !== "string" || !draft.url) throw withStatus(contentErrorDiagnostics.CONTENT_PAGE_URL_MISSING({ document }), 409)
    const requestBase = requestSite(context.request)
    const configuredSite = content.seo?.site
    const site = configuredSite === undefined ? requestBase : siteOrigin(configuredSite)
    const url = sharePageUrl(draft.url, site)
    if (url === undefined) throw withStatus(contentErrorDiagnostics.CONTENT_PAGE_URL_MISSING({ document, path: draft.url }), 409)
    if (state.state === "published") return { url }
    const published = state.state === "changed" ? await collection.get(id, { ref: "published" }) : undefined
    if (typeof published?.url === "string" && sharePageUrl(published.url, site) === url) return { url }
    const project = (requestBase && normalizeConsoleProjectUrl(requestBase)) || (site && normalizeConsoleProjectUrl(site))
    if (!project) throw withStatus(contentErrorDiagnostics.CONTENT_PAGE_URL_MISSING({ document, path: draft.url, preview: true }), 409)
    const segments = collection.kind === "singleton" ? [collection.name] : [collection.name, ...id.split("/")]
    return { url: hostedConsoleUrl(project, `/content/${segments.map(encodeURIComponent).join("/")}?draft`) }
  }),
  section: "content",
})

const maximumRenderBytes = 256 * 1_024

function renderUrl(path: string, site: string): URL {
  const origin = new URL(site).origin
  const url = URL.parse(path, origin)
  if (!url || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || url.origin !== origin || url.pathname.startsWith("//")) {
    throw withStatus(new ViteHubError("CONTENT_INVALID", `content.render takes a path of this site that starts with one "/", not ${JSON.stringify(path)}.`), 400, "Pass a path such as /blog/hello, with no host.")
  }
  return url
}

async function readCapped(response: Response): Promise<{ text: string, truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let bytes = 0
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) return { text: text + decoder.decode(), truncated: false }
    const room = maximumRenderBytes - bytes
    bytes += chunk.value.byteLength
    text += decoder.decode(chunk.value.subarray(0, room), { stream: true })
    if (bytes > maximumRenderBytes) {
      await reader.cancel()
      return { text: text + decoder.decode(), truncated: true }
    }
  }
}

const render = defineOperation({
  description: "Render one page of the site in the app and return its HTML, from the draft or from the published content, so you can check a saved draft without a browser. Give a path such as /blog/hello. A redirect is not followed: `location` says where it goes. The page renders without a user, and the HTML stops at 256 KiB. Draft rendering needs `authorizeDraftRender` and `read-draft` access to every collection.",
  cli: false,
  input: v.strictObject({ path: text, ref: v.optional(ref) }),
  kind: "read",
  name: "content.render",
  run: async (input, context): Promise<ContentDevRenderResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const selectedRef = input.ref ?? "draft"
    const url = renderUrl(input.path, context.request?.url ?? content.seo?.site ?? "http://localhost")
    if (selectedRef === "draft") {
      const { actor, user } = context
      const caller = actor ? { user, actor: { ...actor, meta: isPlainRecord(actor.meta) ? actor.meta : undefined } } : { user }
      if (!await content.canRenderDraft?.(caller)) {
        throw withStatus(new ViteHubError("CONTENT_FORBIDDEN", "This caller cannot render unrestricted drafts."), 403, "Set authorizeDraftRender in defineContent() for callers allowed to read every draft.")
      }
      await Promise.all(content.collections().map(collection => access.allow("read-draft", collection.name)))
    }
    const request = new Request(url, { headers: { accept: "text/html" }, redirect: "manual" })
    const response = await dispatchContentRender(request, selectedRef, renderPage)
    if (!response) throw withStatus(new ViteHubError("CONTENT_UNDEFINED", "This app cannot render pages in process."), 409, "Run the app on Nitro 3 with ViteHub, and build it again.")
    const { text, truncated } = await readCapped(response)
    const location = response.headers.get("location")
    return { ref: selectedRef, path: input.path, status: response.status, contentType: response.headers.get("content-type"), ...(location === null ? {} : { location }), html: text, truncated }
  }),
  section: "content",
})

const revisions = defineOperation({
  cli: { command: "revisions", positional: ["collection", "id"] },
  description: "List the revisions that saved, removed, restored, or published one document, newest first.",
  input: v.strictObject({ collection: text, cursor: optionalText, id: optionalText, limit: v.optional(limit), ref: v.optional(ref) }),
  kind: "read",
  name: "content.revisions",
  run: async (input, context): Promise<ContentDevRevisionsResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "revisions")
    await access.allow("read-draft", collection.name, id)
    const selectedRef = input.ref ?? "draft"
    const options: ContentRevisionsOptions = { ref: selectedRef }
    if (input.limit !== undefined) options.limit = input.limit
    if (input.cursor !== undefined) options.cursor = input.cursor
    const page = await content.revisions(collection.name, id, options)
    const result: ContentDevRevisionsResult = { collection: collection.name, id, ref: selectedRef, revisions: page.revisions }
    if (page.cursor) result.cursor = page.cursor
    return result
  }),
  section: "content",
})

const save = defineOperation({
  cli: { command: "edit", positional: ["collection", "id"] },
  description: "Save the whole stored file of one document to the draft. MCP requires ifDigest: the current draft digest, or null for creation. Fails while someone else holds the edit lease, unless lease is override.",
  input: v.strictObject({
    collection: text,
    id: optionalText,
    ifDigest: v.optional(digest),
    lease: v.optional(v.literal("override")),
    message: optionalText,
    text: v.string(),
  }),
  kind: "write",
  maxRequestBytes: 1024 * 1024 + 64 * 1024,
  name: "content.save",
  run: async (input, context): Promise<ContentDevSaveResult> => write(context, async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "save")
    await access.allow("write", collection.name, id)
    if (context.surface === "mcp" && input.ifDigest === undefined) {
      throw withStatus(contentErrorDiagnostics.CONTENT_R0009({ message: "content.save requires ifDigest on MCP calls." }), 400, "Read the draft with content_show and pass its digest, or pass null to create a new document.")
    }
    const lease = leaseOption(input.lease, context)
    const parsed = parseDocumentFile(input.text, collection.format)
    if (!("frontmatter" in parsed)) {
      throw withStatus(new ViteHubError("CONTENT_INVALID", `Content document ${JSON.stringify(`${collection.name}/${id}`)} cannot be read as ${collection.format}.`, { details: { collection: collection.name, id, issues: parsed.issues } }), 422)
    }
    const options: ContentWriteOptions = { metadata: metadata(context), ...lease }
    if (input.ifDigest !== undefined) options.ifDigest = input.ifDigest
    if (input.message !== undefined) options.message = input.message
    return saveResult(await collection.save(id, { body: parsed.body, data: parsed.frontmatter }, options))
  }),
  section: "content",
})

function saveResult(document: { collection: string, digest: string, id: string, issues?: ContentFieldIssue[] | undefined, path: string, revision: string }): ContentDevSaveResult {
  const result: ContentDevSaveResult = { collection: document.collection, digest: document.digest, id: document.id, path: document.path, revision: document.revision }
  if (document.issues?.length) result.issues = document.issues
  return result
}

const remove = defineOperation({
  cli: { command: "delete", positional: ["collection", "id"] },
  description: "Delete one document from the draft, pinned to the draft digest that you read. The next publish deletes it from the site. Fails while someone else holds the edit lease.",
  input: v.strictObject({
    collection: text,
    id: optionalText,
    ifDigest: text,
    lease: v.optional(v.literal("override")),
    message: optionalText,
  }),
  kind: "destructive",
  name: "content.remove",
  run: async (input, context): Promise<ContentDevRemoveResult> => write(context, async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "remove")
    await access.allow("write", collection.name, id)
    const options: ContentWriteOptions = { ifDigest: input.ifDigest, metadata: metadata(context), ...leaseOption(input.lease, context) }
    if (input.message !== undefined) options.message = input.message
    await collection.remove(id, options)
    return { collection: collection.name, id }
  }),
  section: "content",
})

const restore = defineOperation({
  cli: { command: "restore", positional: ["collection", "id"] },
  description: "Save the version of one document from an earlier revision as its draft. Publishes nothing. Pass ifDigest, the current draft digest or null, to restore only over what you read.",
  input: v.strictObject({
    collection: text,
    id: optionalText,
    ifDigest: v.optional(digest),
    lease: v.optional(v.literal("override")),
    message: optionalText,
    revision: text,
  }),
  kind: "write",
  name: "content.restore",
  run: async (input, context): Promise<ContentDevSaveResult> => write(context, async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "restore")
    await access.allow("write", collection.name, id)
    const options: ContentWriteOptions = { metadata: metadata(context), ...leaseOption(input.lease, context) }
    if (input.ifDigest !== undefined) options.ifDigest = input.ifDigest
    if (input.message !== undefined) options.message = input.message
    return saveResult(await collection.restore(id, input.revision, options))
  }),
  section: "content",
})

const publish = defineOperation({
  cli: { command: "publish" },
  description: "Publish draft documents in two steps. First call it with dryRun to list the changes and their draft digests: add collection to list one collection, and ids, which need collection, to list some of its documents. Then call it with only expect, the confirmed digests, and an optional message: collection and ids are not allowed then. Publishes in one revision; a draft saved after the dry run fails the publish.",
  input: v.strictObject({
    collection: optionalText,
    dryRun: v.optional(v.boolean()),
    expect: v.optional(expectations),
    ids: v.optional(v.pipe(v.array(text), v.minLength(1))),
    message: optionalText,
  }),
  kind: "destructive",
  name: "content.publish",
  readOnlyWhen: input => input.dryRun === true,
  run: async (input, context): Promise<ContentDevPublishResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    if (input.dryRun) {
      if (input.expect !== undefined) throw invalid("A publish dry run selects documents with collection and ids, not expect.")
      if (input.ids !== undefined && input.collection === undefined) throw invalid("Publishing documents by id requires a collection.")
      const documents: ContentDevPublishResult["documents"] = []
      for (const collection of selected(content, input.collection)) {
        if (!await access.can("read-draft", collection.name)) continue
        const statuses = input.ids === undefined
          ? await statusesOf(collection)
          : await Promise.all(input.ids.map(async (id) => {
              const found = await collection.status(id)
              if (!found) throw notFound(collection.name, id)
              return found
            }))
        const readable = await access.readable(collection.name, statuses.map(entry => entry.id))
        for (const entry of statuses) {
          if (entry.state === "published" || !readable.has(entry.id)) continue
          const document: ContentDevPublishResult["documents"][number] = { change: pendingChange[entry.state], collection: entry.collection, digest: entry.draft, id: entry.id }
          if (entry.issues) document.issues = entry.issues
          documents.push(document)
        }
      }
      return { documents, dryRun: true, revision: null }
    }
    if (input.expect === undefined) throw invalid("A publish needs expect: the draft digests from a dry run that the user confirmed.", "Run it with dryRun first, then send the digests it listed as expect.")
    if (input.collection !== undefined || input.ids !== undefined) throw invalid("A publish names its documents in expect. Do not combine it with collection or ids.")
    for (const document of input.expect) await access.allow("publish", document.collection, document.id)
    const options: ContentPublishOptions = { expect: input.expect, metadata: metadata(context) }
    if (input.message !== undefined) options.message = input.message
    const result = await content.publish(options)
    return {
      documents: result.documents,
      dryRun: false,
      revision: result.revision,
      ...(result.pullRequest ? { pullRequest: result.pullRequest } : {}),
      ...(result.previews ? { previews: result.previews.map(preview => ({ ...preview, expiresAt: preview.expiresAt.toISOString() })) } : {}),
    }
  }),
  section: "content",
})

const schedule = defineOperation({
  cli: { command: "schedule" },
  description: "Publish the listed draft documents at a later time, pinned to the digests of a dry run. A Schedule Definition that calls content.publishDue() runs it.",
  input: v.strictObject({ at: text, expect: expectations, message: optionalText }),
  kind: "destructive",
  name: "content.schedule",
  run: async (input, context) => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    for (const document of input.expect) await access.allow("publish", document.collection, document.id)
    return await content.schedule({ at: input.at, expect: input.expect, metadata: metadata(context), ...(input.message === undefined ? {} : { message: input.message }) })
  }),
  section: "content",
})

const unschedule = defineOperation({
  cli: { command: "unschedule", positional: ["schedule"] },
  description: "Cancel a pending schedule, or dismiss a failed one.",
  input: v.strictObject({ schedule: text }),
  kind: "destructive",
  name: "content.unschedule",
  run: async (input, context): Promise<ContentDevUnscheduleResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const found = (await content.schedules()).find(entry => entry.id === input.schedule)
    if (!found) throw withStatus(new ViteHubError("CONTENT_NOT_FOUND", `No schedule ${JSON.stringify(input.schedule)}. It already ran or was cancelled.`), 404)
    for (const document of found.expect) await access.allow("publish", document.collection, document.id)
    await content.unschedule(input.schedule, { metadata: metadata(context) })
    return { schedule: input.schedule }
  }),
  section: "content",
})

const schedules = defineOperation({
  cli: { command: "scheduled", positional: ["collection", "id"] },
  description: "List pending, overdue, and failed schedules, earliest first.",
  input: v.strictObject({ collection: optionalText, id: optionalText, status: v.optional(v.picklist(["pending", "overdue", "failed"] satisfies ContentScheduleStatus[])) }),
  kind: "read",
  name: "content.schedules",
  run: async (input, context): Promise<ContentDevSchedulesResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    if (input.id !== undefined && input.collection === undefined) throw invalid("Schedules of one document need its collection.", "Pass the collection before the id.")
    const collection = input.collection === undefined ? undefined : content.collection(input.collection)
    const id = collection && input.id === undefined && collection.kind === "singleton" ? collection.id : input.id
    const found = await content.schedules({
      ...(collection ? { collection: collection.name } : {}),
      ...(id === undefined ? {} : { id }),
      ...(input.status === undefined ? {} : { status: input.status }),
    })
    const readable = new Map<string, Set<string>>()
    for (const name of new Set(found.flatMap(entry => entry.expect.map(document => document.collection)))) {
      if (!await access.can("read-draft", name)) continue
      readable.set(name, await access.readable(name, found.flatMap(entry => entry.expect.filter(document => document.collection === name).map(document => document.id))))
    }
    return { schedules: found.filter(entry => entry.expect.every(document => readable.get(document.collection)?.has(document.id))) }
  }),
  section: "content",
})

const sitemap = defineOperation({
  cli: { command: "sitemap" },
  description: "List the sitemap URLs of published documents of collections, and documents of Sources, with a url.",
  input: v.strictObject({ site: optionalText }),
  kind: "read",
  name: "content.sitemap",
  run: async (input, context): Promise<ContentDevSitemapResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, context)
    const entries = await content.sitemap(input.site === undefined ? {} : { site: input.site })
    const collections = new Set(content.collections().map(collection => collection.name))
    const allowed = await Promise.all(entries.map(async entry => !collections.has(entry.collection) || (await access.can("read-draft", entry.collection) && await access.can("read-draft", entry.collection, entry.id))))
    return { entries: entries.filter((_entry, index) => allowed[index]) }
  }),
  section: "content",
})

function sourceHeads(content: ContentOperationsRuntime): ContentSourceHeads {
  const heads: unknown = Reflect.get(Object(content), "sources")
  const runtime = typeof heads === "object" && heads !== null ? contentSourceHeadsRuntime(heads) : undefined
  if (!runtime) throw invalid("This Content runtime has no Source heads. Update @vite-hub/content.")
  return runtime.api
}

function headNames(heads: ContentSourceHeads): string[] {
  return contentSourceHeadsRuntime(heads)?.names() ?? []
}

function headSource(heads: ContentSourceHeads, source: string | undefined): string | undefined {
  if (source !== undefined) return source
  const names = headNames(heads)
  if (names.length > 1) throw invalid(`This app has ${names.length} github() Sources: ${names.join(", ")}. Name the Source, such as \`vitehub content advance ${names[0]}\`.`)
  return names[0]
}

const sourceName = v.optional(text)

const head = defineOperation({
  cli: { command: "head", positional: ["source"] },
  description: "Show the commit that each github() Source serves, the rejected commit, the last webhook delivery, and what holds the head back.",
  input: v.strictObject({ source: sourceName }),
  kind: "read",
  name: "content.head",
  run: async (input): Promise<ContentDevHeadResult> => attempt(async () => {
    const heads = sourceHeads(await contentRuntime())
    const names = input.source === undefined ? headNames(heads) : [input.source]
    return { heads: await Promise.all(names.map(name => heads.head(name))) }
  }),
  section: "content",
})

const advance = defineOperation({
  cli: { command: "advance", positional: ["source"] },
  description: "Move the head of a github() Source to the latest commit of its branch when every document parses and `content check` finds no error. A pinned head does not move.",
  input: v.strictObject({ source: sourceName }),
  kind: "write",
  name: "content.advance",
  run: async (input): Promise<ContentSourceHead> => attempt(async () => {
    const heads = sourceHeads(await contentRuntime())
    return await heads.advance(headSource(heads, input.source))
  }),
  section: "content",
})

const pin = defineOperation({
  cli: { command: "pin", positional: ["sha", "source"] },
  description: "Serve one full commit SHA of a github() Source until unpin, for example to roll back. The commit must parse and pass the check.",
  input: v.strictObject({ sha: text, source: sourceName }),
  kind: "destructive",
  name: "content.pin",
  run: async (input): Promise<ContentSourceHead> => attempt(async () => {
    const heads = sourceHeads(await contentRuntime())
    return await heads.pin(input.sha, headSource(heads, input.source))
  }),
  section: "content",
})

const unpin = defineOperation({
  cli: { command: "unpin", positional: ["source"] },
  description: "Remove the pin of a github() Source and move its head to the latest valid commit of its branch.",
  input: v.strictObject({ source: sourceName }),
  kind: "destructive",
  name: "content.unpin",
  run: async (input): Promise<ContentSourceHead> => attempt(async () => {
    const heads = sourceHeads(await contentRuntime())
    return await heads.unpin(headSource(heads, input.source))
  }),
  section: "content",
})

const previews = defineOperation({
  cli: { command: "previews" },
  description: "List the /pr/<number>/<path> preview links of the pages that a pull request adds or changes. A private pull request, such as a CMS publish, gets signed links.",
  input: v.strictObject({
    pr: v.pipe(v.number(), v.integer(), v.minValue(1)),
    site: optionalText,
    maxAge: v.optional(v.pipe(v.number(), v.integer(), v.minValue(60), v.maxValue(86_400))),
  }),
  kind: "write",
  name: "content.previews",
  run: async (input): Promise<ContentDevPreviewsResult> => attempt(async () => {
    const sources: unknown = Reflect.get(Object(await contentRuntime()), "sources")
    if (typeof sources !== "object" || sources === null || !(Reflect.get(sources, "previewLinks") instanceof Function)) {
      throw invalid("This Content runtime has no preview links. Update @vite-hub/content.")
    }
    // SAFETY: `sources` of a defineContent() runtime with previewLinks() is ContentSourcePreviewRoutes.
    const routes = sources as ContentPreviewRoutes
    const links = await routes.previewLinks(input.pr, { ...(input.site === undefined ? {} : { site: input.site }), ...(input.maxAge === undefined ? {} : { maxAge: input.maxAge }) })
    return { ...links, expiresAt: links.expiresAt?.toISOString() ?? null }
  }),
  section: "content",
})

function contentChecker(content: ContentOperationsRuntime): (options: { source?: string, sha?: string }) => Promise<ContentCheckResult> {
  const method: unknown = Reflect.get(Object(content), "check")
  if (typeof method !== "function") throw invalid("This Content runtime has no check(). Update @vite-hub/content.")
  return options => Reflect.apply(method, content, [options]) as Promise<ContentCheckResult>
}

const check = defineOperation({
  cli: { command: "check", positional: ["source"] },
  description: "Check the documents of the Sources: frontmatter against the schema, links to missing pages or headings, and title and description rules. A github() Source is checked at sha, or at the latest commit of its branch.",
  input: v.strictObject({ source: sourceName, sha: v.optional(text) }),
  kind: "read",
  name: "content.check",
  run: async (input): Promise<ContentCheckResult> => attempt(async () => {
    const run = contentChecker(await contentRuntime())
    return await run({ ...(input.source === undefined ? {} : { source: input.source }), ...(input.sha === undefined ? {} : { sha: input.sha }) })
  }),
  section: "content",
})

/** The Content operations. The Console, `vitehub content`, and agents call them. `content.can()` is the policy. */
export const contentOperations: readonly AnyOperation[] = [collections, list, resolveDocument, show, status, diff, share, render, revisions, save, remove, restore, publish, schedule, unschedule, schedules, sitemap, previews, head, advance, pin, unpin, check]

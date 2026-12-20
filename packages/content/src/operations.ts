import { isPlainRecord } from "@vite-hub/internal/object"
import { operationRpcBase, operationRpcPath } from "@vite-hub/internal/operation-rpc"
import { defineOperation } from "@vite-hub/internal/operations"
import { siteDraftLink } from "@vite-hub/internal/site-token"
import { ViteHubError } from "@vite-hub/runtime"
import * as v from "valibot"

import { compileDocumentsPath, parseDocumentFile, renderDocumentFile } from "./documents.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { dispatchContentRender } from "./preview.ts"
import { contentWriteRequestBytes } from "./results.ts"
import { renameOperation } from "./operations-rename.ts"
import { contentMissingReferences, contentReferenceFields, contentUsedIn, documentReferences } from "./reference.ts"
import { redactRenameRevision } from "./renames.ts"
import { schemaOperation } from "./operations-schema.ts"
import { siteOrigin } from "./sitemap.ts"
import { contentSourceHeadsRuntime } from "./source-heads.ts"
import { attempt, contentModuleKey, contentRuntime, defineContentOperation, digest, documentId, errorCode, expectation, guard, invalid, leaseOption, limit, metadata, notFound, optionalText, readableCollections, readableRename, ref, selected, statusesOf, tenantRuntime, text, withStatus, write } from "./operation-helpers.ts"
import { titleOf } from "./title-case.ts"

import type { AnyOperation } from "@vite-hub/internal/operations"
import type { Duration } from "@vite-hub/runtime"
import type {
  AnyContentCollection,
  ContentDocumentState,
  ContentDocumentStatus,
  ContentListOptions,
  ContentPublishOptions,
  ContentRawDocument,
  ContentRef,
  ContentRevisionsOptions,
  ContentWriteOptions,
} from "./collections-types.ts"
import type { ContentCheckResult } from "./check.ts"
import type { ContentFieldIssue } from "./documents.ts"
import type { ContentModuleLoader, ContentOperationsRuntime } from "./operation-helpers.ts"
import type { ReferenceReadPolicy } from "./reference.ts"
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
  ContentDevPurgeResult,
  ContentDevSchedulesResult,
  ContentDevShareResult,
  ContentDevShowResult,
  ContentDevSitemapResult,
  ContentDevStatusResult,
  ContentDevTenantsResult,
  ContentDevTrashResult,
  ContentDevUnscheduleResult,
} from "./results.ts"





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






const expectations = v.pipe(v.array(expectation), v.minLength(1))

function pendingChange(state: Exclude<ContentDocumentState, "published">) {
  return state === "draft" ? "add" : state === "changed" ? "update" : "delete"
}

const collections = defineContentOperation({
  description: "List collections and singletons with their fields and document counts.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "content.collections",
  run: async (_input, ctx): Promise<ContentDevCollectionsResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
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

const snapshot = defineContentOperation({
  cli: { command: ["content", "export"] },
  description: "Read all declared collections at one published revision. Excludes drafts, history, Sources and Blob data.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "content.snapshot",
  run: async (_input, ctx) => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const revision = await content.head("published")
    const documents: Array<{ collection: string, id: string, text: string }> = []
    for (const collection of content.collections()) {
      await access.allow("read-draft", collection.name)
      if (collection.locales) throw invalid(`Cannot export localized collection ${collection.name}.`)
      if (!revision) continue
      const files = await content.checkDocuments(collection.name, revision, async (id) => {
        await access.allow("read-draft", collection.name, id)
        return true
      })
      for (const { id, issues, text } of files) {
        if (issues?.length) throw invalid(`Cannot export invalid published document ${collection.name}/${id}. Run vitehub content check.`)
        documents.push({ collection: collection.name, id, text })
      }
    }
    return { documents, revision }
  }),
  section: "content",
})

const list = defineContentOperation({
  cli: { positional: ["collection"] },
  description: "List the documents of a collection with their state, title, and field issues. Reads the draft unless ref is published.",
  input: v.strictObject({ collection: text, cursor: optionalText, limit: v.optional(limit), ref: v.optional(ref), search: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.list",
  run: async (input, ctx): Promise<ContentDevListResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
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
  let revision: string | undefined
  do {
    const page = await collection.list({ limit: 1_000, ...(revision ? { revision } : { ref: selectedRef }), ...(cursor === undefined ? {} : { cursor }) })
    revision ??= page.revision ?? undefined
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

const resolveDocument = defineContentOperation({
  cli: { positional: ["path"] },
  description: "Find the document whose public URL is a path, for the Edit button of the comments overlay. Null when no readable document has it.",
  input: v.strictObject({ path: v.pipe(v.string(), v.minLength(1), v.maxLength(2_000)) }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.resolve",
  run: async (input, ctx): Promise<{ collection: string, id: string } | null> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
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

async function documentAndIssues(collection: AnyContentCollection, id: string, selectedRef: "draft" | "published") {
  try {
    const document = await collection.get(id, { ref: selectedRef })
    return { document, issues: document?.issues }
  }
  catch (error) {
    if (errorCode(error) !== "CONTENT_INVALID") throw error
    const issues: unknown = Reflect.get(Object(Reflect.get(Object(error), "details")), "issues")
    // SAFETY: Content puts the ContentFieldIssue list of the invalid document in `details.issues`.
    return { document: null, issues: Array.isArray(issues) ? issues as ContentFieldIssue[] : undefined }
  }
}

function documentTemplate(collection: AnyContentCollection, id: string): { path: string, text: string } {
  const path = collection.kind === "singleton"
    ? collection.path
    : (({ base, extension }) => `${base}${id}${extension}`)(compileDocumentsPath(collection.paths.slice(0, collection.paths.length / (collection.locales?.length ?? 1))))
  return { path, text: renderDocumentFile(Object.fromEntries(collection.fields.map(field => [field, null])), "", collection.format) }
}

const show = defineContentOperation({
  cli: { positional: ["collection", "id"] },
  description: "Print the stored file of one document, frontmatter included, and its field issues. Omit the id for a singleton.",
  input: v.strictObject({ collection: text, create: v.optional(v.boolean()), id: optionalText, ref: v.optional(ref) }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.show",
  run: async (input, ctx): Promise<ContentDevShowResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "show")
    const canRead: ReferenceReadPolicy = (name, id) => access.can("read-draft", name, id)
    await access.allow("read-draft", collection.name, id)
    const selectedRef = input.ref ?? "draft"
    const [raw, state] = await Promise.all([collection.raw(id, { ref: selectedRef }), collection.status(id)])
    const status = state && await readableRename(state, canRead)
    if (!raw) {
      if (!input.create || selectedRef !== "draft") throw notFound(collection.name, id)
      return { collection: collection.name, digest: null, id, ref: selectedRef, ...documentTemplate(collection, id), status }
    }
    const result: ContentDevShowResult = { collection: collection.name, digest: raw.digest, id, path: raw.path, ref: selectedRef, status, text: raw.text }
    const { document, issues } = await documentAndIssues(collection, id, selectedRef)
    if (issues?.length) result.issues = issues
    const all = content.collections()
    if (document && contentReferenceFields(collection.schema).length) result.references = await documentReferences(all, collection, document, selectedRef, canRead)
    if (all.some(other => contentReferenceFields(other.schema).some(field => field.collection === collection.name))) result.usedIn = await contentUsedIn(all, collection.name, id, selectedRef, canRead)
    return result
  }),
  section: "content",
})

async function withReferenceWarnings(content: ContentOperationsRuntime, collections: AnyContentCollection[], documents: ContentDocumentStatus[], canRead: ReferenceReadPolicy, id?: string): Promise<ContentDevStatusResult> {
  const missing = await contentMissingReferences(content.collections(), "draft", collections, canRead)
  const warnings = id === undefined ? missing : missing.filter(warning => warning.id === id)
  return warnings.length ? { documents, warnings } : { documents }
}

const status = defineContentOperation({
  cli: { positional: ["collection", "id"] },
  description: "Show whether each document is draft, published, changed, or deleted, with field issues and schedules.",
  input: v.strictObject({ collection: optionalText, id: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.status",
  run: async (input, ctx): Promise<ContentDevStatusResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const canRead: ReferenceReadPolicy = (name, id) => access.can("read-draft", name, id)
    if (input.id !== undefined) {
      if (input.collection === undefined) throw invalid("Status of one document needs its collection.", "Pass the collection before the id.")
      const collection = content.collection(input.collection)
      await access.allow("read-draft", collection.name, input.id)
      const one = await collection.status(input.id)
      if (!one) throw notFound(collection.name, input.id)
      return withReferenceWarnings(content, [collection], [await readableRename(one, canRead)], canRead, input.id)
    }
    const documents: ContentDocumentStatus[] = []
    const shown: AnyContentCollection[] = []
    for (const collection of selected(content, input.collection)) {
      if (!await access.can("read-draft", collection.name)) continue
      const statuses = await statusesOf(collection)
      const readable = await access.readable(collection.name, statuses.map(entry => entry.id))
      documents.push(...await Promise.all(statuses.filter(entry => readable.has(entry.id)).map(entry => readableRename(entry, canRead))))
      shown.push(collection)
    }
    return withReferenceWarnings(content, shown, documents, canRead)
  }),
  section: "content",
})

function diffSide(raw: ContentRawDocument | null): { digest: string, text: string } | null {
  return raw ? { digest: raw.digest, text: raw.text } : null
}

const diff = defineContentOperation({
  cli: { positional: ["collection", "id"] },
  description: "Read both stored files of one document, published and draft, to compare them. Omit the id for a singleton.",
  input: v.strictObject({ collection: text, id: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.diff",
  run: async (input, ctx): Promise<ContentDevDiffResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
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
  return `${origin}${operationRpcBase(pathname)?.slice(0, -operationRpcPath.length) ?? ""}`
}

const share = defineContentOperation({
  cli: { positional: ["collection", "id"] },
  description: "Return a token-free link to the draft of one document. It opens the draft on the page of the document for a person who is signed in to the Console, with no Console page in between. The person who opens it must have draft read access. Omit the id for a singleton.",
  input: v.strictObject({ collection: text, id: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.share",
  run: async (input, ctx): Promise<ContentDevShareResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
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
    const requestBase = requestSite(ctx.app.request)
    const configuredSite = content.seo?.site
    const site = requestBase ?? (configuredSite === undefined ? undefined : siteOrigin(configuredSite))
    if (site === undefined) throw withStatus(contentErrorDiagnostics.CONTENT_PAGE_URL_MISSING({ document, path: draft.url }), 409)
    return { url: siteDraftLink(site, { section: "content", collection: collection.name, id }) }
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

const render = defineContentOperation({
  description: "Render one page of the site in the app and return its HTML, from the draft or from the published content, so you can check a saved draft without a browser. Give a path such as /blog/hello. A redirect is not followed: `location` says where it goes. The page renders without a user, and the HTML stops at 256 KiB. Draft rendering needs `authorizeDraftRender` and `read-draft` access to every collection.",
  input: v.strictObject({ path: text, ref: v.optional(ref) }),
  exclude: { cli: "A terminal has no use for the HTML of a page. Read a document with `vitehub content get`." },
  kind: "read",
  mcp: { catalog: true },
  name: "content.render",
  run: async (input, ctx): Promise<ContentDevRenderResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const selectedRef = input.ref ?? "draft"
    const url = renderUrl(input.path, ctx.app.request?.url ?? content.seo?.site ?? "http://localhost")
    if (selectedRef === "draft") {
      const { actor, user } = ctx.app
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

const revisions = defineContentOperation({
  cli: { positional: ["collection", "id"] },
  description: "List the revisions that saved, removed, restored, or published one document, newest first.",
  input: v.strictObject({ collection: text, cursor: optionalText, id: optionalText, limit: v.optional(limit), ref: v.optional(ref) }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.revisions",
  run: async (input, ctx): Promise<ContentDevRevisionsResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "revisions")
    await access.allow("read-draft", collection.name, id)
    const selectedRef = input.ref ?? "draft"
    const options: ContentRevisionsOptions = { ref: selectedRef, canReadDocument: (name, id) => access.can("read-draft", name, id) }
    if (input.limit !== undefined) options.limit = input.limit
    if (input.cursor !== undefined) options.cursor = input.cursor
    const page = await content.revisions(collection.name, id, options)
    const result: ContentDevRevisionsResult = { collection: collection.name, id, ref: selectedRef, revisions: page.revisions }
    if (page.cursor) result.cursor = page.cursor
    return result
  }),
  section: "content",
})

const save = defineContentOperation({
  cli: { command: ["content", "edit"], positional: ["collection", "id"] },
  description: "Save the whole stored file of one document to the draft. MCP requires ifDigest: the current draft digest, or null for creation. Fails while someone else holds the edit lease, unless lease is override.",
  input: v.strictObject({
    collection: text,
    id: optionalText,
    ifDigest: v.optional(digest),
    ifPublishedDigest: v.optional(digest),
    lease: v.optional(v.literal("override")),
    message: optionalText,
    text: v.string(),
  }),
  kind: "write",
  mcp: { catalog: true },
  http: { maxBytes: contentWriteRequestBytes },
  name: "content.save",
  scope: () => "edit",
  run: async (input, ctx): Promise<ContentDevSaveResult> => write(ctx, async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "save")
    await access.allow("write", collection.name, id)
    if (ctx.caller === "mcp" && input.ifDigest === undefined) {
      throw withStatus(contentErrorDiagnostics.CONTENT_R0009({ message: "content.save requires ifDigest on MCP calls." }), 400, "Read the draft with content_show and pass its digest, or pass null to create a new document.")
    }
    const lease = leaseOption(input.lease, ctx)
    const parsed = parseDocumentFile(input.text, collection.format)
    if (!("frontmatter" in parsed)) {
      throw withStatus(new ViteHubError("CONTENT_INVALID", `Content document ${JSON.stringify(`${collection.name}/${id}`)} cannot be read as ${collection.format}.`, { details: { collection: collection.name, id, issues: parsed.issues } }), 422)
    }
    const options: ContentWriteOptions = { metadata: metadata(ctx), ...lease }
    if (input.ifDigest !== undefined) options.ifDigest = input.ifDigest
    if (input.ifPublishedDigest !== undefined) options.ifPublishedDigest = input.ifPublishedDigest
    if (input.message !== undefined) options.message = input.message
    return saveResult(await collection.save(id, { body: parsed.body, data: parsed.frontmatter }, options))
  }),
  section: "content",
  report: () => "Saved the document to the draft.",
})

function saveResult(document: { collection: string, digest: string, id: string, issues?: ContentFieldIssue[] | undefined, path: string, revision: string }): ContentDevSaveResult {
  const result: ContentDevSaveResult = { collection: document.collection, digest: document.digest, id: document.id, path: document.path, revision: document.revision }
  if (document.issues?.length) result.issues = document.issues
  return result
}

const remove = defineContentOperation({
  cli: { command: ["content", "delete"], positional: ["collection", "id"] },
  description: "Delete one document from the draft, pinned to the draft digest that you read. The next publish deletes it from the site. Fails while someone else holds the edit lease.",
  input: v.strictObject({
    collection: text,
    id: optionalText,
    ifDigest: text,
    lease: v.optional(v.literal("override")),
    message: optionalText,
  }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "content.remove",
  scope: () => "edit",
  run: async (input, ctx): Promise<ContentDevRemoveResult> => write(ctx, async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "remove")
    await access.allow("write", collection.name, id)
    const options: ContentWriteOptions = { ifDigest: input.ifDigest, metadata: metadata(ctx), ...leaseOption(input.lease, ctx) }
    if (input.message !== undefined) options.message = input.message
    await collection.remove(id, options)
    return { collection: collection.name, id }
  }),
  section: "content",
  report: () => "Deleted the document from the draft.",
})

const restore = defineContentOperation({
  cli: { positional: ["collection", "id"] },
  description: "Save the version of one document from an earlier revision as its draft. Without a revision, restore the last version of a document in the trash. Publishes nothing. Pass ifDigest, the current draft digest or null, to restore only over what you read.",
  input: v.strictObject({
    collection: text,
    id: optionalText,
    ifDigest: v.optional(digest),
    lease: v.optional(v.literal("override")),
    locale: optionalText,
    message: optionalText,
    revision: optionalText,
  }),
  kind: "write",
  mcp: { catalog: true },
  name: "content.restore",
  scope: () => "edit",
  run: async (input, ctx): Promise<ContentDevSaveResult> => write(ctx, async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "restore")
    await access.allow("write", collection.name, id)
    const options: ContentWriteOptions = { metadata: metadata(ctx), ...leaseOption(input.lease, ctx) }
    if (input.ifDigest !== undefined) options.ifDigest = input.ifDigest
    if (input.message !== undefined) options.message = input.message
    options.canReadDocument = (name, id) => access.can("read-draft", name, id)
    if (input.locale !== undefined) {
      if (input.revision !== undefined) throw invalid("Pass locale only when restoring from the trash.")
      options.locale = input.locale
    }
    return saveResult(input.revision === undefined ? await collection.restore(id, options) : await collection.restore(id, input.revision, options))
  }),
  section: "content",
  report: () => "Saved the earlier version of the document as its draft.",
})

const trash = defineContentOperation({
  cli: { positional: ["collection"] },
  description: "List the documents removed from the draft and not restored, with when and by whom, sorted by path. A published document stays on the site until the deletion is published. Restore one with content.restore, without a revision.",
  input: v.strictObject({ collection: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.trash",
  run: async (input, ctx): Promise<ContentDevTrashResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const found = input.collection === undefined ? await content.trash() : await content.collection(input.collection).trash()
    const readable = new Map<string, Set<string>>()
    for (const name of new Set(found.map(entry => entry.collection))) {
      if (await access.can("read-draft", name)) readable.set(name, await access.readable(name, found.filter(entry => entry.collection === name).map(entry => entry.id)))
    }
    return { entries: found.filter(entry => readable.get(entry.collection)?.has(entry.id)) }
  }),
  section: "content",
})

const purge = defineContentOperation({
  cli: { positional: ["collection", "id"] },
  description: "Drop the trash record of one document, or of every document removed longer ago than olderThan, such as \"30d\". The revisions keep the text. Needs the permission to publish.",
  input: v.strictObject({
    collection: optionalText,
    id: optionalText,
    olderThan: v.optional(v.custom<Duration>(value => typeof value === "string" && /^\d+(?:\.\d+)? ?[a-z]+$/i.test(value), "Pass a duration such as 30d.")),
  }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "content.purge",
  run: async (input, ctx): Promise<ContentDevPurgeResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    if (input.olderThan !== undefined) {
      if (input.collection !== undefined || input.id !== undefined) throw invalid("olderThan purges every collection, so it takes no collection or id.", "Pass a collection and an id, or only olderThan.")
      return { purged: await content.purgeTrash({
        olderThan: input.olderThan,
        authorize: (name, id) => access.allow("publish", name, id),
      }) }
    }
    if (input.collection === undefined) throw invalid("Purge needs a collection and an id, or olderThan.", "Pass a collection and an id, or --older-than.")
    const collection = content.collection(input.collection)
    const id = documentId(collection, input.id, "purge")
    await access.allow("publish", collection.name, id)
    const purged = (await collection.trash()).filter(entry => entry.id === id)
    await collection.purge(id)
    return { purged }
  }),
  section: "content",
  report: result => `Dropped ${result.purged.length} trash record${result.purged.length === 1 ? "" : "s"}.`,
})

const publish = defineContentOperation({
  description: "Publish draft documents in two steps. First call it with dryRun to list the changes and their draft digests: add collection to list one collection, and ids, which need collection, to list some of its documents. Then call it with only expect, the confirmed digests, and an optional message: collection and ids are not allowed then. Publishes in one revision; a draft saved after the dry run fails the publish.",
  input: v.strictObject({
    collection: optionalText,
    dryRun: v.optional(v.boolean()),
    expect: v.optional(expectations),
    ifHead: v.optional(v.nullable(text)),
    ids: v.optional(v.pipe(v.array(text), v.minLength(1))),
    message: optionalText,
    sourceOnly: v.optional(v.boolean()),
  }),
  kind: "destructive",
  mcp: { catalog: true },
  http: { maxBytes: contentWriteRequestBytes },
  name: "content.publish",
  readOnlyWhen: input => input.dryRun === true,
  run: async (input, ctx): Promise<ContentDevPublishResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    if (input.dryRun) {
      const canRead: ReferenceReadPolicy = (name, id) => access.can("read-draft", name, id)
      if (input.expect !== undefined) throw invalid("A publish dry run selects documents with collection and ids, not expect.")
      if (input.ids !== undefined && input.collection === undefined) throw invalid("Publishing documents by id requires a collection.")
      const documents: ContentDevPublishResult["documents"] = []
      for (const collection of selected(content, input.collection)) {
        if (!await access.can("read-draft", collection.name)) continue
        const locales = collection.kind === "documents" && !input.sourceOnly ? collection.locales ?? [undefined] : [undefined]
        const ids = input.ids === undefined ? undefined : await access.readable(collection.name, input.ids)
        const statuses = (await Promise.all(locales.map(async (locale) => {
          if (!ids) return await statusesOf(collection, locale)
          const entries = await Promise.all([...ids].map(id => collection.kind === "documents" && locale !== undefined ? collection.status(id, { locale }) : collection.status(id)))
          return entries.filter(entry => entry !== null)
        }))).flat()
        if (ids) {
          const found = new Set(statuses.map(entry => entry.id))
          for (const id of ids) if (!found.has(id)) throw notFound(collection.name, id)
        }
        const readable = await access.readable(collection.name, statuses.map(entry => entry.id))
        const pending = statuses.filter(entry => entry.state !== "published" && readable.has(entry.id))
        const deletions = new Set(pending.filter(entry => entry.state === "deleted").map(entry => JSON.stringify([entry.locale, entry.id])))
        for (const entry of pending) {
          if (entry.state === "published") continue
          const document: ContentDevPublishResult["documents"][number] = { change: pendingChange(entry.state), collection: entry.collection, digest: entry.draft, id: entry.id, ...(entry.locale === undefined ? {} : { locale: entry.locale }) }
          if (entry.issues) document.issues = entry.issues
          if (entry.renamedFrom !== undefined && deletions.has(JSON.stringify([entry.locale, entry.renamedFrom]))) document.renamedFrom = entry.renamedFrom
          const usedIn = entry.state === "deleted" ? await contentUsedIn(content.collections(), collection.name, entry.id, "draft", canRead) : []
          if (usedIn.length) document.usedIn = usedIn
          documents.push(document)
        }
      }
      return { documents, dryRun: true, revision: null }
    }
    if (input.expect === undefined) throw invalid("A publish needs expect: the draft digests from a dry run that the user confirmed.", "Run it with dryRun first, then send the digests it listed as expect.")
    if (input.collection !== undefined || input.ids !== undefined || input.sourceOnly !== undefined) throw invalid("A publish names its documents in expect. Do not combine it with collection, ids, or sourceOnly.")
    for (const document of input.expect) await access.allow("publish", document.collection, document.id)
    const options: ContentPublishOptions = { expect: input.expect, metadata: metadata(ctx) }
    if (input.ifHead !== undefined) options.ifHead = input.ifHead
    if (input.message !== undefined) options.message = input.message
    const result = await content.publish(options)
    const canRead = (name: string, id: string) => access.can("read-draft", name, id)
    return {
      documents: await Promise.all(result.documents.map(document => readableRename(document, canRead))),
      dryRun: false,
      revision: await redactRenameRevision(result.revision, canRead),
      ...(result.pullRequest ? { pullRequest: result.pullRequest } : {}),
      ...(result.cache ? { cache: result.cache } : {}),
      ...(result.previews ? { previews: result.previews.map(preview => ({ ...preview, expiresAt: preview.expiresAt.toISOString() })) } : {}),
    }
  }),
  section: "content",
  report: (output, input) => {
    if (input.dryRun) return "Listed the changes that a publish would make."
    const { dropped = [], failed = [] } = output.cache ?? {}
    const lines = ["Published the draft documents."]
    if (dropped.length) lines.push(`Dropped ${dropped.length} cache tag${dropped.length === 1 ? "" : "s"}: ${dropped.join(", ")}.`)
    if (failed.length) lines.push(`Could not drop ${failed.length} cache tag${failed.length === 1 ? "" : "s"}: ${failed.join(", ")}.`)
    return lines.join(" ")
  },
})

const schedule = defineContentOperation({
  description: "Publish the listed source-locale drafts at a later time, pinned to the digests of a dry run with sourceOnly. A Schedule Definition that calls content.publishDue() runs it.",
  input: v.strictObject({ at: text, expect: expectations, message: optionalText }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "content.schedule",
  run: async (input, ctx) => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    for (const document of input.expect) await access.allow("publish", document.collection, document.id)
    return await content.schedule({ at: input.at, expect: input.expect, metadata: metadata(ctx), ...(input.message === undefined ? {} : { message: input.message }) })
  }),
  section: "content",
  report: () => "Scheduled the publish of the drafts.",
})

const unschedule = defineContentOperation({
  cli: { positional: ["schedule"] },
  description: "Cancel a pending schedule, or dismiss a failed one.",
  input: v.strictObject({ schedule: text }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "content.unschedule",
  run: async (input, ctx): Promise<ContentDevUnscheduleResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
    const found = (await content.schedules()).find(entry => entry.id === input.schedule)
    if (!found) throw withStatus(new ViteHubError("CONTENT_NOT_FOUND", `No schedule ${JSON.stringify(input.schedule)}. It already ran or was cancelled.`), 404)
    for (const document of found.expect) await access.allow("publish", document.collection, document.id)
    await content.unschedule(input.schedule, { metadata: metadata(ctx) })
    return { schedule: input.schedule }
  }),
  section: "content",
  report: () => "Canceled the schedule.",
})

const schedules = defineContentOperation({
  cli: { command: ["content", "scheduled"], positional: ["collection", "id"] },
  description: "List pending, overdue, and failed schedules, earliest first.",
  input: v.strictObject({ collection: optionalText, id: optionalText, status: v.optional(v.picklist(["pending", "overdue", "failed"] satisfies ContentScheduleStatus[])) }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.schedules",
  run: async (input, ctx): Promise<ContentDevSchedulesResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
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

const tenants = defineOperation({
  description: "List the tenants that have content, and that the caller may read the drafts of. Pass a tenant to the other content operations with their `tenant` input.",
  input: v.strictObject({}),
  kind: "read",
  mcp: { catalog: true },
  name: "content.tenants",
  run: async (_input, ctx): Promise<ContentDevTenantsResult> => attempt(async () => {
    const content = await contentRuntime()
    const listed = await content.tenants.list()
    const readable = await Promise.all(listed.map(async (id) => {
      const runtime = tenantRuntime(content, id)
      const access = guard(runtime, ctx)
      return (await Promise.all(runtime.collections().map(collection => access.can("read-draft", collection.name)))).includes(true)
    }))
    return { tenants: listed.filter((_id, index) => readable[index]) }
  }),
  section: "content",
})

const sitemap = defineContentOperation({
  description: "List the sitemap URLs of published documents of collections, and documents of Sources, with a url.",
  input: v.strictObject({ site: optionalText }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.sitemap",
  run: async (input, ctx): Promise<ContentDevSitemapResult> => attempt(async () => {
    const content = await contentRuntime()
    const access = guard(content, ctx)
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

const head = defineContentOperation({
  cli: { positional: ["source"] },
  description: "Show the commit that each github() Source serves, the rejected commit, the last webhook delivery, and what holds the head back.",
  input: v.strictObject({ source: sourceName }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.head",
  run: async (input): Promise<ContentDevHeadResult> => attempt(async () => {
    const heads = sourceHeads(await contentRuntime())
    const names = input.source === undefined ? headNames(heads) : [input.source]
    return { heads: await Promise.all(names.map(name => heads.head(name))) }
  }),
  section: "content",
})

const advance = defineContentOperation({
  cli: { positional: ["source"] },
  description: "Move the head of a github() Source to the latest commit of its branch when every document parses and `content check` finds no error. A pinned head does not move.",
  input: v.strictObject({ source: sourceName }),
  kind: "write",
  mcp: { catalog: true },
  name: "content.advance",
  run: async (input): Promise<ContentSourceHead> => attempt(async () => {
    const heads = sourceHeads(await contentRuntime())
    return await heads.advance(headSource(heads, input.source))
  }),
  section: "content",
  report: () => "Moved the head of the Source to the latest commit of its branch.",
})

const pin = defineContentOperation({
  cli: { positional: ["sha", "source"] },
  description: "Serve one full commit SHA of a github() Source until unpin, for example to roll back. The commit must parse and pass the check.",
  input: v.strictObject({ sha: text, source: sourceName }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "content.pin",
  run: async (input): Promise<ContentSourceHead> => attempt(async () => {
    const heads = sourceHeads(await contentRuntime())
    return await heads.pin(input.sha, headSource(heads, input.source))
  }),
  section: "content",
  report: () => "Pinned the Source to the commit.",
})

const unpin = defineContentOperation({
  cli: { positional: ["source"] },
  description: "Remove the pin of a github() Source and move its head to the latest valid commit of its branch.",
  input: v.strictObject({ source: sourceName }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "content.unpin",
  run: async (input): Promise<ContentSourceHead> => attempt(async () => {
    const heads = sourceHeads(await contentRuntime())
    return await heads.unpin(headSource(heads, input.source))
  }),
  section: "content",
  report: () => "Removed the pin of the Source.",
})

const previews = defineContentOperation({
  description: "List the /pr/<number>/<path> preview links of the pages that a pull request adds or changes. A private pull request, such as a CMS publish, gets signed links.",
  input: v.strictObject({
    pr: v.pipe(v.number(), v.integer(), v.minValue(1)),
    site: optionalText,
    maxAge: v.optional(v.pipe(v.number(), v.integer(), v.minValue(60), v.maxValue(86_400))),
  }),
  kind: "write",
  mcp: { catalog: true },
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
  report: () => "Made the preview links of the pull request.",
})

function contentChecker(content: ContentOperationsRuntime): (options: { source?: string, sha?: string, ref?: ContentRef }, canRead: ReferenceReadPolicy) => Promise<ContentCheckResult> {
  const method: unknown = Reflect.get(Object(content), "check")
  if (typeof method !== "function") throw invalid("This Content runtime has no check(). Update @vite-hub/content.")
  return (options, canRead) => Reflect.apply(method, content, [options, canRead]) as Promise<ContentCheckResult>
}

const check = defineContentOperation({
  cli: { positional: ["source"] },
  description: "Check the documents of the Sources: frontmatter against the schema, links to missing pages or headings, and title and description rules. A github() Source is checked at sha, or at the latest commit of its branch. Without source, also check each document of each collection on ref (default published) against its fields, and warn about references with no target. With no github() Source, sha names the commit of the collections on the GitHub store.",
  input: v.strictObject({ source: sourceName, sha: v.optional(text), ref: v.optional(ref) }),
  kind: "read",
  mcp: { catalog: true },
  name: "content.check",
  run: async (input, ctx): Promise<ContentCheckResult> => attempt(async () => {
    const content = await contentRuntime()
    const run = contentChecker(content)
    const access = guard(content, ctx)
    return await run(input, (name, id) => access.can("read-draft", name, id))
  }),
  section: "content",
})

/** The Content operations. The Console, `vitehub content`, and agents call them. `content.can()` is the policy. */
export const contentOperations: readonly AnyOperation[] = [collections, schemaOperation, tenants, list, resolveDocument, show, status, diff, share, render, revisions, save, remove, renameOperation, restore, trash, purge, publish, schedule, unschedule, schedules, sitemap, previews, head, advance, pin, unpin, check, snapshot]

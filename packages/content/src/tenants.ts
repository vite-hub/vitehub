/*
 * Tenants of Content: the document operations behind `content.tenant(id)` and `content.base`, and `content.tenants`.
 *
 * A tenant is the Workspace partition of the Content Workspace with the same string, so each tenant has its own files,
 * refs, history, schedules, and Blob objects, and its session rows use the key `<workspace>:<tenant>`. This module
 * parses tenant ids at the boundary, keeps the documents runtimes of the 64 most recently used tenants, and builds the
 * document operations that the base content and each tenant share, with the tenant in every `authorize` context.
 *
 * A tenant runtime registers nothing global: the Workspace validation plugin of the base runtime checks the writes of
 * every partition. So a runtime that leaves the map keeps reading and writing for a caller that still holds it, but its
 * change listeners no longer hear writes made through the runtime that replaced it. `close` runs for a runtime that
 * leaves the map, to dispose what only the map uses, such as its Comark hubs.
 */
import { contentSchedulesRef } from "./defaults.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { contentMissingReferences, contentReferences, contentUsedIn } from "./reference.ts"
import { contentTags } from "./tags.ts"

import type { ContentCollectionsRuntime, ContentPublishOptions, ContentRef, ContentResolveOptions, ContentRevisionsOptions } from "./collections-types.ts"
import type { ContentAction, ContentAuthorize, ContentAuthorizeContext, ContentCanContext, ContentDocumentsRuntime } from "./index.ts"
import type { ContentMissingReferencesOptions, ContentReferencesOptions } from "./reference.ts"
import type { ContentPublishDueOptions, ContentPublishDueResult, ContentScheduleOptions, ContentSchedulesOptions, ContentUnscheduleOptions } from "./schedules.ts"
import type { ContentSessions } from "./sessions.ts"
import type { ContentPurgeTrashOptions } from "./trash.ts"

/** The document operations of the base content or of one tenant. `tenant` is the tenant id, or null for the base content. */
export type ContentDocumentOperations = Pick<ContentDocumentsRuntime, "canRenderDraft" | "checkDocuments" | "collections" | "head" | "onChange" | "collection" | "publish" | "supportsScheduling" | "resolve" | "schedule" | "schedules" | "unschedule" | "publishDue" | "tags" | "trash" | "purgeTrash" | "revisions" | "references" | "usedIn" | "missingReferences" | "sessions" | "can"> & { readonly tenant: string | null }

/** `content.tenants`: the tenants of the Content Workspace. */
export interface ContentTenants {
  /** The tenants that have content, sorted. A tenant that was only read is not listed. */
  list(): Promise<string[]>
  /** Delete the documents, history, and schedules of a tenant. A removed tenant id cannot be used again. */
  remove(id: string): Promise<void>
}

const tenantRuntimesLimit = 64
const tenantIdPattern = /^[a-z0-9](?:[a-z0-9.-]{0,61}[a-z0-9])?$/
const contentActions: ReadonlySet<string> = new Set<ContentAction>(["read", "read-draft", "write", "publish"])

/** A tenant id: 1 to 63 lower-case letters, digits, dots, and dashes, with a letter or digit at each end and no `..`. */
export function parseContentTenantId(id: unknown): string {
  if (String(id) !== id || !tenantIdPattern.test(id) || id.includes("..")) throw contentErrorDiagnostics.CONTENT_TENANT_ID_INVALID({ id })
  return id
}

/** The document operations of one documents runtime, the base content (`tenant: null`) or one tenant. */
export function contentDocumentOperations<TCollection extends string>(documents: () => ContentCollectionsRuntime, tenant: string | null, policy: ContentAuthorize<TCollection> | undefined, authorizeDraftRender: ((caller: Pick<ContentAuthorizeContext, "user" | "actor" | "tenant">) => boolean | Promise<boolean>) | undefined): ContentDocumentOperations {
  const collections = () => [...documents().collections.values()]
  const operations = {
    tenant,
    collections,
    head: (ref: ContentRef) => documents().head(ref),
    checkDocuments: (name: string, revision: string, canRead?: (id: string) => Promise<boolean>) => documents().checkDocuments(name, revision, canRead),
    onChange: (ref: ContentRef, listener: (revision: string) => void) => documents().events.onChange(ref, listener),
    // SAFETY: Each method forwards its arguments unchanged, so the overloads of ContentSessions hold.
    sessions: {
      report: (...args: unknown[]) => Reflect.apply(documents().sessions.report, undefined, args),
      acquire: (...args: unknown[]) => Reflect.apply(documents().sessions.acquire, undefined, args),
      release: (...args: unknown[]) => Reflect.apply(documents().sessions.release, undefined, args),
      list: (collection?: string) => documents().sessions.list(collection),
    } as ContentSessions,
    collection: (name: string): unknown => documents().collection(name),
    references: (collection: string, id: string, options?: ContentReferencesOptions) => contentReferences(collections(), documents().collection(collection), id, options?.ref),
    usedIn: (collection: string, id: string, options?: ContentReferencesOptions) => contentUsedIn(collections(), documents().collection(collection).name, id, options?.ref),
    missingReferences: (options: ContentMissingReferencesOptions = {}) => contentMissingReferences(collections(), options.ref, options.collection === undefined ? undefined : [documents().collection(options.collection)]),
    publish: (options?: ContentPublishOptions) => documents().publish(options),
    resolve: (path: string, options?: ContentResolveOptions) => documents().resolve(path, options),
    supportsScheduling: () => documents().supportsScheduling(),
    schedule: (options: ContentScheduleOptions) => documents().schedule(options),
    schedules: (options?: ContentSchedulesOptions) => documents().schedules(options),
    unschedule: (id: string, options?: ContentUnscheduleOptions) => documents().unschedule(id, options),
    publishDue: (options?: ContentPublishDueOptions) => documents().publishDue(options),
    tags: (collection: string, id?: string) => tenant !== null && documents().overrides(collection) ? [...contentTags(tenant, collection, id), ...contentTags(null, collection, id)] : contentTags(tenant, collection, id),
    trash: () => documents().trash(),
    purgeTrash: (options: ContentPurgeTrashOptions) => documents().purgeTrash(options),
    revisions: (collectionOrOptions?: string | ContentRevisionsOptions, id?: string | ContentRevisionsOptions, options?: ContentRevisionsOptions) => {
      if (typeof collectionOrOptions !== "string") return documents().history(collectionOrOptions)
      return typeof id === "string" ? documents().revisions(collectionOrOptions, id, options) : documents().revisions(collectionOrOptions, undefined, id)
    },
    async canRenderDraft(caller: Pick<ContentAuthorizeContext, "user" | "actor">): Promise<boolean> {
      return await authorizeDraftRender?.({ ...caller, tenant }) === true
    },
    async can(context: ContentCanContext<TCollection>): Promise<boolean> {
      if (context === null || Object(context) !== context || !contentActions.has(context.action)) {
        throw contentErrorDiagnostics.CONTENT_CAN_INPUT_INVALID({ problem: "content.can() requires { user?, actor?, action: 'read' } or { user?, actor?, collection, action: 'read-draft' | 'write' | 'publish', id? }." })
      }
      const { user = null, actor } = context
      if (user !== null && Object(user) !== user) {
        throw contentErrorDiagnostics.CONTENT_CAN_INPUT_INVALID({ problem: "content.can() user must be the Auth user object or null." })
      }
      if (actor !== undefined && (actor === null || Object(actor) !== actor || String(actor.id) !== actor.id)) {
        throw contentErrorDiagnostics.CONTENT_CAN_INPUT_INVALID({ problem: "content.can() actor must be an Agent Actor with an id, or undefined." })
      }
      if (context.action === "read") {
        if (context.collection !== undefined || context.id !== undefined) {
          throw contentErrorDiagnostics.CONTENT_CAN_INPUT_INVALID({ problem: "content.can({ action: 'read' }) takes no collection or id: it asks for the whole /api/content/** route. Use 'read-draft' for one collection." })
        }
        if (!policy) return false
        return await policy({ user, action: "read", ...(actor === undefined ? {} : { actor }), tenant }) === true
      }
      const { collection, action, id } = context
      documents().collection(collection)
      if (!policy) return false
      const decision: ContentAuthorizeContext<TCollection> = { user, collection, action, tenant }
      if (actor !== undefined) decision.actor = actor
      if (id !== undefined) decision.id = id
      return await policy(decision) === true
    },
  }
  // SAFETY: collection() returns the runtime of the definition with that name, whose fields type its documents.
  return operations as ContentDocumentOperations
}

/** `content.tenant(id)` and `content.tenants` over the Content Workspace. `open` builds the runtime of one tenant. */
export function createContentTenants<TRuntime>(partitions: () => ContentCollectionsRuntime["partitions"], open: (tenant: string) => TRuntime, close: (runtime: TRuntime) => Promise<void>): { tenant(id: string): TRuntime, opened(): Iterable<TRuntime>, tenants: ContentTenants } {
  const runtimes = new Map<string, TRuntime>()
  return {
    tenant(id) {
      const tenant = parseContentTenantId(id)
      let runtime = runtimes.get(tenant)
      if (runtime === undefined) runtime = open(tenant)
      runtimes.delete(tenant)
      runtimes.set(tenant, runtime)
      if (runtimes.size > tenantRuntimesLimit) {
        const [oldest, evicted] = runtimes.entries().next().value!
        runtimes.delete(oldest)
        void close(evicted)
      }
      return runtime
    },
    opened: () => runtimes.values(),
    tenants: {
      list: async () => await partitions().list(),
      async remove(id) {
        const tenant = parseContentTenantId(id)
        await partitions().remove(tenant)
        const removed = runtimes.get(tenant)
        runtimes.delete(tenant)
        if (removed !== undefined) await close(removed)
      },
    },
  }
}

/**
 * `content.publishDue()` of an app with `tenants`: it runs the due schedules of the base content and of every tenant that
 * has a `schedules` ref, one after the other, so one Schedule Definition publishes for all sites. A tenant that throws does
 * not stop the others; the errors are thrown together after the sweep.
 */
export function contentPublishDueSweep(base: ContentDocumentOperations, tenant: (id: string) => ContentDocumentOperations, partitions: () => ContentCollectionsRuntime["partitions"]): ContentDocumentOperations["publishDue"] {
  return async (options) => {
    const swept: ContentPublishDueResult = { published: [], failed: [] }
    const errors: unknown[] = []
    for (const id of [null, ...await partitions().list({ ref: contentSchedulesRef })]) {
      try {
        const result = await (id === null ? base : tenant(id)).publishDue(options)
        swept.published.push(...id === null ? result.published : result.published.map(entry => ({ ...entry, tenant: id })))
        swept.failed.push(...id === null ? result.failed : result.failed.map(schedule => ({ ...schedule, tenant: id })))
      }
      catch (error) {
        errors.push(error)
      }
    }
    if (errors.length === 1) throw errors[0]
    if (errors.length) throw new AggregateError(errors, `[vitehub] ${errors.length} Content tenants could not run their schedules. They stay pending for the next run.`)
    return swept
  }
}

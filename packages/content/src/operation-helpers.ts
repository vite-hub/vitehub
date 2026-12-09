import { isObject } from "@vite-hub/internal/object"
import { ViteHubError } from "@vite-hub/runtime"
import * as v from "valibot"

import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { contentInputErrorCodes } from "./input-errors.ts"

import type { OperationActor, OperationContext } from "@vite-hub/internal/operations"
import type { AnyContentCollection, ContentDocumentStatus, ContentWriteOptions } from "./collections-types.ts"
import type { ContentAction, ContentActor, ContentDocumentsRuntime } from "./index.ts"

type CollectionAction = Exclude<ContentAction, "read">

export type ContentOperationsRuntime = Pick<ContentDocumentsRuntime, "can" | "collection" | "collections" | "hasPolicy" | "head" | "publish" | "revisions" | "schedule" | "schedules" | "sitemap" | "unschedule"> & Partial<Pick<ContentDocumentsRuntime, "canRenderDraft" | "preview" | "seo">>

const runtimeMembers = ["can", "collection", "collections", "publish", "revisions", "schedule", "schedules", "sitemap", "unschedule"]

export const contentModuleKey: symbol = Symbol.for("vitehub.content.module")

export type ContentModuleLoader = () => Promise<Record<string, unknown>>

function isRuntime(value: unknown): value is ContentOperationsRuntime {
  return value !== null && Object(value) === value && runtimeMembers.every(member => Reflect.get(Object(value), member) instanceof Function)
}

export function withStatus<TError extends Error>(error: TError, status: number, fix?: string): TError {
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
  ["CONTENT_RENAME_SCHEDULED", 409],
  ["CONTENT_RENAME_TARGET_EXISTS", 409],
  ["WORKSPACE_CONFLICT", 409],
])

export function errorCode(error: unknown): string | undefined {
  const code: unknown = Reflect.get(Object(error), "code")
  return String(code) === code ? code : undefined
}

export async function attempt<T>(work: () => Promise<T>): Promise<T> {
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

export async function contentRuntime(): Promise<ContentOperationsRuntime> {
  // SAFETY: only installContentModule() in operations.ts writes contentModuleKey, and it writes a ContentModuleLoader.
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

export function trusted(context: OperationContext): boolean {
  return context.surface === "cli" && (context.access.mode === "local" || context.access.mode === "open") && context.development === true
}

export interface Guard {
  allow(action: CollectionAction, collection: string, id?: string): Promise<void>
  can(action: CollectionAction, collection: string, id?: string): Promise<boolean>
  readable(collection: string, ids: Iterable<string>): Promise<Set<string>>
}

function isContentActor(actor: OperationActor): actor is ContentActor {
  return actor.meta === undefined || isObject(actor.meta)
}

export function guard(content: ContentOperationsRuntime, context: OperationContext): Guard {
  const can = async (action: CollectionAction, collection: string, id?: string): Promise<boolean> => {
    if (trusted(context)) return true
    const actor = context.actor
    return await content.can({
      action,
      collection,
      user: context.user,
      ...(actor ? { actor: isContentActor(actor) ? actor : { ...actor, meta: undefined } } : {}),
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

export function modelSurface(context: OperationContext): boolean {
  return context.surface === "agent" || context.surface === "mcp"
}

export function leaseOption(lease: "override" | undefined, context: OperationContext): Pick<ContentWriteOptions, "lease"> {
  if (lease === undefined) return {}
  if (modelSurface(context) && !context.overrideLeases) {
    throw withStatus(contentErrorDiagnostics.CONTENT_FORBIDDEN({}), 403, "Tell the person you work for who is editing it, and try again after they finish. A developer allows overrides with operations({ overrideLeases: true }).")
  }
  return { lease }
}

export async function write<T>(context: OperationContext, work: () => Promise<T>): Promise<T> {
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

export function metadata(context: OperationContext): Record<string, unknown> {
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

export async function statusesOf(collection: AnyContentCollection, locale?: string): Promise<ContentDocumentStatus[]> {
  if (collection.kind === "documents") return await collection.status(locale === undefined ? {} : { locale })
  const status = await collection.status()
  return status ? [status] : []
}

export async function readableRename<T extends { collection: string, id: string, renamedFrom?: string, renamedTo?: string }>(document: T, canRead: (collection: string, id: string) => Promise<boolean>): Promise<T> {
  const visible = { ...document }
  if (visible.renamedFrom !== undefined && !await canRead(document.collection, visible.renamedFrom)) delete visible.renamedFrom
  if (visible.renamedTo !== undefined && !await canRead(document.collection, visible.renamedTo)) delete visible.renamedTo
  return visible
}

export function titleOf(collection: AnyContentCollection, data: Record<string, unknown> | undefined, id: string): string {
  if (collection.kind === "singleton") return collection.label
  const title = collection.titleField && data ? data[collection.titleField] : undefined
  return String(title) === title && title.trim() ? title : id
}

export function notFound(collection: string, id: string): Error {
  return withStatus(new ViteHubError("CONTENT_NOT_FOUND", `Content document ${JSON.stringify(`${collection}/${id}`)} exists on neither draft nor published.`), 404)
}

export function invalid(message: string, fix?: string): Error {
  return withStatus(contentErrorDiagnostics.CONTENT_R0014({ message }), 400, fix)
}

export function documentId(collection: AnyContentCollection, id: string | undefined, operation: string): string {
  if (id !== undefined) return id
  if (collection.kind === "singleton") return collection.id
  throw invalid(`The ${operation} operation requires a document id.`, "Pass the document id after the collection.")
}

export async function readableCollections(content: ContentOperationsRuntime, access: Guard): Promise<AnyContentCollection[]> {
  const collections = content.collections()
  const allowed = await Promise.all(collections.map(async (collection) => {
    if (!await access.can("read-draft", collection.name)) return false
    return collection.kind === "singleton" ? await access.can("read-draft", collection.name, collection.id) : true
  }))
  return collections.filter((_collection, index) => allowed[index])
}

export function selected(content: ContentOperationsRuntime, name: string | undefined): AnyContentCollection[] {
  return name === undefined ? content.collections() : [content.collection(name)]
}

export const text: v.SchemaWithPipe<readonly [v.StringSchema<undefined>, v.MinLengthAction<string, 1, undefined>]> = v.pipe(v.string(), v.minLength(1))
export const optionalText: v.OptionalSchema<typeof text, undefined> = v.optional(text)
export const ref: v.PicklistSchema<readonly ["draft", "published"], undefined> = v.picklist(["draft", "published"])
export const digest: v.NullableSchema<typeof text, undefined> = v.nullable(text)
export const expectation: v.ObjectSchema<{ readonly collection: typeof text, readonly digest: typeof digest, readonly id: typeof text, readonly locale: typeof optionalText }, undefined> = v.object({ collection: text, digest, id: text, locale: optionalText })
export const limit: v.SchemaWithPipe<readonly [v.NumberSchema<undefined>, v.IntegerAction<number, undefined>, v.MinValueAction<number, 1, undefined>]> = v.pipe(v.number(), v.integer(), v.minValue(1))

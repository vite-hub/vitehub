import { isPlainRecord } from "@vite-hub/internal/object"
import { ViteHubError } from "@vite-hub/runtime"

import { collectionProbeOf } from "./collection-probe.ts"
import { readUndatedCollectionDocuments } from "./collections-helpers.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { fieldsJsonSchema } from "./fields-schema.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"
import type { AnyContentCollection, ContentDocumentSummary, ContentPage, ContentReadOptions, ContentRef } from "./collections-runtime.ts"
import type { ContentCollectionDefinition } from "./documents.ts"

/** The `x-vitehub-document` JSON Schema keyword. Forms read it to render a document picker. */
export interface ContentReferenceHint {
  collection: string
}

export interface ContentReferenceOptions {
  /** Store a list of document ids instead of one id. */
  many?: boolean
}

/** A `reference()` field: a Standard Schema and Standard JSON Schema for one document id, or a list of them with `many`. */
export type ContentReferenceField<TValue extends string | string[] = string> = StandardSchemaV1<TValue, TValue> & StandardJSONSchemaV1<TValue, TValue>

export interface ContentReferencesOptions {
  /** `published` or `draft`. Defaults to `draft` inside a preview request and `published` otherwise. */
  ref?: ContentRef
}

export interface ContentMissingReferencesOptions<TCollection extends string = string> extends ContentReferencesOptions {
  /** Check the documents of this collection only. Defaults to every collection. */
  collection?: TCollection
}

/** One document that a document names in a `reference()` field. */
export interface ContentReference {
  /** The `reference()` field that names the target. */
  field: string
  /** Collection of the target. */
  collection: string
  /** Id of the target. */
  id: string
  /** True when the target does not exist on the ref that was read. A missing target is a warning, not a field issue. */
  missing: boolean
}

/** One document whose `reference()` field names another document. */
export interface ContentReferrer {
  collection: string
  id: string
  /** The stored version's locale, for collections with locales. */
  locale?: string
  /** The `reference()` field that names the document. */
  field: string
}

/** A `reference()` value whose target does not exist on the ref that was read. */
export interface ContentMissingReference extends ContentReferrer {
  target: { collection: string, id: string }
}

/** A ref head, or one history revision such as a commit SHA on the GitHub store. */
export type ContentReferenceRead = ContentRef | { revision: string }

export interface ReferenceField {
  field: string
  collection: string
}

export type ReferenceReadPolicy = (collection: string, id?: string) => Promise<boolean>

const documentKeyword = "x-vitehub-document"

function isText(value: unknown): value is string {
  return String(value) === value && value.length > 0
}

/**
 * A field that stores the id of a document of another collection, such as `author: reference('authors')`. With
 * `{ many: true }` it stores a list of ids. Reads return the ids; load a target with `collection.get(id)`. A target that
 * does not exist is a warning in `vitehub content status`, not a field issue.
 *
 * @example
 * fields: { author: reference('authors'), related: optional(reference('posts', { many: true })) }
 */
export function reference(collection: string): ContentReferenceField<string>
export function reference(collection: string, options: ContentReferenceOptions & { many: true }): ContentReferenceField<string[]>
export function reference(collection: string, options?: ContentReferenceOptions): ContentReferenceField<string> | ContentReferenceField<string[]>
export function reference(collection: string, options: ContentReferenceOptions = {}): ContentReferenceField<string> | ContentReferenceField<string[]> {
  if (!isText(collection)) throw contentErrorDiagnostics.CONTENT_REFERENCE_FIELD_INVALID({ problem: "reference() needs the name of a collection, such as reference('authors')." })
  if (!isPlainRecord(options) || (options.many !== undefined && options.many !== true && options.many !== false)) {
    throw contentErrorDiagnostics.CONTENT_REFERENCE_FIELD_INVALID({ problem: "reference() options must be an object such as { many: true }." })
  }
  const message = `Reference to ${collection} must be a document id, such as "ada".`
  const item = () => ({ type: "string", minLength: 1, [documentKeyword]: { collection } })
  if (options.many) {
    const schema = () => ({ type: "array", items: item() })
    return {
      "~standard": {
        version: 1,
        vendor: "vitehub",
        validate: (value) => {
          if (!Array.isArray(value)) return { issues: [{ message: `References to ${collection} must be a list of document ids.` }] }
          const issues = value.flatMap((entry, index) => isText(entry) ? [] : [{ message, path: [index] }])
          return issues.length ? { issues } : { value: value.filter(isText) }
        },
        jsonSchema: { input: schema, output: schema },
      },
    }
  }
  return {
    "~standard": {
      version: 1,
      vendor: "vitehub",
      validate: value => isText(value) ? { value } : { issues: [{ message }] },
      jsonSchema: { input: item, output: item },
    },
  }
}

export function contentReferenceFields(schema: Record<string, unknown>): ReferenceField[] {
  const properties = isPlainRecord(schema.properties) ? schema.properties : {}
  return Object.entries(properties).flatMap(([field, property]) => {
    const target = isPlainRecord(property) ? (isPlainRecord(property.items) ? property.items : property) : {}
    const hint = target[documentKeyword]
    return isPlainRecord(hint) && isText(hint.collection) ? [{ field, collection: hint.collection }] : []
  })
}

/** Throws `CONTENT_REFERENCE_COLLECTION_UNKNOWN` when a `reference()` field names a collection that is not defined. */
export function assertContentReferenceTargets(collections: ReadonlyArray<readonly [string, ContentCollectionDefinition]>): void {
  const names = new Set(collections.map(([name]) => name))
  for (const [name, definition] of collections) {
    for (const { field, collection } of contentReferenceFields(fieldsJsonSchema(definition.fields))) {
      if (!names.has(collection)) throw contentErrorDiagnostics.CONTENT_REFERENCE_COLLECTION_UNKNOWN({ name, field, collection, known: [...names].join(", ") })
    }
  }
}

function idsOf(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter(isText)
}

function fieldValue(document: ContentDocumentSummary, field: string): unknown {
  return Object.hasOwn(document.data, field) ? document.data[field] : undefined
}

const directTargetCheckLimit = 20
const missingReferenceTargetCodes = new Set([
  "CONTENT_DOCUMENT_ID_INVALID",
  "CONTENT_DOCUMENT_OUTSIDE_COLLECTION",
  "CONTENT_INVALID",
  "CONTENT_SINGLETON_ID_MISMATCH",
])

function isMissingReferenceTargetError(error: unknown): boolean {
  return error instanceof ViteHubError && missingReferenceTargetCodes.has(error.code)
}

function readOptionsOf(ref: ContentReferenceRead | undefined): ContentReadOptions {
  return typeof ref === "object" ? ref : ref ? { ref } : {}
}

async function documentsOf(collection: AnyContentCollection, ref: ContentReferenceRead | undefined): Promise<ContentDocumentSummary[]> {
  const initialRead = readOptionsOf(ref)
  const undated = await readUndatedCollectionDocuments(collection, initialRead)
  if (undated !== undefined) return undated
  const items: ContentDocumentSummary[] = []
  let revision: string | null = null
  const locales = collection.kind === "documents" ? collection.locales ?? [undefined] : [undefined]
  for (const locale of locales) {
    let cursor: string | null = null
    do {
      const read = revision ? { revision } : initialRead
      const page: ContentPage = await collection.list({ ...read, limit: 1000, ...locale ? { locale } : {}, ...cursor ? { cursor } : {} })
      items.push(...page.items.filter(document => !document.fallback))
      cursor = page.nextCursor
      revision = page.revision
    } while (cursor)
  }
  return items
}

async function targetExists(collection: AnyContentCollection, id: string, ref: ContentReferenceRead | undefined): Promise<boolean> {
  if (collection.kind === "singleton" && id !== collection.id) return false
  const base = readOptionsOf(ref)
  const probe = collectionProbeOf(collection)
  const locales = collection.kind === "documents" ? collection.locales ?? [undefined] : [undefined]
  for (const locale of locales) {
    try {
      const options = locale === undefined ? base : { ...base, locale }
      if (probe) {
        if (await probe.exists(id, options)) return true
        continue
      }
      const document = await collection.get(id, options)
      if (document && !document.fallback) return true
    }
    catch (error) {
      if (isMissingReferenceTargetError(error)) continue
      throw error
    }
  }
  return false
}

async function readableEntries<T>(entries: T[], target: (entry: T) => { collection: string, id: string }, canRead?: ReferenceReadPolicy): Promise<T[]> {
  if (!canRead) return entries
  const collections = new Map<string, Promise<boolean>>()
  const documents = new Map<string, Promise<boolean>>()
  const allowed = await Promise.all(entries.map(async (entry) => {
    const { collection, id } = target(entry)
    const key = JSON.stringify([collection, id])
    if (!collections.has(collection)) collections.set(collection, canRead(collection))
    if (!documents.has(key)) documents.set(key, collections.get(collection)!.then(readable => readable && canRead(collection, id)))
    return documents.get(key)!
  }))
  return entries.filter((_entry, index) => allowed[index])
}

async function documentsForId(collection: AnyContentCollection, id: string, ref: ContentReferenceRead | undefined): Promise<ContentDocumentSummary[]> {
  const read = readOptionsOf(ref)
  const probe = collectionProbeOf(collection)
  if (probe) return await probe.documentsForId(id, read)
  const locales = collection.kind === "documents" ? collection.locales ?? [undefined] : [undefined]
  const items: ContentDocumentSummary[] = []
  for (const locale of locales) {
    try {
      const doc = await collection.get(id, locale === undefined ? read : { ...read, locale })
      if (doc && !doc.fallback) items.push(doc)
    }
    catch (error) {
      if (isMissingReferenceTargetError(error)) continue
      throw error
    }
  }
  return items
}

async function existingIds(collections: readonly AnyContentCollection[], targets: ReadonlyArray<{ collection: string, id: string }>, ref: ContentReferenceRead | undefined, bulk = false): Promise<Map<string, Set<string>>> {
  const idsByCollection = new Map<string, Set<string>>()
  for (const target of targets) {
    let ids = idsByCollection.get(target.collection)
    if (!ids) {
      ids = new Set<string>()
      idsByCollection.set(target.collection, ids)
    }
    ids.add(target.id)
  }
  const found = new Map<string, Set<string>>()
  const lookups: Promise<void>[] = []
  for (const collection of collections) {
    const ids = idsByCollection.get(collection.name)
    if (!ids) continue
    lookups.push((async () => {
      if (!bulk || ids.size <= directTargetCheckLimit) {
        const existing = new Set<string>()
        const targetIds = [...ids]
        for (let start = 0; start < targetIds.length; start += directTargetCheckLimit) {
          await Promise.all(targetIds.slice(start, start + directTargetCheckLimit).map(async (id) => {
            if (await targetExists(collection, id, ref)) existing.add(id)
          }))
        }
        found.set(collection.name, existing)
        return
      }
      found.set(collection.name, new Set((await documentsOf(collection, ref)).map(document => document.id)))
    })())
  }
  await Promise.all(lookups)
  return found
}

/** The targets of the `reference()` fields of one document. Empty when the document does not exist on the ref. */
export async function contentReferences(collections: readonly AnyContentCollection[], collection: AnyContentCollection, id: string, ref?: ContentRef): Promise<ContentReference[]> {
  if (!contentReferenceFields(collection.schema).length) return []
  const document = await collection.get(id, ref ? { ref } : {})
  if (!document) return []
  return await documentReferences(collections, collection, document, ref)
}

export async function documentReferences(collections: readonly AnyContentCollection[], collection: AnyContentCollection, document: ContentDocumentSummary, ref?: ContentRef, canRead?: ReferenceReadPolicy): Promise<ContentReference[]> {
  const named = await readableEntries(contentReferenceFields(collection.schema).flatMap(({ field, collection: target }) =>
    idsOf(fieldValue(document, field)).map(id => ({ field, collection: target, id }))), entry => entry, canRead)
  if (!named.length) return []
  const existing = await existingIds(collections, named, ref)
  return named.map(entry => ({ ...entry, missing: !existing.get(entry.collection)?.has(entry.id) }))
}

/** Every `reference()` value whose target does not exist, for one document across its stored locales. */
export async function documentMissingReferences(collections: readonly AnyContentCollection[], collection: AnyContentCollection, id: string, ref?: ContentReferenceRead, canRead?: ReferenceReadPolicy): Promise<ContentMissingReference[]> {
  const fields = contentReferenceFields(collection.schema)
  if (!fields.length || (canRead && (!await canRead(collection.name) || !await canRead(collection.name, id)))) return []
  const docs = await documentsForId(collection, id, ref)
  const named = docs.flatMap(document => fields.flatMap(({ field, collection: target }) =>
    idsOf(fieldValue(document, field)).map(targetId => ({ ...referrer(collection.name, document, field), target: { collection: target, id: targetId } }))))
  if (!named.length) return []
  const visible = await readableEntries(named, entry => entry.target, canRead)
  if (!visible.length) return []
  const existing = await existingIds(collections, visible.map(entry => entry.target), ref)
  return visible.filter(entry => !existing.get(entry.target.collection)?.has(entry.target.id))
}

function referrer(collection: string, document: ContentDocumentSummary, field: string): ContentReferrer {
  return { collection, id: document.id, field, ...(document.locale === undefined ? {} : { locale: document.locale }) }
}

const reverseReferences = new WeakMap<ContentDocumentSummary[], Map<string, Map<string, ContentDocumentSummary[]>>>()

function referringDocuments(documents: ContentDocumentSummary[], field: string, id: string): ContentDocumentSummary[] {
  let fields = reverseReferences.get(documents)
  if (!fields) {
    fields = new Map()
    reverseReferences.set(documents, fields)
  }
  let targets = fields.get(field)
  if (!targets) {
    targets = new Map()
    fields.set(field, targets)
    for (const document of documents) {
      for (const target of new Set(idsOf(fieldValue(document, field)))) {
        const matches = targets.get(target)
        if (matches) matches.push(document)
        else targets.set(target, [document])
      }
    }
  }
  return targets.get(id) ?? []
}

/** The documents whose reference fields name one document, indexed by revision and locale. */
export async function contentUsedIn(collections: readonly AnyContentCollection[], collection: string, id: string, ref?: ContentRef, canRead?: ReferenceReadPolicy): Promise<ContentReferrer[]> {
  return await mapContentReferrers(collections, collection, id, ref, canRead, entry => entry)
}

export async function mapContentReferrers<T>(collections: readonly AnyContentCollection[], collection: string, id: string, ref: ContentRef | undefined, canRead: ReferenceReadPolicy | undefined, map: (entry: ContentReferrer, source: AnyContentCollection, document: ContentDocumentSummary) => T): Promise<T[]> {
  const found = await Promise.all(collections.map(async (source) => {
    const fields = contentReferenceFields(source.schema).filter(field => field.collection === collection)
    if (!fields.length || (canRead && !await canRead(source.name))) return []
    const indexes = await collectionProbeOf(source)?.referenceIndexes(readOptionsOf(ref)) ?? [await documentsOf(source, ref)]
    return fields.flatMap(({ field }) => indexes.flatMap(documents => referringDocuments(documents, field, id)).map(document => ({ entry: referrer(source.name, document, field), source, document })))
  }))
  const readable = await readableEntries(found.flat(), match => match.entry, canRead)
  return readable.map(({ entry, source, document }) => map(entry, source, document))
}

/** Every `reference()` value whose target does not exist, in the documents of `only` or of every collection. */
export async function contentMissingReferences(collections: readonly AnyContentCollection[], ref?: ContentReferenceRead, only: readonly AnyContentCollection[] | undefined = collections, canRead?: ReferenceReadPolicy): Promise<ContentMissingReference[]> {
  const named = (await Promise.all((only ?? collections).map(async (collection) => {
    const fields = contentReferenceFields(collection.schema)
    if (!fields.length || (canRead && !await canRead(collection.name))) return []
    return (await documentsOf(collection, ref)).flatMap(document => fields.flatMap(({ field, collection: target }) =>
      idsOf(fieldValue(document, field)).map(targetId => ({ ...referrer(collection.name, document, field), target: { collection: target, id: targetId } }))))
  }))).flat()
  const sources = await readableEntries(named, entry => entry, canRead)
  const visible = await readableEntries(sources, entry => entry.target, canRead)
  const existing = await existingIds(collections, visible.map(entry => entry.target), ref, true)
  return visible.filter(entry => !existing.get(entry.target.collection)?.has(entry.target.id))
}

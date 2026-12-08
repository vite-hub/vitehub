import { isPlainRecord } from "@vite-hub/internal/object"

import { fieldsJsonSchema } from "./documents.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec"
import type { AnyContentCollection, ContentDocumentSummary, ContentRef } from "./collections-runtime.ts"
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
  return new Map(Object.entries(document.data)).get(field)
}

async function documentsOf(collection: AnyContentCollection, read: ContentReferenceRead | undefined, filter?: Record<string, string>): Promise<ContentDocumentSummary[]> {
  const items: ContentDocumentSummary[] = []
  let cursor: string | undefined
  do {
    const page = await collection.list({ limit: 1000, ...typeof read === "object" ? read : read ? { ref: read } : {}, ...filter ? { filter } : {}, ...cursor ? { cursor } : {} })
    items.push(...page.items)
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return items
}

async function existingIds(collections: readonly AnyContentCollection[], targets: ReadonlyArray<{ collection: string }>, ref: ContentReferenceRead | undefined): Promise<Map<string, Set<string>>> {
  const names = new Set(targets.map(target => target.collection))
  const found = new Map<string, Set<string>>()
  await Promise.all(collections.filter(collection => names.has(collection.name)).map(async (collection) => {
    found.set(collection.name, new Set((await documentsOf(collection, ref)).map(document => document.id)))
  }))
  return found
}

/** The targets of the `reference()` fields of one document. Empty when the document does not exist on the ref. */
export async function contentReferences(collections: readonly AnyContentCollection[], collection: AnyContentCollection, id: string, ref?: ContentRef): Promise<ContentReference[]> {
  const fields = contentReferenceFields(collection.schema)
  if (!fields.length) return []
  const document = await collection.get(id, ref ? { ref } : {})
  if (!document) return []
  const named = fields.flatMap(({ field, collection: target }) => idsOf(fieldValue(document, field)).map(targetId => ({ field, collection: target, id: targetId })))
  const existing = await existingIds(collections, named, ref)
  return named.map(entry => ({ ...entry, missing: !existing.get(entry.collection)?.has(entry.id) }))
}

/**
 * The documents whose `reference()` fields name one document. It lists every document of each collection with a
 * `reference()` field to the collection of the document, so its cost grows with those collections.
 */
export async function contentUsedIn(collections: readonly AnyContentCollection[], collection: string, id: string, ref?: ContentRef): Promise<ContentReferrer[]> {
  const found = await Promise.all(collections.flatMap(source => contentReferenceFields(source.schema).filter(field => field.collection === collection).map(async ({ field }) => {
    const documents = await documentsOf(source, ref, { [field]: id })
    return documents.filter(document => idsOf(fieldValue(document, field)).includes(id)).map(document => ({ collection: source.name, id: document.id, field }))
  })))
  return found.flat()
}

/** Every `reference()` value whose target does not exist, in the documents of `only` or of every collection. */
export async function contentMissingReferences(collections: readonly AnyContentCollection[], ref?: ContentReferenceRead, only: readonly AnyContentCollection[] | undefined = collections): Promise<ContentMissingReference[]> {
  const named = (await Promise.all((only ?? collections).map(async (collection) => {
    const fields = contentReferenceFields(collection.schema)
    if (!fields.length) return []
    return (await documentsOf(collection, ref)).flatMap(document => fields.flatMap(({ field, collection: target }) =>
      idsOf(fieldValue(document, field)).map(targetId => ({ collection: collection.name, id: document.id, field, target: { collection: target, id: targetId } }))))
  }))).flat()
  const existing = await existingIds(collections, named.map(entry => entry.target), ref)
  return named.filter(entry => !existing.get(entry.target.collection)?.has(entry.target.id))
}

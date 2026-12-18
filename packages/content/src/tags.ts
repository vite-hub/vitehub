/**
 * Cache tags of Content: `content:<collection>[:<id>]`, each part percent-encoded, so any id is a valid tag and no two
 * ids make the same tag. Every tag is built here, so a later scope (a tenant) changes the prefix in one place.
 */
import type { ContentInvalidate, ContentPublishCache } from "./collections-runtime.ts"
import { warnDiagnostic } from "./diagnostic-log.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

const prefix = "content"

function collectionTag(collection: string): string {
  return `${prefix}:${encodeURIComponent(collection)}`
}

function documentTag(collection: string, id: string): string {
  return `${collectionTag(collection)}:${encodeURIComponent(id)}`
}

/** The collection tag, and the document tag when `id` is given. */
export function contentTags(collection: string, id?: string): string[] {
  return id === undefined ? [collectionTag(collection)] : [collectionTag(collection), documentTag(collection, id)]
}

/** The tags to drop for published documents: each collection once, then each document, in the order of `documents`. */
export function publishedTags(documents: ReadonlyArray<{ collection: string, id: string }>): string[] {
  const tags = new Set<string>()
  for (const { collection } of documents) tags.add(collectionTag(collection))
  for (const { collection, id } of documents) tags.add(documentTag(collection, id))
  return [...tags]
}

/**
 * Calls `invalidate` once with all the tags, and once more if it throws. The publish is already committed, so a second
 * failure logs a warning and reports the tags, and never throws. Undefined when there is nothing to drop.
 */
export async function dropTags(invalidate: ContentInvalidate | undefined, tags: string[]): Promise<ContentPublishCache | undefined> {
  if (!invalidate || !tags.length) return undefined
  let failure: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await invalidate(tags)
      return { dropped: tags, failed: [] }
    }
    catch (error) { failure = error }
  }
  const diagnostic = contentErrorDiagnostics.CONTENT_INVALIDATE_FAILED({ tags, cause: failure })
  warnDiagnostic(diagnostic)
  return { dropped: [], failed: tags, warning: { code: "CONTENT_INVALIDATE_FAILED", message: diagnostic.message } }
}

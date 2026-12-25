/**
 * Cache tags of Content: `content:<collection>[:<id>]`, each part percent-encoded, so any id is a valid tag and no two
 * ids make the same tag. A tenant adds its id to the prefix, `content@<tenant>:<collection>[:<id>]`. A tenant id has
 * only lower-case letters, digits, dots, and dashes, so it needs no encoding, and it cannot make a base tag.
 */
import type { ContentInvalidate, ContentPublishCache } from "./collections-runtime.ts"
import { warnDiagnostic } from "./diagnostic-log.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

function collectionTag(tenant: string | null, collection: string): string {
  return `content${tenant === null ? "" : `@${tenant}`}:${encodeURIComponent(collection)}`
}

function documentTag(tenant: string | null, collection: string, id: string): string {
  return `${collectionTag(tenant, collection)}:${encodeURIComponent(id)}`
}

/** The collection tag, and the document tag when `id` is given, of a tenant or of the base content (`null`). */
export function contentTags(tenant: string | null, collection: string, id?: string): string[] {
  return id === undefined ? [collectionTag(tenant, collection)] : [collectionTag(tenant, collection), documentTag(tenant, collection, id)]
}

/** The tags to drop for published documents: each collection once, then each document, in the order of `documents`. */
export function publishedTags(tenant: string | null, documents: ReadonlyArray<{ collection: string, id: string }>): string[] {
  const tags = new Set<string>()
  for (const { collection } of documents) tags.add(collectionTag(tenant, collection))
  for (const { collection, id } of documents) tags.add(documentTag(tenant, collection, id))
  return [...tags]
}

const chunkSize = 100

/**
 * Calls `invalidate` with the tags, 100 at a time so a large publish does not write them all at once, and once more
 * for a batch that throws. The publish is already committed, so a batch that fails twice logs a warning and reports its
 * tags, and never throws. Undefined when there is nothing to drop.
 */
export async function dropTags(invalidate: ContentInvalidate | undefined, tags: string[]): Promise<ContentPublishCache | undefined> {
  if (!invalidate || !tags.length) return undefined
  const dropped: string[] = []
  const failed: string[] = []
  let failure: unknown
  for (let start = 0; start < tags.length; start += chunkSize) {
    const batch = tags.slice(start, start + chunkSize)
    let done = false
    for (let attempt = 0; attempt < 2 && !done; attempt++) {
      try {
        await invalidate(batch)
        done = true
      }
      catch (error) { failure = error }
    }
    if (done) dropped.push(...batch)
    else failed.push(...batch)
  }
  if (!failed.length) return { dropped, failed }
  const diagnostic = contentErrorDiagnostics.CONTENT_INVALIDATE_FAILED({ tags: failed, cause: failure })
  warnDiagnostic(diagnostic)
  return { dropped, failed, warning: { code: "CONTENT_INVALIDATE_FAILED", message: diagnostic.message } }
}

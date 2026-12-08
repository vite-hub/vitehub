/*
 * Reads the renames that Content records in revision metadata. A rename revision lists the new id with `renamedFrom`
 * and the old id without it, so history and status can join the two ids. This module only reads metadata; it does not
 * write revisions or open files.
 */
import { isPlainRecord } from "@vite-hub/internal/object"

interface RevisionWithMetadata {
  metadata?: Record<string, unknown> | undefined
}

interface RevisionPage<TRevision extends RevisionWithMetadata> {
  revisions: TRevision[]
  cursor?: string | undefined
}

const followPrefix = "renamed:"

export function revisionDocuments(revision: RevisionWithMetadata): Array<Record<string, unknown>> {
  const content = revision.metadata?.content
  const documents = isPlainRecord(content) ? content.documents : undefined
  return Array.isArray(documents) ? documents.filter(isPlainRecord) : []
}

/** The entry of one document in the `content` metadata of a revision, or undefined when the revision does not touch it. */
export function revisionEntry(revision: RevisionWithMetadata, collection: string, id: string, locale?: string, sourceLocale?: string): Record<string, unknown> | undefined {
  return revisionDocuments(revision).find(document => document.collection === collection && document.id === id && (document.locale ?? sourceLocale) === locale)
}

/** The `[to, from]` ids of each rename that a revision records in one collection. */
export function revisionRenames(revision: RevisionWithMetadata, collection: string): Map<string, string> {
  const renames = new Map<string, string>()
  for (const document of revisionDocuments(revision)) {
    if (document.collection === collection && typeof document.id === "string" && typeof document.renamedFrom === "string") renames.set(document.id, document.renamedFrom)
  }
  return renames
}

/**
 * The added ids that a rename moved from a deleted id, as new id to old id. Walks the draft newest first and follows a
 * chain of renames, until every added id is traced or `scanLimit` revisions are read.
 */
export async function pendingRenames<TRevision extends RevisionWithMetadata>(
  list: (cursor: string | undefined) => Promise<RevisionPage<TRevision>>,
  collection: string,
  added: Iterable<string>,
  deleted: ReadonlySet<string>,
  scanLimit: number,
): Promise<Map<string, string>> {
  const origins = new Map([...added].map(id => [id, id]))
  const found = new Map<string, string>()
  let cursor: string | undefined
  let scanned = 0
  do {
    const page = await list(cursor)
    for (const revision of page.revisions) {
      scanned++
      for (const [to, from] of revisionRenames(revision, collection)) {
        for (const [id, origin] of origins) {
          if (origin !== to) continue
          if (deleted.has(from)) {
            found.set(id, from)
            origins.delete(id)
          }
          else origins.set(id, from)
        }
      }
      if (!origins.size) return found
    }
    cursor = page.cursor
  } while (cursor && scanned < scanLimit)
  return found
}

/** A revisions cursor that also names the id that the history follows after a rename. */
export function followCursor(cursor: string, id: string): string {
  return `${followPrefix}${encodeURIComponent(id)}:${cursor}`
}

export function readFollowCursor(cursor: string | undefined): { cursor: string, id: string } | undefined {
  if (!cursor?.startsWith(followPrefix)) return
  const separator = cursor.indexOf(":", followPrefix.length)
  return { cursor: cursor.slice(separator + 1), id: decodeURIComponent(cursor.slice(followPrefix.length, separator)) }
}

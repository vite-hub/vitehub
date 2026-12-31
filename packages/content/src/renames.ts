/*
 * Reads the renames that Content records in revision metadata. A rename revision lists the new id with `renamedFrom`
 * and the old id without it, so history and status can join the two ids. Publish uses these pairs to label additions
 * and check for incomplete renames before committing. This module does not write revisions or open files.
 */
import { isPlainRecord } from "@vite-hub/internal/object"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { WorkspaceRevision } from "@vite-hub/workspace/internal/files"
import type { ContentPublishedDocument } from "./collections-runtime.ts"

interface RevisionWithMetadata {
  metadata?: Record<string, unknown> | undefined
}

interface RevisionPage<TRevision extends RevisionWithMetadata> {
  revisions: TRevision[]
  cursor?: string | undefined
}

type CanReadDocument = (collection: string, id: string) => boolean | Promise<boolean>

export async function markPublishedRenames(
  documents: ContentPublishedDocument[],
  find: (collection: string, locale: string | undefined, added: Set<string>, deleted: Set<string>) => Promise<Map<string, string>>,
): Promise<void> {
  for (const collection of new Set(documents.map(document => document.collection))) {
    const group = documents.filter(document => document.collection === collection)
    for (const locale of new Set(group.map(document => document.locale))) {
      const localized = group.filter(document => document.locale === locale)
      const ids = (change: ContentPublishedDocument["change"]) => new Set(localized.filter(document => document.change === change).map(document => document.id))
      const added = ids("add")
      const deleted = ids("delete")
      if (!added.size && !deleted.size) continue
      const renames = await find(collection, locale, added, deleted)
      for (const [to, from] of renames) {
        if (added.has(to) !== deleted.has(from)) throw contentErrorDiagnostics.CONTENT_RENAME_PUBLISH_PAIR_REQUIRED()
      }
      for (const document of localized) {
        const from = document.change === "add" ? renames.get(document.id) : undefined
        if (from !== undefined) document.renamedFrom = from
      }
    }
  }
}

export function revisionDocuments(revision: RevisionWithMetadata): Array<Record<string, unknown>> {
  const content = revision.metadata?.content
  const documents = isPlainRecord(content) ? content.documents : undefined
  return Array.isArray(documents) ? documents.filter(isPlainRecord) : []
}

/** The entry of one document in the `content` metadata of a revision, or undefined when the revision does not touch it. */
export function revisionEntry(revision: RevisionWithMetadata, collection: string, id: string, locale?: string, sourceLocale?: string): Record<string, unknown> | undefined {
  return revisionDocuments(revision).find(document => document.collection === collection && document.id === id && (document.locale ?? sourceLocale) === locale)
}

function revisionAction(revision: RevisionWithMetadata): unknown {
  const content = revision.metadata?.content
  return isPlainRecord(content) ? content.action : undefined
}

/** A rename revision can mention both ends in its message and metadata. */
export async function canReadRenameRevision(revision: RevisionWithMetadata, canRead?: CanReadDocument): Promise<boolean> {
  if (!canRead) return true
  const documents = revisionDocuments(revision)
  if (!documents.some(document => typeof document.renamedFrom === "string")) return true
  for (const { collection, id, renamedFrom } of documents) {
    if (typeof collection !== "string" || typeof id !== "string" || !await canRead(collection, id)) return false
    if (typeof renamedFrom === "string" && !await canRead(collection, renamedFrom)) return false
  }
  return true
}

export async function redactRenameRevision<T extends RevisionWithMetadata & { message?: string }>(revision: T | null, canRead: CanReadDocument): Promise<T | null> {
  if (!revision || await canReadRenameRevision(revision, canRead)) return revision
  const visible = { ...revision }
  delete visible.message
  delete visible.metadata
  return visible
}

export async function predecessor(collection: string, id: string, entry: Record<string, unknown> | undefined, canRead?: CanReadDocument): Promise<string | undefined> {
  const from = entry?.renamedFrom
  if (typeof from !== "string") return id
  return !canRead || await canRead(collection, from) ? from : undefined
}

/** Resolve lineage on the server instead of trusting an id supplied in a cursor. */
export async function lineageAt(
  list: (cursor: string | undefined) => Promise<RevisionPage<WorkspaceRevision>>,
  collection: string,
  id: string,
  locale: string | undefined,
  sourceLocale: string | undefined,
  at: string,
  after: boolean,
  canRead?: CanReadDocument,
): Promise<{ id: string | undefined } | undefined> {
  let cursor: string | undefined
  let tracked: string | undefined = id
  do {
    const page = await list(cursor)
    for (const revision of page.revisions) {
      if (revision.id === at && !after) return { id: tracked }
      if (tracked !== undefined) {
        const entry = revisionEntry(revision, collection, tracked, locale, sourceLocale)
        if (typeof entry?.renamedFrom === "string") tracked = await predecessor(collection, tracked, entry, canRead)
      }
      if (revision.id === at) return { id: tracked }
    }
    cursor = page.cursor
  } while (cursor)
}

/**
 * The added ids that a rename moved from a deleted id, as new id to old id. Walks the draft newest first and follows a
 * chain of renames, until every added id is traced or `scanLimit` revisions are read.
 */
export async function pendingRenames<TRevision extends RevisionWithMetadata>(
  list: (cursor: string | undefined) => Promise<RevisionPage<TRevision>>,
  collection: string,
  locale: string | undefined,
  sourceLocale: string | undefined,
  added: Iterable<string>,
  deleted: ReadonlySet<string>,
  scanLimit: number,
): Promise<Map<string, string>> {
  const byOrigin = new Map<string, string[]>()
  for (const id of added) {
    if (!byOrigin.has(id)) byOrigin.set(id, [id])
  }
  const found = new Map<string, string>()
  if (!byOrigin.size || !deleted.size) return found
  let cursor: string | undefined
  let scanned = 0
  do {
    const page = await list(cursor)
    for (const revision of page.revisions) {
      scanned++
      const content = revision.metadata?.content
      const documents = isPlainRecord(content) ? content.documents : undefined
      if (!Array.isArray(documents) || !documents.length) continue
      let seen: Set<string> | undefined
      let transitions: Array<{ origin: string, ids: string[], from: string | undefined }> | undefined
      let isRemove: boolean | undefined
      for (const document of documents) {
        if (!isPlainRecord(document)) continue
        if (document.collection !== collection || (document.locale ?? sourceLocale) !== locale) continue
        const origin = document.id
        if (typeof origin !== "string") continue
        const ids = byOrigin.get(origin)
        if (!ids || seen?.has(origin)) continue
        ;(seen ??= new Set()).add(origin)
        const from = document.renamedFrom
        if (typeof from === "string") {
          ;(transitions ??= []).push({ origin, ids, from })
        }
        else if (document.removed === true || (isRemove ??= revisionAction(revision) === "remove")) {
          ;(transitions ??= []).push({ origin, ids, from: undefined })
        }
      }
      if (transitions) {
        for (const { origin } of transitions) byOrigin.delete(origin)
        for (const { ids, from } of transitions) {
          if (from === undefined) continue
          if (deleted.has(from)) {
            for (const id of ids) found.set(id, from)
          }
          else {
            const target = byOrigin.get(from)
            if (target) target.push(...ids)
            else byOrigin.set(from, [...ids])
          }
        }
        if (!byOrigin.size) return found
      }
    }
    cursor = page.cursor
  } while (cursor && scanned < scanLimit)
  return found
}

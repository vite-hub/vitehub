/*
 * The revisions of Content documents on the `draft` and `published` refs: the revisions of one document across its
 * renames, the Content revisions of a ref, the pending renames of the draft, and the id that a document had on an older
 * revision. Each walk reads at most 1,000 revisions per call.
 */
import { assertRef } from "./collections-errors.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"
import { canReadRenameRevision, lineageAt, pendingRenames, predecessor, revisionDocuments, revisionEntry } from "./renames.ts"

import type { WorkspaceRetainedHistory, WorkspaceRevision } from "@vite-hub/workspace/internal/files"
import type { ContentRevisionsOptions, ContentRevisionsResult } from "./collections-runtime.ts"

const maxRevisionScan = 1_000

interface RevisionsCollection {
  name: string
  single?: { id: string } | undefined
  locales?: readonly string[] | undefined
  localeOf(locale: unknown): string | undefined
  pathFor(id: unknown, locale?: unknown): string
}

export function createCollectionRevisions(history: () => Promise<WorkspaceRetainedHistory>, requireCollection: (name: unknown) => RevisionsCollection, isCollection: (name: string) => boolean) {
  /** Walks one ref newest first and keeps the revisions that `matches` accepts, scanning at most 1,000 per call. */
  async function scanRevisions(revisionOptions: ContentRevisionsOptions, matches: (revision: WorkspaceRevision) => boolean | Promise<boolean>): Promise<ContentRevisionsResult> {
    const ref = assertRef(revisionOptions.ref, "draft")
    const limit = revisionOptions.limit ?? 20
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw contentErrorDiagnostics.CONTENT_REVISIONS_LIMIT_INVALID({ option: "limit" })
    }
    const scanLimit = revisionOptions.scanLimit ?? maxRevisionScan
    if (!Number.isSafeInteger(scanLimit) || scanLimit < 1 || scanLimit > maxRevisionScan) {
      throw contentErrorDiagnostics.CONTENT_REVISIONS_LIMIT_INVALID({ option: "scanLimit" })
    }
    const retained = await history()
    const found: WorkspaceRevision[] = []
    let cursor = revisionOptions.cursor
    let scanned = 0
    do {
      const page = await retained.list({ ref, limit: Math.min(100, scanLimit - scanned), cursor })
      for (const revision of page.revisions) {
        scanned++
        if (!await matches(revision)) continue
        found.push(revision)
        if (found.length === limit) return { revisions: found, cursor: revision.id, scanned }
      }
      cursor = page.cursor
    } while (cursor && scanned < scanLimit)
    return cursor ? { revisions: found, cursor, scanned } : { revisions: found, scanned }
  }

  async function historicalId(opened: { revision: WorkspaceRevision }, collection: string, id: string, locale: string | undefined, sourceLocale: string | undefined, canRead?: ContentRevisionsOptions["canReadDocument"]): Promise<string | undefined> {
    if (canRead && !await canRead(collection, id)) return undefined
    const { ref, id: revision } = opened.revision
    if (ref !== "draft" && ref !== "published") return id
    const retained = await history()
    const lineage = await lineageAt(cursor => retained.list({ ref, limit: 100, cursor }), collection, id, locale, sourceLocale, revision, false, canRead)
    return lineage ? lineage.id : id
  }

  async function documentRevisions(collection: string, documentId: string | undefined, revisionOptions: ContentRevisionsOptions = {}): Promise<ContentRevisionsResult> {
    const runtime = requireCollection(collection)
    const id = documentId ?? runtime.single?.id
    const locale = runtime.localeOf(revisionOptions.locale)
    runtime.pathFor(id, locale)
    // SAFETY: runtime.pathFor() throws unless id is a nonempty string.
    const touched = id as string
    const retained = await history()
    const ref = assertRef(revisionOptions.ref, "draft")
    const canRead = revisionOptions.canReadDocument
    if (canRead && !await canRead(runtime.name, touched)) return { revisions: [], scanned: 0 }
    if (ref === "published" && await retained.forksFrom?.("draft") !== undefined) {
      const limit = revisionOptions.limit ?? 20
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
        throw contentErrorDiagnostics.CONTENT_REVISIONS_LIMIT_INVALID({ option: "limit" })
      }
      const page = await retained.list({ ref: "published", path: runtime.pathFor(touched, locale), limit, cursor: revisionOptions.cursor })
      const visible = await Promise.all(page.revisions.map(revision => canReadRenameRevision(revision, canRead)))
      return { revisions: page.revisions.filter((_revision, index) => visible[index]), ...(page.cursor ? { cursor: page.cursor } : {}), scanned: page.revisions.length }
    }
    const sourceLocale = runtime.locales?.[0]
    let tracked = revisionOptions.cursor === undefined
      ? touched
      : (await lineageAt(cursor => retained.list({ ref, limit: 100, cursor }), runtime.name, touched, locale, sourceLocale, revisionOptions.cursor, true, canRead))?.id
    if (tracked === undefined) return { revisions: [], scanned: 0 }
    return await scanRevisions(revisionOptions, async (revision) => {
      if (tracked === undefined) return false
      const entry = revisionEntry(revision, runtime.name, tracked, locale, runtime.locales?.[0])
      if (!entry) return false
      tracked = await predecessor(runtime.name, tracked, entry, canRead)
      return tracked !== undefined && await canReadRenameRevision(revision, canRead)
    })
  }

  /** Pending renames of one collection: each added draft id that a rename moved from an id the draft deleted, to that old id. */
  async function draftRenames(collection: string, locale: string | undefined, added: readonly string[], deleted: ReadonlySet<string>): Promise<Map<string, string>> {
    if (!added.length || !deleted.size) return new Map()
    const retained = await history()
    return await pendingRenames(cursor => retained.list({ ref: "draft", limit: 100, cursor }), collection, locale, requireCollection(collection).locales?.[0], added, deleted, maxRevisionScan)
  }

  /** Revisions that Content wrote for documents of a defined collection, such as saves and publishes. */
  async function contentHistory(revisionOptions: ContentRevisionsOptions = {}): Promise<ContentRevisionsResult> {
    return await scanRevisions(revisionOptions, async revision => revisionDocuments(revision).some(document => isCollection(String(Reflect.get(Object(document), "collection")))) && await canReadRenameRevision(revision, revisionOptions.canReadDocument))
  }

  return { historicalId, documentRevisions, draftRenames, contentHistory }
}

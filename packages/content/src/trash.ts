/**
 * The trash: one JSON file per removed document on the `trash` ref of the Content Workspace. `remove()` writes the
 * record before its draft commit, and a record counts only while the draft head lacks its path, so a delete that
 * failed never lists a live document. Every write is a compare-and-swap on the ref head, like the `schedules` ref.
 * Records hold no text: a restore reads the recorded draft revision.
 */
import { jsonRecord } from "@vite-hub/internal/valibot"
import { parseDuration } from "@vite-hub/runtime"
import { isWorkspaceConflict } from "@vite-hub/workspace/internal/files"
import * as v from "valibot"

import { contentTrashRef } from "./defaults.ts"
import { contentErrorDiagnostics } from "./error-diagnostics.ts"

import type { Duration } from "@vite-hub/runtime"

type WorkspaceRetainedHistory = import("@vite-hub/workspace/internal/files").WorkspaceRetainedHistory
type WorkspaceRevision = import("@vite-hub/workspace/internal/files").WorkspaceRevision

const maxCommitAttempts = 8

/** One removed document, from `trash()`. */
export interface ContentTrashEntry {
  collection: string
  id: string
  /** The locale of the removed file, in a collection with `locales`. */
  locale?: string
  /** The Workspace path of the removed file. */
  path: string
  /** The last draft revision that held the document. `restore(id)` restores it. */
  revision: string
  /** When `remove()` ran, as an ISO timestamp. */
  removedAt: string
  /** Whether the `published` ref had the document when it was removed. */
  published: boolean
  /** The revision metadata of the `remove()`, such as the author. */
  metadata?: Record<string, unknown>
}

export interface ContentPurgeTrashOptions {
  /** Drop the records of documents removed longer ago than this, such as `"30d"`. */
  olderThan: Duration
  /** Throw to stop the purge before it commits. Runs again if the trash changes. */
  authorize?: (collection: string, id: string) => Promise<void>
}

const entrySchema = v.pipe(v.string(), v.parseJson(), v.object({
  collection: v.string(),
  id: v.string(),
  locale: v.optional(v.string()),
  path: v.string(),
  revision: v.string(),
  removedAt: v.pipe(v.string(), v.isoTimestamp()),
  published: v.boolean(),
  metadata: v.optional(jsonRecord(v.unknown())),
}))

/** The collections runtime parts that the trash uses. */
export interface ContentTrashHost {
  workspace: string
  /** False on the GitHub store, which keeps no ref of its own for the trash. */
  supported(): Promise<boolean>
  history(): Promise<WorkspaceRetainedHistory>
  /** Files of a revision with their digests, and a reader. */
  open(revision: WorkspaceRevision): Promise<{ files: ReadonlyMap<string, string>, read(path: string): Promise<string> }>
  /** The files on the draft head. */
  draftFiles(): Promise<ReadonlyMap<string, unknown>>
}

export interface ContentTrashRuntime {
  record(entry: ContentTrashEntry): Promise<void>
  /** Records whose document is not on the draft, sorted by path. */
  list(collection?: string): Promise<ContentTrashEntry[]>
  /** The listed record of one document file, or `CONTENT_NOT_IN_TRASH`. */
  entry(collection: string, id: string, locale: string | undefined): Promise<ContentTrashEntry>
  /** Delete these records, unless a newer removal of the same path replaced them. */
  forget(entries: readonly ContentTrashEntry[]): Promise<void>
  /** Delete the record of one file, when the store keeps a trash. */
  forgetPath(path: string): Promise<void>
  /** Drop the records of a document in every locale, or throw `CONTENT_NOT_IN_TRASH`. */
  purge(collection: string, id: string): Promise<void>
  purgeOlder(options: ContentPurgeTrashOptions): Promise<ContentTrashEntry[]>
}

function fileOf(path: string): string {
  return `${path}.trash`
}

export function createContentTrash(host: ContentTrashHost): ContentTrashRuntime {
  async function requireStore(): Promise<void> {
    if (!await host.supported()) throw contentErrorDiagnostics.CONTENT_TRASH_UNSUPPORTED({ workspace: host.workspace })
  }

  async function head(): Promise<WorkspaceRevision | null> {
    return await (await host.history()).head({ ref: contentTrashRef })
  }

  async function records(revision: WorkspaceRevision | null): Promise<ContentTrashEntry[]> {
    if (!revision) return []
    const opened = await host.open(revision)
    const entries = await Promise.all([...opened.files.keys()].map(async (file) => {
      const parsed = v.safeParse(entrySchema, await opened.read(file))
      return parsed.success && fileOf(parsed.output.path) === file ? [parsed.output] : []
    }))
    return entries.flat()
  }

  type TrashChange = { put?: ContentTrashEntry, delete?: ContentTrashEntry[], message: string }

  /** `change` reads the records through `load` only when it needs them, so `record` costs no read of the whole ref. */
  async function commit(change: (load: () => Promise<ContentTrashEntry[]>) => Promise<TrashChange | undefined>): Promise<void> {
    const retained = await host.history()
    for (let attempt = 1; ; attempt++) {
      const current = await head()
      const next = await change(() => records(current))
      if (!next) return
      try {
        await retained.commit({
          ref: contentTrashRef,
          ifHead: current?.id ?? null,
          changes: {
            put: next.put ? { [fileOf(next.put.path)]: { content: `${JSON.stringify(next.put, null, 2)}\n`, mediaType: "application/json" } } : {},
            delete: (next.delete ?? []).map(entry => fileOf(entry.path)),
          },
          message: next.message,
        })
        return
      }
      catch (error) {
        if (isWorkspaceConflict(error) && attempt < maxCommitAttempts) continue
        throw error
      }
    }
  }

  async function list(collection?: string): Promise<ContentTrashEntry[]> {
    await requireStore()
    const [entries, draft] = await Promise.all([head().then(records), host.draftFiles()])
    return entries.filter(entry => !draft.has(entry.path) && (collection === undefined || entry.collection === collection))
      .sort((left, right) => left.path.localeCompare(right.path))
  }

  async function forgetWhere(matches: (entry: ContentTrashEntry) => boolean): Promise<void> {
    await commit(async (load) => {
      const gone = (await load()).filter(matches)
      return gone.length ? { delete: gone, message: `Drop ${gone.map(entry => entry.path).join(", ")} from the trash` } : undefined
    })
  }

  return {
    record: entry => commit(async () => ({ put: entry, message: `Trash ${entry.path}` })),
    list,
    async entry(collection, id, locale) {
      const found = (await list(collection)).find(entry => entry.id === id && entry.locale === locale)
      if (!found) throw contentErrorDiagnostics.CONTENT_NOT_IN_TRASH({ collection, id })
      return found
    },
    forget: forgotten => forgetWhere(entry => forgotten.some(gone => gone.path === entry.path && gone.removedAt === entry.removedAt)),
    async forgetPath(path) {
      if (await host.supported()) await forgetWhere(entry => entry.path === path)
    },
    async purge(collection, id) {
      const listed = (await list(collection)).filter(entry => entry.id === id)
      if (!listed.length) throw contentErrorDiagnostics.CONTENT_NOT_IN_TRASH({ collection, id })
      await forgetWhere(entry => listed.some(gone => gone.path === entry.path && gone.removedAt === entry.removedAt))
    },
    async purgeOlder(options) {
      await requireStore()
      const cutoff = Date.now() - parseDuration(options.olderThan, "olderThan")
      let dropped: ContentTrashEntry[] = []
      await commit(async (load) => {
        dropped = (await load()).filter(entry => Date.parse(entry.removedAt) < cutoff)
        if (options.authorize) {
          for (const entry of dropped) await options.authorize(entry.collection, entry.id)
        }
        return dropped.length ? { delete: dropped, message: `Purge ${dropped.length} trashed Content documents older than ${options.olderThan}` } : undefined
      })
      return dropped.sort((left, right) => left.path.localeCompare(right.path))
    },
  }
}

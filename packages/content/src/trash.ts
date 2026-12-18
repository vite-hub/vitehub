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
  /** Delete these records. */
  forget(entries: readonly ContentTrashEntry[]): Promise<void>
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

  async function read(): Promise<{ head: WorkspaceRevision | null, entries: ContentTrashEntry[] }> {
    const head = await (await host.history()).head({ ref: contentTrashRef })
    if (!head) return { head, entries: [] }
    const opened = await host.open(head)
    const entries = await Promise.all([...opened.files.keys()].map(async (file) => {
      const parsed = v.safeParse(entrySchema, await opened.read(file))
      return parsed.success && fileOf(parsed.output.path) === file ? [parsed.output] : []
    }))
    return { head, entries: entries.flat() }
  }

  async function commit(change: (entries: ContentTrashEntry[]) => { put?: ContentTrashEntry, delete?: ContentTrashEntry[], message: string } | undefined): Promise<void> {
    const retained = await host.history()
    for (let attempt = 1; ; attempt++) {
      const state = await read()
      const next = change(state.entries)
      if (!next) return
      try {
        await retained.commit({
          ref: contentTrashRef,
          ifHead: state.head?.id ?? null,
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
    const [{ entries }, draft] = await Promise.all([read(), host.draftFiles()])
    return entries.filter(entry => !draft.has(entry.path) && (collection === undefined || entry.collection === collection))
      .sort((left, right) => left.path.localeCompare(right.path))
  }

  async function forget(forgotten: readonly ContentTrashEntry[]): Promise<void> {
    const paths = new Set(forgotten.map(entry => entry.path))
    await commit((entries) => {
      const gone = entries.filter(entry => paths.has(entry.path))
      return gone.length ? { delete: gone, message: `Drop ${gone.map(entry => entry.path).join(", ")} from the trash` } : undefined
    })
  }

  return {
    record: entry => commit(() => ({ put: entry, message: `Trash ${entry.path}` })),
    list,
    async entry(collection, id, locale) {
      const found = (await list(collection)).find(entry => entry.id === id && entry.locale === locale)
      if (!found) throw contentErrorDiagnostics.CONTENT_NOT_IN_TRASH({ collection, id })
      return found
    },
    forget,
    async purge(collection, id) {
      const listed = (await list(collection)).filter(entry => entry.id === id)
      if (!listed.length) throw contentErrorDiagnostics.CONTENT_NOT_IN_TRASH({ collection, id })
      await forget(listed)
    },
    async purgeOlder(options) {
      await requireStore()
      const cutoff = Date.now() - parseDuration(options.olderThan, "olderThan")
      let dropped: ContentTrashEntry[] = []
      await commit((entries) => {
        dropped = entries.filter(entry => Date.parse(entry.removedAt) < cutoff)
        return dropped.length ? { delete: dropped, message: `Purge ${dropped.length} trashed Content documents older than ${options.olderThan}` } : undefined
      })
      return dropped.sort((left, right) => left.path.localeCompare(right.path))
    },
  }
}

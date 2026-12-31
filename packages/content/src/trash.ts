/**
 * The trash: one JSON file per removed document on the `trash` ref of the Content Workspace. `remove()` writes the
 * record before its draft commit, and a record counts only while the draft head lacks its path, so a delete that
 * failed never lists a live document. Every write is a compare-and-swap on the ref head, like the `schedules` ref.
 * Records hold no text: a restore reads the recorded draft revision.
 */
import { mapWithLimit } from "@vite-hub/internal/concurrency"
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

interface OpenedTrashRevision {
  files: ReadonlyMap<string, string>
  read(path: string): Promise<string>
  preload?(paths: readonly string[]): Promise<void>
}

/** The collections runtime parts that the trash uses. */
export interface ContentTrashHost {
  workspace: string
  /** False on the GitHub store, which keeps no ref of its own for the trash. */
  supported(): Promise<boolean>
  history(): Promise<WorkspaceRetainedHistory>
  /** Files of a revision with their digests, and a reader. */
  open(revision: WorkspaceRevision): Promise<OpenedTrashRevision>
  /** The files on the draft head. */
  draftFiles(): Promise<ReadonlyMap<string, unknown>>
}

export interface ContentTrashRuntime {
  record(entry: ContentTrashEntry): Promise<void>
  /** Records whose document is not on the draft, sorted by path. */
  list(collection?: string): Promise<ContentTrashEntry[]>
  /** The listed record of one document file, or `CONTENT_NOT_IN_TRASH`. */
  entry(collection: string, id: string, locale: string | undefined, path?: string): Promise<ContentTrashEntry>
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

  async function readEntry(opened: OpenedTrashRevision, file: string): Promise<ContentTrashEntry | undefined> {
    const parsed = v.safeParse(entrySchema, await opened.read(file))
    return parsed.success && fileOf(parsed.output.path) === file ? parsed.output : undefined
  }

  async function readEntries(opened: OpenedTrashRevision, files: readonly string[]): Promise<ContentTrashEntry[]> {
    if (!files.length) return []
    await opened.preload?.(files)
    const entries = await mapWithLimit(files, 8, file => readEntry(opened, file))
    return entries.filter((entry): entry is ContentTrashEntry => entry !== undefined)
  }

  async function records(revision: WorkspaceRevision | null): Promise<ContentTrashEntry[]> {
    if (!revision) return []
    const opened = await host.open(revision)
    const files = [...opened.files.keys()].filter(file => file.endsWith(".trash"))
    return await readEntries(opened, files)
  }

  type TrashChange = { put?: ContentTrashEntry, delete?: ContentTrashEntry[], message: string }

  /** `change` reads only the files it needs from `current`, so `record` and single-path lookups avoid scanning the whole ref. */
  async function commit(change: (current: WorkspaceRevision | null) => Promise<TrashChange | undefined>): Promise<void> {
    const retained = await host.history()
    for (let attempt = 1; ; attempt++) {
      const current = await head()
      const next = await change(current)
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
    const [current, draft] = await Promise.all([head(), host.draftFiles()])
    if (!current) return []
    const opened = await host.open(current)
    const files = [...opened.files.keys()].filter(file => file.endsWith(".trash") && !draft.has(file.slice(0, -6)))
    const entries = await readEntries(opened, files)
    return entries.filter(entry => collection === undefined || entry.collection === collection)
      .sort((left, right) => left.path.localeCompare(right.path))
  }

  async function forget(forgotten: readonly ContentTrashEntry[]): Promise<void> {
    if (!forgotten.length) return
    const byFile = new Map<string, Set<string>>()
    for (const gone of forgotten) {
      const file = fileOf(gone.path)
      let timestamps = byFile.get(file)
      if (!timestamps) {
        timestamps = new Set()
        byFile.set(file, timestamps)
      }
      timestamps.add(gone.removedAt)
    }
    await commit(async (current) => {
      if (!current) return
      const opened = await host.open(current)
      const present = [...byFile.keys()].filter(file => opened.files.has(file))
      if (!present.length) return
      const entries = await readEntries(opened, present)
      const gone = entries.filter(entry => byFile.get(fileOf(entry.path))?.has(entry.removedAt) === true)
      return gone.length ? { delete: gone, message: `Drop ${gone.map(entry => entry.path).join(", ")} from the trash` } : undefined
    })
  }

  return {
    record: entry => commit(async () => ({ put: entry, message: `Trash ${entry.path}` })),
    list,
    async entry(collection, id, locale, path) {
      if (path !== undefined) {
        await requireStore()
        const [current, draft] = await Promise.all([head(), host.draftFiles()])
        if (current && !draft.has(path)) {
          const file = fileOf(path)
          const opened = await host.open(current)
          if (opened.files.has(file)) {
            const found = await readEntry(opened, file)
            if (found && found.collection === collection && found.id === id && found.locale === locale) return found
          }
        }
        throw contentErrorDiagnostics.CONTENT_NOT_IN_TRASH({ collection, id })
      }
      const found = (await list(collection)).find(entry => entry.id === id && entry.locale === locale)
      if (!found) throw contentErrorDiagnostics.CONTENT_NOT_IN_TRASH({ collection, id })
      return found
    },
    forget,
    async forgetPath(path) {
      if (!await host.supported()) return
      const file = fileOf(path)
      await commit(async (current) => {
        if (!current) return
        const opened = await host.open(current)
        if (!opened.files.has(file)) return
        const entry = await readEntry(opened, file)
        if (!entry) return
        return { delete: [entry], message: `Drop ${entry.path} from the trash` }
      })
    },
    async purge(collection, id) {
      const listed = (await list(collection)).filter(entry => entry.id === id)
      if (!listed.length) throw contentErrorDiagnostics.CONTENT_NOT_IN_TRASH({ collection, id })
      await forget(listed)
    },
    async purgeOlder(options) {
      await requireStore()
      const cutoff = Date.now() - parseDuration(options.olderThan, "olderThan")
      let dropped: ContentTrashEntry[] = []
      await commit(async (current) => {
        dropped = (await records(current)).filter(entry => Date.parse(entry.removedAt) < cutoff)
        if (options.authorize) {
          for (const entry of dropped) await options.authorize(entry.collection, entry.id)
        }
        return dropped.length ? { delete: dropped, message: `Purge ${dropped.length} trashed Content documents older than ${options.olderThan}` } : undefined
      })
      return dropped.sort((left, right) => left.path.localeCompare(right.path))
    },
  }
}

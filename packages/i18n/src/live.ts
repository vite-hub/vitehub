import { parseRecordFile, serialiseRecord } from "@diglot/store/runtime"
import { generateMessageId } from "@lingui/message-utils/generateMessageId"

import { compileMessages } from "./catalogs.ts"
import { parseRecordPath, recordPath, recordSegment } from "./record-format.ts"

import type { Messages } from "@lingui/core"
import type { Result } from "@vite-hub/runtime"
import type { MessageSegment, TranslationRecord, TranslationRecords } from "./record-format.ts"

/** The ref that readers see. Writes go to `draft`, and `publish()` copies them here. */
export const publishedRef = "published"
export const draftRef = "draft"

interface RevisionView {
  list(path: string, options?: { recursive?: boolean }): Promise<Result<ReadonlyArray<{ path: string, type: string }>>>
  readFile(path: string, options: { encoding: "utf8" }): Promise<Result<string>>
}

interface Revision {
  id: string
}

/** The parts of a Workspace with retained history that i18n uses. `useWorkspace(name)` returns them. */
export interface TranslationsWorkspace {
  history: {
    head(options: { ref: string }): Promise<Result<Revision | null>>
    open(id: string): Promise<Result<RevisionView>>
  }
}

/** The parts of a writable Workspace that saving and publishing use. */
export interface WritableTranslationsWorkspace extends TranslationsWorkspace {
  history: TranslationsWorkspace["history"] & {
    commit(options: {
      ref: string
      ifHead: string | null
      /** Observe a rejection of this commit's expected head, not a conflict from a hook. */
      onHeadConflict?: (error: unknown) => void
      changes: { put?: Record<string, string>, delete?: string[] }
      message?: string
    }): Promise<Result<Revision>>
  }
}

/** The data of a Workspace result. The live reader and `publish()` report a Workspace error by throwing it. */
export function workspaceData<T>([error, data]: Result<T>): T {
  if (error) throw error
  return data
}

async function readRecord(view: RevisionView, path: string, hash: string) {
  const contents = workspaceData(await view.readFile(path, { encoding: "utf8" }))
  const record = parseRecordFile(contents, hash)
  return record && recordSegment(record).hash === hash ? record : undefined
}

export async function readRevisionRecord(workspace: TranslationsWorkspace, revision: Revision | null, locale: string, segment: Pick<MessageSegment, "hash" | "skeleton" | "salt">): Promise<TranslationRecord | undefined> {
  if (!revision) return
  const view = workspaceData(await workspace.history.open(revision.id))
  const path = recordPath(locale, segment.hash)
  const entries = workspaceData(await view.list(path.slice(0, path.lastIndexOf("/"))))
  if (!entries.some(entry => entry.type === "file" && entry.path === path)) return
  const record = await readRecord(view, path, segment.hash)
  if (record && record.source === segment.skeleton && (record.salt || undefined) === segment.salt) return record
}

const readRecordConcurrency = 16

async function runBounded<T>(items: readonly T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  if (!items.length) return
  let cursor = 0
  let firstError: { value: unknown } | undefined
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!firstError && cursor < items.length) {
      const item = items[cursor++]!
      try {
        await run(item)
      }
      catch (error) {
        firstError ??= { value: error }
        return
      }
    }
  })
  await Promise.all(workers)
  if (firstError) throw firstError.value
}

/** Read the records of every locale in one Workspace revision. A file that is not a record is skipped. */
export async function readRevisionRecords(view: RevisionView, locales: readonly string[]): Promise<Record<string, TranslationRecords>> {
  const buckets = new Map<string, TranslationRecords>()
  const tasks: Array<{ bucket: TranslationRecords, hash: string, path: string }> = []
  await runBounded(locales, readRecordConcurrency, async (locale) => {
    const bucket: TranslationRecords = {}
    buckets.set(locale, bucket)
    const entries = workspaceData(await view.list(`${locale}/segments`, { recursive: true }))
    for (const entry of entries) {
      const path = entry.type === "file" ? parseRecordPath(entry.path) : undefined
      if (!path || path.locale !== locale) continue
      tasks.push({ bucket, hash: path.hash, path: entry.path })
    }
  })
  await runBounded(tasks, readRecordConcurrency, async (task) => {
    const record = await readRecord(view, task.path, task.hash)
    if (record) task.bucket[generateMessageId(record.source, record.salt)] = record
  })
  return Object.fromEntries(buckets)
}

function compile(records: TranslationRecords, only?: ReadonlySet<string>): Messages {
  const selected = only ? Object.fromEntries(Object.entries(records).filter(([id]) => only.has(id))) : records
  return compileMessages(selected)
}

export interface LiveTranslationsOptions {
  /** Opens the Workspace that stores the translations. */
  workspace: () => TranslationsWorkspace | Promise<TranslationsWorkspace>
  locales: readonly string[]
  sourceLocale: string
  /** The translations that the build embedded. Published records override these; messages without a record keep them. */
  snapshot: Readonly<Record<string, Messages>>
  /** IDs of the messages in browser code. The browser catalog route sends only these, or all with `null`. */
  clientIds: readonly string[] | null
  /** Milliseconds between two reads of the `published` head. Defaults to 5000. */
  interval?: number
  onError?: (error: unknown) => void
}

export interface LiveCatalogStatus {
  /** `"workspace"` after a published Workspace revision has loaded; `"build"` while serving the build snapshot. */
  readonly source: "build" | "workspace"
  /** The published Workspace revision id, or `"build"` for the build snapshot. */
  readonly revision: string
  /** When the live reader last attempted to check the `published` ref, or `null` before any check. */
  readonly lastCheckedAt: Date | null
  /** Sanitized error code of the most recent failed refresh (cleared on the next successful check), or `null`. */
  readonly lastErrorCode: string | null
}

const safeErrorCodePattern = /^[A-Za-z][A-Za-z0-9_-]{1,63}$/
const defaultRefreshErrorCode = "I18N_LIVE_REFRESH_FAILED"

function sanitizeRefreshErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code: unknown = Reflect.get(error, "code")
    if (typeof code === "string") {
      const trimmed = code.trim()
      if (safeErrorCodePattern.test(trimmed)) return trimmed
    }
  }
  return defaultRefreshErrorCode
}

export interface LiveTranslations {
  /** The published Workspace revision of the catalogs, or `build` for the build snapshot. */
  readonly revision: string
  /** Read-only runtime status of the live catalog, including its source, last check time, and sanitized failure code. */
  status(): LiveCatalogStatus
  /** Compiled translations of a locale for the server. */
  messages(locale: string): Messages
  /** Compiled translations of a locale for the browser: only the messages of browser code. */
  clientMessages(locale: string): Messages
  /**
   * Read the `published` head when the last read is older than `interval`. A new revision replaces the catalogs.
   * Calls at the same time share one read. A forced refresh waits for any pending read, then reads again.
   * A failed read keeps the catalogs that the server has.
   */
  refresh(options?: { force?: boolean }): Promise<void>
}

/**
 * Catalogs that follow the `published` ref of a Workspace. Each revision compiles once, so a request after a publish
 * gets the new translations without a deploy.
 */
export function createLiveTranslations(options: LiveTranslationsOptions): LiveTranslations {
  const interval = options.interval ?? 5000
  const clientIds = options.clientIds ? new Set(options.clientIds) : undefined
  const translated = options.locales.filter(locale => locale !== options.sourceLocale)
  let revision = "build"
  let server: Readonly<Record<string, Messages>> = options.snapshot
  let client: Record<string, Messages> = {}
  let checkedAt = Number.NEGATIVE_INFINITY
  let lastCheckedAt: Date | null = null
  let lastErrorCode: string | null = null
  let pending: Promise<void> | undefined

  const read = async (): Promise<void> => {
    try {
      const workspace = await options.workspace()
      const head = workspaceData(await workspace.history.head({ ref: publishedRef }))
      if (!head || head.id === revision) {
        lastErrorCode = null
        return
      }
      const records = await readRevisionRecords(workspaceData(await workspace.history.open(head.id)), translated)
      server = Object.fromEntries(translated.map(locale => [locale, { ...options.snapshot[locale], ...compile(records[locale] ?? {}) }]))
      client = Object.fromEntries(translated.map(locale => [locale, compile(records[locale] ?? {}, clientIds)]))
      revision = head.id
      lastErrorCode = null
    }
    catch (error) {
      lastErrorCode = sanitizeRefreshErrorCode(error)
      options.onError?.(error)
    }
    finally {
      lastCheckedAt = new Date()
      pending = undefined
    }
  }

  return {
    get revision() {
      return revision
    },
    status: () => ({
      source: revision === "build" ? "build" : "workspace",
      revision,
      lastCheckedAt: lastCheckedAt ? new Date(lastCheckedAt.getTime()) : null,
      lastErrorCode,
    }),
    messages: locale => server[locale] ?? {},
    clientMessages(locale) {
      if (revision === "build") {
        const snapshot = server[locale] ?? {}
        return clientIds ? Object.fromEntries(Object.entries(snapshot).filter(([id]) => clientIds.has(id))) : snapshot
      }
      return client[locale] ?? {}
    },
    async refresh(refreshOptions) {
      if (pending && refreshOptions?.force) await pending
      if (pending) return pending
      const now = Date.now()
      if (!refreshOptions?.force && now - checkedAt < interval) return Promise.resolve()
      checkedAt = now
      return pending = read()
    },
  }
}

/** Files to put on `published` so that it has every draft record. Records that are equal stay out. */
export function recordChanges(draft: Record<string, TranslationRecords>, published: Record<string, TranslationRecords>): Record<string, string> {
  const put: Record<string, string> = {}
  for (const [locale, records] of Object.entries(draft)) {
    for (const [id, record] of Object.entries(records)) {
      const current = published[locale]?.[id]
      if (current && JSON.stringify(current) === JSON.stringify(record)) continue
      put[recordPath(locale, record.hash)] = serialiseRecord(record)
    }
  }
  return put
}

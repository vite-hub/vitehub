import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { parseRecordFile, serialiseRecord } from "@diglot/store/runtime"
import { compileMessage } from "@lingui/message-utils/compileMessage"
import { generateMessageId } from "@lingui/message-utils/generateMessageId"

import { isVisible, parseRecordPath, recordPath, recordSegment } from "./record-format.ts"

import type { Messages } from "@lingui/core"
import type { Result } from "@vite-hub/runtime"
import type { MessageSegment, TranslationRecord, TranslationRecords } from "./record-format.ts"

/** The ref that readers see. Writes go to `draft`, and `publish()` copies them here. */
export const publishedRef = "published"
export const draftRef = "draft"

interface RevisionView {
  list(path: string, options?: { recursive?: boolean }): Promise<Result<ReadonlyArray<{ path: string, type: string, digest?: string }>>>
  readFile(path: string, options: { encoding: "utf8" }): Promise<Result<string>>
  preload?(paths: readonly string[]): Promise<Result<void>>
}

interface ListedRecordFile {
  locale: string
  hash: string
  path: string
  digest: string | undefined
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

async function preloadPaths(view: RevisionView | undefined, paths: readonly string[]): Promise<void> {
  if (view?.preload && paths.length) workspaceData(await view.preload(paths))
}

async function listRecordFiles(view: RevisionView, locales: readonly string[]): Promise<ListedRecordFile[]> {
  const files: ListedRecordFile[] = []
  await mapWithLimit(locales, readRecordConcurrency, async (locale) => {
    const entries = workspaceData(await view.list(`${locale}/segments`, { recursive: true }))
    for (const entry of entries) {
      const path = entry.type === "file" ? parseRecordPath(entry.path) : undefined
      if (!path || path.locale !== locale) continue
      files.push({ locale, hash: path.hash, path: entry.path, digest: entry.digest })
    }
  })
  return files
}

function sameDigest(left: ListedRecordFile, right: ListedRecordFile | undefined): boolean {
  return right !== undefined && left.digest !== undefined && left.digest === right.digest
}

function localeBuckets(locales: readonly string[]): Map<string, TranslationRecords> {
  return new Map(locales.map(locale => [locale, {}]))
}

const hasTranslationRecord = (record: TranslationRecord | undefined): record is TranslationRecord => record !== undefined
const isVisibleTranslationRecord = (record: TranslationRecord | undefined): record is TranslationRecord => record !== undefined && isVisible(record)

async function openAndListRevisionPair(
  workspace: TranslationsWorkspace,
  publishedHead: Revision | null,
  draftHead: Revision | null,
  locales: readonly string[],
): Promise<{
  publishedView: RevisionView | undefined
  draftView: RevisionView | undefined
  publishedFiles: ListedRecordFile[]
  draftFiles: ListedRecordFile[]
}> {
  if (publishedHead && draftHead && publishedHead.id === draftHead.id) {
    const view = workspaceData(await workspace.history.open(publishedHead.id))
    const files = await listRecordFiles(view, locales)
    return { publishedView: view, draftView: view, publishedFiles: files, draftFiles: files }
  }
  const [published, draft] = await Promise.all([
    publishedHead
      ? workspace.history.open(publishedHead.id).then(workspaceData).then(async view => ({ view, files: await listRecordFiles(view, locales) }))
      : undefined,
    draftHead
      ? workspace.history.open(draftHead.id).then(workspaceData).then(async view => ({ view, files: await listRecordFiles(view, locales) }))
      : undefined,
  ])
  return {
    publishedView: published?.view,
    draftView: draft?.view,
    publishedFiles: published?.files ?? [],
    draftFiles: draft?.files ?? [],
  }
}

async function readBucketRecords(
  view: RevisionView,
  files: readonly ListedRecordFile[],
  locales: readonly string[],
  keep: (record: TranslationRecord | undefined) => record is TranslationRecord,
): Promise<Record<string, TranslationRecords>> {
  const buckets = localeBuckets(locales)
  await preloadPaths(view, files.map(file => file.path))
  await mapWithLimit(files, readRecordConcurrency, async ({ locale, path, hash }) => {
    const record = await readRecord(view, path, hash)
    if (keep(record)) buckets.get(locale)![generateMessageId(record.source, record.salt)] = record
  })
  return Object.fromEntries(buckets)
}

/** Read the records of every locale in one Workspace revision. A file that is not a record is skipped. */
export async function readRevisionRecords(view: RevisionView, locales: readonly string[]): Promise<Record<string, TranslationRecords>> {
  return readBucketRecords(view, await listRecordFiles(view, locales), locales, hasTranslationRecord)
}

/**
 * Read published and draft records merged for the requested locales, skipping shadowed published files unless the
 * draft file failed to parse or is filtered out.
 */
export async function readMergedRevisionRecords(
  workspace: TranslationsWorkspace,
  publishedHead: Revision | null,
  draftHead: Revision | null,
  locales: readonly string[],
  options?: { visibleOnly?: boolean },
): Promise<Record<string, TranslationRecords>> {
  const keep = options?.visibleOnly ? isVisibleTranslationRecord : hasTranslationRecord
  const { publishedView, draftView, publishedFiles, draftFiles } = await openAndListRevisionPair(workspace, publishedHead, draftHead, locales)

  if (publishedView && publishedView === draftView) {
    return readBucketRecords(publishedView, publishedFiles, locales, keep)
  }

  const draftByPath = new Map(draftFiles.map(file => [file.path, file]))
  const publishedByPath = new Map(publishedFiles.map(file => [file.path, file]))
  const unshadowedPublished = publishedFiles.filter(file => !draftByPath.has(file.path))

  await Promise.all([
    preloadPaths(draftView, draftFiles.map(file => file.path)),
    preloadPaths(publishedView, unshadowedPublished.map(file => file.path)),
  ])

  const publishedBuckets = localeBuckets(locales)
  const draftBuckets = localeBuckets(locales)
  const fallbackPublished: ListedRecordFile[] = []

  await Promise.all([
    draftView && draftFiles.length
      ? mapWithLimit(draftFiles, readRecordConcurrency, async (file) => {
          const record = await readRecord(draftView, file.path, file.hash)
          if (keep(record)) {
            draftBuckets.get(file.locale)![generateMessageId(record.source, record.salt)] = record
            return
          }
          const publishedEntry = publishedByPath.get(file.path)
          if (publishedEntry && !sameDigest(file, publishedEntry)) fallbackPublished.push(publishedEntry)
        })
      : undefined,
    publishedView && unshadowedPublished.length
      ? mapWithLimit(unshadowedPublished, readRecordConcurrency, async (file) => {
          const record = await readRecord(publishedView, file.path, file.hash)
          if (keep(record)) publishedBuckets.get(file.locale)![generateMessageId(record.source, record.salt)] = record
        })
      : undefined,
  ])

  if (publishedView && fallbackPublished.length) {
    await preloadPaths(publishedView, fallbackPublished.map(file => file.path))
    await mapWithLimit(fallbackPublished, readRecordConcurrency, async (file) => {
      const record = await readRecord(publishedView, file.path, file.hash)
      if (keep(record)) publishedBuckets.get(file.locale)![generateMessageId(record.source, record.salt)] = record
    })
  }

  return Object.fromEntries(locales.map(locale => [locale, { ...publishedBuckets.get(locale), ...draftBuckets.get(locale) }]))
}

/**
 * Read visible published and draft records for the requested locales, reading paths with matching digests once and
 * reusing the same record reference for both refs.
 */
export async function readVisibleRevisionPair(
  workspace: TranslationsWorkspace,
  publishedHead: Revision | null,
  draftHead: Revision | null,
  locales: readonly string[],
): Promise<{ published: Record<string, TranslationRecords>, draft: Record<string, TranslationRecords> }> {
  const { publishedView, draftView, publishedFiles, draftFiles } = await openAndListRevisionPair(workspace, publishedHead, draftHead, locales)

  if (publishedView && publishedView === draftView) {
    const shared = await readBucketRecords(publishedView, publishedFiles, locales, isVisibleTranslationRecord)
    return { published: shared, draft: shared }
  }

  const publishedBuckets = localeBuckets(locales)
  const draftBuckets = localeBuckets(locales)
  const publishedByPath = new Map(publishedFiles.map(file => [file.path, file]))
  const draftByPath = new Map(draftFiles.map(file => [file.path, file]))
  const sharedFiles: ListedRecordFile[] = []
  const publishedOnlyOrChanged: ListedRecordFile[] = []
  const draftReads: ListedRecordFile[] = []

  for (const file of publishedFiles) {
    if (sameDigest(file, draftByPath.get(file.path))) sharedFiles.push(file)
    else publishedOnlyOrChanged.push(file)
  }
  for (const file of draftFiles) {
    if (!sameDigest(file, publishedByPath.get(file.path))) draftReads.push(file)
  }

  const allPublishedReads = [...sharedFiles, ...publishedOnlyOrChanged]
  await Promise.all([
    preloadPaths(publishedView, allPublishedReads.map(file => file.path)),
    preloadPaths(draftView, draftReads.map(file => file.path)),
  ])

  await Promise.all([
    publishedView && allPublishedReads.length
      ? mapWithLimit(allPublishedReads, readRecordConcurrency, async (file, index) => {
          const record = await readRecord(publishedView, file.path, file.hash)
          if (!isVisibleTranslationRecord(record)) return
          const id = generateMessageId(record.source, record.salt)
          publishedBuckets.get(file.locale)![id] = record
          if (index < sharedFiles.length) draftBuckets.get(file.locale)![id] = record
        })
      : undefined,
    draftView && draftReads.length
      ? mapWithLimit(draftReads, readRecordConcurrency, async (file) => {
          const record = await readRecord(draftView, file.path, file.hash)
          if (!isVisibleTranslationRecord(record)) return
          draftBuckets.get(file.locale)![generateMessageId(record.source, record.salt)] = record
        })
      : undefined,
  ])

  return { published: Object.fromEntries(publishedBuckets), draft: Object.fromEntries(draftBuckets) }
}

interface PublishedMessage {
  digest: string | undefined
  id: string
  message: ReturnType<typeof compileMessage>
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
  const snapshot = new Map(Object.entries(options.snapshot))
  let server = snapshot
  let client = new Map<string, Messages>()
  let published = new Map<string, PublishedMessage>()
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
      const view = workspaceData(await workspace.history.open(head.id))
      const files = await listRecordFiles(view, translated)
      const pathsToRead: string[] = []
      for (const file of files) {
        const entry = published.get(file.path)
        if (!entry || entry.digest !== file.digest) pathsToRead.push(file.path)
      }
      await preloadPaths(view, pathsToRead)
      const next = new Map<string, PublishedMessage>()
      const nextServer = new Map<string, Messages>(translated.map(locale => [locale, { ...snapshot.get(locale) }]))
      const nextClient = new Map<string, Messages>(translated.map(locale => [locale, {}]))
      await mapWithLimit(files, readRecordConcurrency, async ({ locale, path, hash, digest }) => {
        let entry = published.get(path)
        if (!entry || entry.digest !== digest) {
          const record = await readRecord(view, path, hash)
          if (!record || !isVisible(record)) return
          entry = { digest, id: generateMessageId(record.source, record.salt), message: compileMessage(record.text) }
        }
        if (digest) next.set(path, entry)
        nextServer.get(locale)![entry.id] = entry.message
        if (!clientIds || clientIds.has(entry.id)) nextClient.get(locale)![entry.id] = entry.message
      })
      published = next
      server = nextServer
      client = nextClient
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
    messages: locale => server.get(locale) ?? {},
    clientMessages(locale) {
      if (revision === "build") {
        const messages = server.get(locale) ?? {}
        return clientIds ? Object.fromEntries(Object.entries(messages).filter(([id]) => clientIds.has(id))) : messages
      }
      return client.get(locale) ?? {}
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

/** Files to put on `published` so that it has every changed draft record, skipping unchanged digests. */
export async function readDraftChanges(
  workspace: TranslationsWorkspace,
  publishedHead: Revision | null,
  draftHead: Revision | null,
  locales: readonly string[],
): Promise<Record<string, string>> {
  if (!draftHead || (publishedHead && publishedHead.id === draftHead.id)) return {}
  const { publishedView, draftView, publishedFiles, draftFiles } = await openAndListRevisionPair(workspace, publishedHead, draftHead, locales)
  if (!draftView || !draftFiles.length) return {}

  const publishedByPath = new Map(publishedFiles.map(file => [file.path, file]))
  const candidates: Array<{ draft: ListedRecordFile, published: ListedRecordFile | undefined }> = []
  const draftPaths: string[] = []
  const publishedPaths: string[] = []

  for (const draftEntry of draftFiles) {
    const publishedEntry = publishedByPath.get(draftEntry.path)
    if (sameDigest(draftEntry, publishedEntry)) continue
    candidates.push({ draft: draftEntry, published: publishedEntry })
    draftPaths.push(draftEntry.path)
    if (publishedEntry) publishedPaths.push(publishedEntry.path)
  }
  if (!candidates.length) return {}

  await Promise.all([
    preloadPaths(draftView, draftPaths),
    preloadPaths(publishedView, publishedPaths),
  ])

  const put: Record<string, string> = {}
  await mapWithLimit(candidates, readRecordConcurrency, async ({ draft: draftEntry, published: publishedEntry }) => {
    const [draftRecord, publishedRecord] = await Promise.all([
      readRecord(draftView, draftEntry.path, draftEntry.hash),
      publishedEntry && publishedView ? readRecord(publishedView, publishedEntry.path, publishedEntry.hash) : undefined,
    ])
    if (!draftRecord) return
    if (publishedRecord && JSON.stringify(publishedRecord) === JSON.stringify(draftRecord)) return
    put[recordPath(draftEntry.locale, draftRecord.hash)] = serialiseRecord(draftRecord)
  })
  return put
}

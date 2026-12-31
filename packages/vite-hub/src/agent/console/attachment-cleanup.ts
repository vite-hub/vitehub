import * as v from "valibot"
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { vitehubOwnedPrefix } from "@vite-hub/internal/owned-paths"
import { invariant } from "@vite-hub/internal/invariant"
import type { BlobStorage } from "@vite-hub/blob"

import { viteHubErrorDiagnostics } from "../../error-diagnostics.ts"

const consolePrefix = `${vitehubOwnedPrefix}console/`
export const consoleAttachmentPrefix = `${consolePrefix}attachments/`
export const consoleAttachmentCleanupPrefix = `${consolePrefix}cleanup/`
export const consoleAttachmentQuarantinePrefix = `${consolePrefix}quarantine/`
const cleanupPrefix = consoleAttachmentCleanupPrefix
const cleanupReadConcurrency = 16
const idSchema = v.pipe(v.string(), v.uuid())

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

/** Only call for objects whose input has never been handed to a runtime. */
export async function rollbackConsoleAttachments(storage: Pick<BlobStorage, "put" | "delete">, paths: string[]): Promise<Error[]> {
  const errors: Error[] = []
  if (!paths.length) return errors
  const ids = paths.map(path => v.parse(idSchema, path.slice(consoleAttachmentPrefix.length)))
  const marker = ids.length === 1 ? `${cleanupPrefix}${ids[0]}` : `${cleanupPrefix}batch/${crypto.randomUUID()}`
  let recordError: Error | undefined
  try {
    const [failure] = await storage.put(marker, JSON.stringify(ids), { contentType: "application/json" })
    if (failure) recordError = failure
  }
  catch (failure) { recordError = asError(failure) }
  const deleteErrors = await mapWithLimit(paths, cleanupReadConcurrency, async (path) => {
    try {
      const [failure] = await storage.delete(path)
      if (failure) return asError(failure)
    }
    catch (failure) { return asError(failure) }
    return undefined
  })
  for (const deleteError of deleteErrors) {
    if (deleteError) errors.push(deleteError)
  }
  if (errors.length) {
    if (recordError) errors.push(recordError)
    return errors
  }
  try {
    const [failure] = await storage.delete(marker)
    if (failure) errors.push(failure)
  }
  catch (failure) { errors.push(asError(failure)) }
  return errors
}

/** Drain a bounded page before accepting another upload, including after restart. */
export async function retryConsoleAttachmentCleanup(storage: Pick<BlobStorage, "list" | "delete" | "get" | "put">): Promise<void> {
  const [failure, result] = await storage.list({ prefix: cleanupPrefix, limit: 100 })
  if (failure) throw failure
  const markers = result.items.filter(marker => marker.pathname.startsWith(cleanupPrefix))
  await mapWithLimit(markers, cleanupReadConcurrency, async (marker) => {
    const ids = await cleanupIds(storage, marker.pathname, cleanupPrefix)
    if (ids && "corrupt" in ids) {
      const [writeError] = await storage.put(`${consoleAttachmentQuarantinePrefix}${marker.pathname.slice(cleanupPrefix.length)}`, ids.corrupt, { contentType: "application/json" })
      if (writeError) throw writeError
      const [deleteError] = await storage.delete(marker.pathname)
      if (deleteError) throw deleteError
      return
    }
    if (!ids) return
    const attachmentPaths = ids.map(id => `${consoleAttachmentPrefix}${id}`)
    const [deleteError] = await storage.delete(attachmentPaths.length === 1 ? attachmentPaths[0]! : attachmentPaths)
    if (deleteError) throw deleteError
    const [recordError] = await storage.delete(marker.pathname)
    if (recordError) throw recordError
  })
}

async function cleanupIds(storage: Pick<BlobStorage, "get">, pathname: string, cleanupPrefix: string): Promise<string[] | { corrupt: string } | undefined> {
  const suffix = pathname.slice(cleanupPrefix.length)
  if (!suffix.startsWith("batch/")) {
    const parsed = v.safeParse(idSchema, suffix)
    return parsed.success ? [parsed.output] : undefined
  }
  if (!v.safeParse(idSchema, suffix.slice(6)).success) return undefined
  const [failure, blob] = await storage.get(pathname)
  if (failure) throw failure
  if (!blob) return undefined
  const body = await blob.text()
  let data: unknown
  try { data = JSON.parse(body) }
  catch { return { corrupt: body } }
  const parsed = v.safeParse(v.pipe(v.array(idSchema), v.minLength(1), v.maxLength(10)), data)
  if (!parsed.success) return { corrupt: body }
  return parsed.output
}

export interface ConsoleAttachmentCleanupSnapshot {
  corrupt: boolean
  pendingBatchIds: ReadonlySet<string>
  quarantined: boolean
}

/** Load pending batch cleanup IDs and quarantine status once so multi-attachment reuse does not rescan storage. */
export async function loadConsoleAttachmentCleanupSnapshot(storage: Pick<BlobStorage, "get" | "list">): Promise<ConsoleAttachmentCleanupSnapshot> {
  const pendingBatchIds = new Set<string>()
  let cursor: string | undefined
  do {
    const [listError, result] = await storage.list({ prefix: `${cleanupPrefix}batch/`, limit: 100, cursor })
    if (listError) throw listError
    const pathnames: string[] = []
    for (const blob of result.items) {
      if (blob.pathname.startsWith(`${cleanupPrefix}batch/`)) pathnames.push(blob.pathname)
    }
    const batches = await mapWithLimit(pathnames, cleanupReadConcurrency, pathname => cleanupIds(storage, pathname, cleanupPrefix))
    for (const ids of batches) {
      if (!ids) continue
      if ("corrupt" in ids) return { corrupt: true, pendingBatchIds, quarantined: false }
      for (const id of ids) pendingBatchIds.add(id)
    }
    if (result.cursor === null) break
    invariant(result.cursor !== cursor, "a Blob listing with more pages returns a new cursor")
    cursor = result.cursor
  } while (cursor)
  const [quarantineError, quarantine] = await storage.list({ prefix: consoleAttachmentQuarantinePrefix, limit: 1 })
  if (quarantineError) throw quarantineError
  return { corrupt: false, pendingBatchIds, quarantined: quarantine.items.length > 0 }
}

/** Returns the first attachment ID pending cleanup, loading batch and quarantine state at most once. */
export async function findPendingConsoleAttachmentCleanup(storage: Pick<BlobStorage, "get" | "list">, ids: readonly string[]): Promise<string | undefined> {
  if (!ids.length) return undefined
  const [singleMarkers, snapshotOutcome] = await Promise.all([
    Promise.allSettled(ids.map(id => storage.get(`${cleanupPrefix}${id}`))),
    loadConsoleAttachmentCleanupSnapshot(storage).then(
      value => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    ),
  ])
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index]!
    const markerOutcome = singleMarkers[index]!
    if (markerOutcome.status === "rejected") throw markerOutcome.reason
    const [failure, marker] = markerOutcome.value
    if (failure) throw failure
    if (marker) return id
    if (snapshotOutcome.status === "rejected") throw snapshotOutcome.reason
    const snapshot = snapshotOutcome.value
    if (snapshot.corrupt || snapshot.pendingBatchIds.has(id)) return id
    if (snapshot.quarantined) throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_ATTACHMENT_CLEANUP_QUARANTINED()
  }
  return undefined
}

/** Batch records must also prevent an abandoned image from gaining a new owner. */
export async function isConsoleAttachmentPendingCleanup(
  storage: Pick<BlobStorage, "get" | "list">,
  id: string,
  snapshot?: ConsoleAttachmentCleanupSnapshot,
): Promise<boolean> {
  const [failure, marker] = await storage.get(`${cleanupPrefix}${id}`)
  if (failure) throw failure
  if (marker) return true
  const resolved = snapshot ?? await loadConsoleAttachmentCleanupSnapshot(storage)
  if (resolved.corrupt || resolved.pendingBatchIds.has(id)) return true
  if (resolved.quarantined) throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_ATTACHMENT_CLEANUP_QUARANTINED()
  return false
}

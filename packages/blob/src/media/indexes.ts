/*
 * Track media owners by hash and crop path. Advance legacy hash backfill by one
 * page on a write miss. Dedupe resumes until it finds an owner or reaches the end.
 */
import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import { createMediaIndexLock } from "./hash-index.ts"
import type { BlobDriverReadOptions, BlobListResult, BlobObject } from "../types.ts"
import type { MediaCropReplacement, MediaRecord } from "./types.ts"

/** Reserved prefix of crop replacement reference indexes. */
export const mediaCropRefsPrefix = "_vitehub/media/crop-refs/"

const legacyScanConcurrency = 16

interface HashIndexEntry {
  legacy: boolean
  pathname: string
  pathnames: string[]
}

export interface MediaIndexDeps {
  canonical(pathname: string): string
  clearDerived(pathname: string): Promise<void>
  deleteObjects(pathnames: string[]): Promise<void>
  hashPath(hash: string): string
  listRecordBatch(cursor: string | null, limit: number): Promise<BlobListResult>
  listRecordPages(): AsyncGenerator<BlobObject[]>
  loadRecord(pathname: string, options?: BlobDriverReadOptions): Promise<MediaRecord | null>
  readJson(pathname: string, options?: BlobDriverReadOptions): Promise<unknown>
  recordPath(pathname: string): string
  sanitizeRecord(value: unknown): MediaRecord | undefined
  sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string>
  writeJson(pathname: string, value: unknown): Promise<void>
}

function isString(value: unknown): value is string {
  return typeof value === "string"
}

export function createMediaIndexes(deps: MediaIndexDeps) {
  const { canonical, clearDerived, deleteObjects, hashPath, listRecordPages, loadRecord, readJson, recordPath, sanitizeRecord, sha256, writeJson } = deps

  const withIndexLock = createMediaIndexLock()

  async function cropRefPath(pathname: string): Promise<string> {
    const digest = await sha256(new TextEncoder().encode(canonical(pathname)))
    return `${mediaCropRefsPrefix}${digest}.json`
  }

  function uniqueBy<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
    const seen = new Set<string>()
    const result: T[] = []
    for (const item of items) {
      const key = canonical(keyOf(item))
      if (seen.has(key)) continue
      seen.add(key)
      result.push(item)
    }
    return result
  }

  const uniquePathnames = (items: readonly string[]) => uniqueBy(items, item => item)
  const uniqueReplacements = (items: readonly MediaCropReplacement[]) => uniqueBy(items, item => item.pathname)

  function recordReplacements(record: MediaRecord | undefined): MediaCropReplacement[] {
    return uniqueReplacements(Object.values(record?.crops ?? {}).flatMap(crop => crop.replacement ? [crop.replacement] : []))
  }

  function hasReplacement(record: MediaRecord | undefined, replacementPathname: string): boolean {
    const target = canonical(replacementPathname)
    return Object.values(record?.crops ?? {}).some(crop => crop.replacement && canonical(crop.replacement.pathname) === target)
  }

  function parseHashIndex(value: unknown): HashIndexEntry | undefined {
    if (!isRecord(value) || !isString(value.pathname)) return undefined
    const primary = value.pathname
    if (Array.isArray(value.pathnames)) {
      const pathnames = uniquePathnames(value.pathnames.filter(isString))
      if (!pathnames.length) return { legacy: false, pathname: primary, pathnames: [primary] }
      const pathname = pathnames.some(item => canonical(item) === canonical(primary)) ? primary : pathnames[0]!
      return { legacy: false, pathname, pathnames }
    }
    return { legacy: true, pathname: primary, pathnames: [primary] }
  }

  function parseReplacementIndex(value: unknown): { pathnames: string[] } | undefined {
    if (!isRecord(value) || !Array.isArray(value.pathnames)) return undefined
    return { pathnames: uniquePathnames(value.pathnames.filter(isString)) }
  }

  async function scanMatchingRecords(
    predicate: (record: MediaRecord) => boolean,
    excluding?: string,
  ): Promise<string[]> {
    const excludedPath = excluding ? canonical(excluding) : undefined
    const excludedRecordPath = excluding ? canonical(recordPath(excluding)) : undefined
    const matches: string[] = []
    for await (const items of listRecordPages()) {
      const candidates = excludedRecordPath
        ? items.filter(object => canonical(object.pathname) !== excludedRecordPath)
        : items
      const found = await mapWithLimit(candidates, legacyScanConcurrency, async (object) => {
        const record = sanitizeRecord(await readJson(object.pathname, { fresh: true }))
        if (!record) return undefined
        if (excludedPath && canonical(record.pathname) === excludedPath) return undefined
        return predicate(record) ? record.pathname : undefined
      })
      for (const pathname of found) {
        if (pathname) matches.push(pathname)
      }
    }
    return uniquePathnames(matches)
  }

  async function repairHashIndex(hash: string, excluding: string): Promise<void> {
    const remaining = await scanMatchingRecords(record => record.hash === hash, excluding)
    if (remaining.length) {
      await writeJson(hashPath(hash), { pathname: remaining[0]!, pathnames: remaining })
      return
    }
    await deleteObjects([hashPath(hash)])
  }

  let initialized = false
  async function resetBackfillAfterDelete() {
    if (initialized) return
    const marker = hashPath("initialized")
    const progress = await readJson(marker, { fresh: true })
    if (isRecord(progress) && isString(progress.cursor)) await deleteObjects([marker])
  }

  async function advanceBackfillAndShouldRecheck(excluding?: string, targetHash?: string): Promise<boolean> {
    const marker = hashPath("initialized")
    const progress = await readJson(marker, { fresh: true })
    if (isRecord(progress) && progress.initialized === true) {
      initialized = true
      return true
    }
    const cursor = isRecord(progress) && isString(progress.cursor) ? progress.cursor : null
    const page = await deps.listRecordBatch(cursor, legacyScanConcurrency).catch((error: unknown) => {
      if (!cursor || !isRecord(error) || error.code !== "BLOB_INVALID_CURSOR") throw error
      return deps.listRecordBatch(null, legacyScanConcurrency)
    })
    const groups = new Map<string, string[]>()
    await mapWithLimit(page.items, legacyScanConcurrency, async (object) => {
      if (excluding && canonical(object.pathname) === canonical(recordPath(excluding))) return
      const record = sanitizeRecord(await readJson(object.pathname, { fresh: true }))
      if (!record?.hash || !/^[a-f0-9]{64}$/.test(record.hash)) return
      const owners = groups.get(record.hash) ?? []
      owners.push(record.pathname)
      groups.set(record.hash, owners)
    })
    await mapWithLimit([...groups], legacyScanConcurrency, async ([hash, owners]) => {
      const path = hashPath(hash)
      const entry = parseHashIndex(await readJson(path, { fresh: true }))
      if (entry?.legacy) return
      const pathnames = uniquePathnames([...(entry?.pathnames ?? []), ...owners])
      if (entry?.pathnames.length !== pathnames.length) {
        await writeJson(path, { pathname: entry?.pathname ?? pathnames[0], pathnames })
      }
    })
    await writeJson(marker, page.cursor ? { cursor: page.cursor } : { initialized: true })
    initialized = !page.cursor
    return cursor !== null || Boolean(targetHash && groups.has(targetHash))
  }

  async function readHashIndex(hash: string, excluding?: string, advance = true) {
    const path = hashPath(hash)
    const shouldAdvance = advance && !initialized
    const entry = parseHashIndex(await readJson(path, { fresh: true }))
    if (entry || !shouldAdvance) return entry
    if (!await advanceBackfillAndShouldRecheck(excluding, hash)) return undefined
    return parseHashIndex(await readJson(path, { fresh: true }))
  }

  async function findByHash(hash: string, retryLegacy = true): Promise<MediaRecord | undefined> {
    const options = { fresh: true }
    const entry = await readHashIndex(hash, undefined, retryLegacy)
    if (!entry) return retryLegacy ? findUnindexedOwner(hash) : undefined
    const ordered = [entry.pathname, ...entry.pathnames.filter(item => canonical(item) !== canonical(entry.pathname))]
    const dead = new Set<string>()
    for (const pathname of ordered) {
      const record = await loadRecord(pathname, options)
      if (record?.hash === hash) {
        if (!entry.legacy && dead.size > 0) {
          const remaining = entry.pathnames.filter(item => !dead.has(canonical(item)))
          if (remaining.length) await writeJson(hashPath(hash), { pathname: record.pathname, pathnames: remaining })
        }
        return record
      }
      dead.add(canonical(pathname))
    }
    if (!entry.legacy) {
      const latest = parseHashIndex(await readJson(hashPath(hash), options))
      if (latest && !latest.legacy && latest.pathnames.every(item => dead.has(canonical(item)))) {
        await deleteObjects([hashPath(hash)])
      }
    }
    if (entry.legacy && retryLegacy) {
      const latest = parseHashIndex(await readJson(hashPath(hash), options))
      if (latest?.legacy && latest.pathname === entry.pathname) await repairHashIndex(hash, entry.pathname)
      if (latest) return findByHash(hash, false)
    }
    return retryLegacy ? findUnindexedOwner(hash) : undefined
  }

  async function findUnindexedOwner(hash: string): Promise<MediaRecord | undefined> {
    while (!initialized) {
      if (!await advanceBackfillAndShouldRecheck(undefined, hash)) continue
      const owner = await findByHash(hash, false)
      if (owner) return owner
    }
    return undefined
  }

  async function addHashReference(hash: string, pathname: string, advance = true): Promise<void> {
    const entry = await readHashIndex(hash, pathname, advance)
    if (!entry) {
      await writeJson(hashPath(hash), { pathname, pathnames: [pathname] })
      return
    }
    if (entry.legacy) return
    if (entry.pathnames.some(item => canonical(item) === canonical(pathname))) return
    await writeJson(hashPath(hash), { pathname: entry.pathname, pathnames: [...entry.pathnames, pathname] })
  }

  async function replaceHashReference(hash: string, from: string, to: string): Promise<void> {
    const entry = await readHashIndex(hash, to)
    if (!entry) {
      await writeJson(hashPath(hash), { pathname: to, pathnames: [to] })
      return
    }
    const fromKey = canonical(from)
    if (entry.legacy) {
      if (canonical(entry.pathname) === fromKey) await writeJson(hashPath(hash), { pathname: to })
      return
    }
    const nextPathnames = uniquePathnames(entry.pathnames.map(item => canonical(item) === fromKey ? to : item))
    if (!nextPathnames.some(item => canonical(item) === canonical(to))) nextPathnames.push(to)
    const nextPrimary = canonical(entry.pathname) === fromKey ? to : entry.pathname
    await writeJson(hashPath(hash), { pathname: nextPrimary, pathnames: nextPathnames })
  }

  async function removeHashReference(hash: string, pathname: string): Promise<void> {
    const entry = parseHashIndex(await readJson(hashPath(hash), { fresh: true }))
    if (!entry) return
    const target = canonical(pathname)
    if (entry.legacy) {
      if (canonical(entry.pathname) === target) await repairHashIndex(hash, pathname)
      return
    }
    const remaining = entry.pathnames.filter(item => canonical(item) !== target)
    if (remaining.length === entry.pathnames.length) return
    if (!remaining.length) {
      await deleteObjects([hashPath(hash)])
      return
    }
    const nextPrimary = remaining.some(item => canonical(item) === canonical(entry.pathname)) ? entry.pathname : remaining[0]!
    await writeJson(hashPath(hash), { pathname: nextPrimary, pathnames: remaining })
  }

  async function addReplacementReference(replacementPathname: string, ownerPathname: string, reused: boolean): Promise<void> {
    const refPath = await cropRefPath(replacementPathname)
    const entry = parseReplacementIndex(await readJson(refPath, { fresh: true }))
    if (!entry) {
      if (reused) return
      await writeJson(refPath, { pathnames: [ownerPathname] })
      return
    }
    if (entry.pathnames.some(item => canonical(item) === canonical(ownerPathname))) return
    await writeJson(refPath, { pathnames: [...entry.pathnames, ownerPathname] })
  }

  async function removeReplacement(replacement: MediaCropReplacement, ownerPathname: string): Promise<void> {
    const refPath = await cropRefPath(replacement.pathname)
    const entry = parseReplacementIndex(await readJson(refPath, { fresh: true }))
    if (entry) {
      const remaining = entry.pathnames.filter(item => canonical(item) !== canonical(ownerPathname))
      if (remaining.length) {
        if (remaining.length !== entry.pathnames.length) await writeJson(refPath, { pathnames: remaining })
        return
      }
      await deleteObjects([replacement.pathname, refPath])
      await clearDerived(replacement.pathname)
      return
    }
    const targetPath = canonical(replacement.pathname)
    const remaining = await scanMatchingRecords(
      record => hasReplacement(record, targetPath),
      ownerPathname,
    )
    if (remaining.length) {
      await writeJson(refPath, { pathnames: remaining })
      return
    }
    await deleteObjects([replacement.pathname])
    await clearDerived(replacement.pathname)
  }

  return {
    addHashReference: (...args: Parameters<typeof addHashReference>) => withIndexLock(args[0], () => addHashReference(...args)),
    addReplacementReference: (...args: Parameters<typeof addReplacementReference>) => withIndexLock(canonical(args[0]), () => addReplacementReference(...args)),
    findByHash,
    hasReplacement,
    recordReplacements,
    removeHashReference: (...args: Parameters<typeof removeHashReference>) => withIndexLock(args[0], () => removeHashReference(...args)),
    removeReplacement: (...args: Parameters<typeof removeReplacement>) => withIndexLock(canonical(args[0].pathname), () => removeReplacement(...args)),
    replaceHashReference: (...args: Parameters<typeof replaceHashReference>) => withIndexLock(args[0], () => replaceHashReference(...args)),
    resetBackfillAfterDelete,
    uniqueReplacements,
  }
}

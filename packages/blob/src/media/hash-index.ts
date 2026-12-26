/**
 * Content-hash deduplication index for `blob.media` (`_vitehub/media/hashes/<hash>.json`).
 * Stores `{ pathname, pathnames }` so `put`, `move`, and `remove` update the index in O(1) while serializing
 * concurrent updates to the same hash in-process. Falls back to a bounded-concurrency scan of media records on
 * deduplication misses and legacy owner removal. Does not read or write media payloads.
 */
import { isRecordOrFunction as isRecord } from "@vite-hub/internal/object"

import type { BlobDriverAdapter, BlobDriverReadOptions, BlobListResult } from "../types.ts"
import type { MediaRecord } from "./types.ts"

export const mediaConcurrency = 8

function isString(value: unknown): value is string {
  return typeof value === "string"
}

function hasPathnamesList(entry: unknown): entry is { pathname?: unknown, pathnames: unknown[] } {
  return isRecord(entry) && Array.isArray(entry.pathnames)
}

function hashEntryPathnames(entry: unknown): string[] | undefined {
  if (!isRecord(entry)) return undefined
  const candidates: string[] = []
  if (isString(entry.pathname)) candidates.push(entry.pathname)
  if (Array.isArray(entry.pathnames)) {
    for (const item of entry.pathnames) {
      if (isString(item) && !candidates.includes(item)) candidates.push(item)
    }
  }
  return candidates.length ? candidates : undefined
}

export async function runBounded<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  let firstError: unknown
  let failed = false
  const count = Math.min(limit, items.length)
  await Promise.all(Array.from({ length: count }, async () => {
    while (!failed) {
      const index = next++
      if (index >= items.length) return
      try {
        await worker(items[index]!)
      }
      catch (error) {
        if (!failed) {
          failed = true
          firstError = error
        }
        return
      }
    }
  }))
  if (failed) throw firstError
}

export interface MediaHashIndexContext {
  canonical(pathname: string): string
  driver: BlobDriverAdapter<unknown>
  hashPath(hash: string): string
  listRecordPage(cursor: string | null): Promise<BlobListResult>
  readJson(pathname: string, options?: BlobDriverReadOptions): Promise<unknown>
  sanitizeRecord(value: unknown): MediaRecord | undefined
  writeJson(pathname: string, value: unknown): Promise<void>
}

export function createMediaHashIndex(context: MediaHashIndexContext) {
  const { canonical, driver, hashPath, listRecordPage, readJson, sanitizeRecord, writeJson } = context
  const hashLocks = new Map<string, Promise<void>>()

  async function withHashLock<T>(hash: string, operation: () => Promise<T>): Promise<T> {
    const previous = hashLocks.get(hash) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => current)
    hashLocks.set(hash, tail)
    await previous
    try {
      return await operation()
    }
    finally {
      release()
      if (hashLocks.get(hash) === tail) hashLocks.delete(hash)
    }
  }

  async function* storedRecords() {
    let cursor: string | null = null
    do {
      const page = await listRecordPage(cursor)
      for (let index = 0; index < page.items.length; index += mediaConcurrency) {
        const batch = page.items.slice(index, index + mediaConcurrency)
        const records = await Promise.all(batch.map(async object => sanitizeRecord(await readJson(object.pathname, { fresh: true }))))
        for (const record of records) {
          if (record) yield record
        }
      }
      cursor = page.cursor
    } while (cursor)
  }

  async function repair(hash: string, excluding: string): Promise<void> {
    const excluded = canonical(excluding)
    for await (const { pathname, hash: storedHash } of storedRecords()) {
      if (storedHash !== hash) continue
      if (canonical(pathname) === excluded) continue
      await writeJson(hashPath(hash), { pathname })
      return
    }
    await driver.delete([hashPath(hash)])
  }

  let legacyPaths: Promise<Map<string, string[]>> | undefined

  async function collectLegacyPaths() {
    const paths = new Map<string, string[]>()
    for await (const { pathname, hash } of storedRecords()) {
      if (!hash) continue
      const matches = paths.get(hash)
      if (matches) matches.push(pathname)
      else paths.set(hash, [pathname])
    }
    return paths
  }

  return {
    async legacyCandidates(hash: string) {
      legacyPaths ??= collectLegacyPaths().catch((error) => {
        legacyPaths = undefined
        throw error
      })
      return (await legacyPaths).get(hash) ?? []
    },
    async candidates(hash: string, options?: BlobDriverReadOptions): Promise<string[] | undefined> {
      return hashEntryPathnames(await readJson(hashPath(hash), options))
    },
    async add(hash: string, pathname: string, refreshLegacy = false): Promise<void> {
      await withHashLock(hash, async () => {
        const entry = await readJson(hashPath(hash), { fresh: true })
        const target = canonical(pathname)
        if (hasPathnamesList(entry)) {
          const existing = entry.pathnames.filter(isString)
          if (existing.some(item => canonical(item) === target)) return
          const pathnames = [...existing, pathname]
          const existingPrimary = isString(entry.pathname) ? entry.pathname : undefined
          const primary = existingPrimary !== undefined && pathnames.some(item => canonical(item) === canonical(existingPrimary))
            ? existingPrimary
            : pathnames[0]!
          await writeJson(hashPath(hash), { pathname: primary, pathnames })
          return
        }
        if (isRecord(entry) && isString(entry.pathname)) {
          if (refreshLegacy) await writeJson(hashPath(hash), { pathname })
          return
        }
        await writeJson(hashPath(hash), { pathname, pathnames: [pathname] })
      })
    },
    async move(hash: string, from: string, to: string): Promise<void> {
      await withHashLock(hash, async () => {
        const entry = await readJson(hashPath(hash), { fresh: true })
        const fromKey = canonical(from)
        const toKey = canonical(to)
        if (!hasPathnamesList(entry)) {
          await writeJson(hashPath(hash), { pathname: to })
          return
        }
        const existing = entry.pathnames.filter(isString)
        const remaining = existing.filter(item => canonical(item) !== fromKey && canonical(item) !== toKey)
        await writeJson(hashPath(hash), { pathname: to, pathnames: [to, ...remaining] })
      })
    },
    async remove(hash: string, pathname: string): Promise<void> {
      await withHashLock(hash, async () => {
        const entry = await readJson(hashPath(hash), { fresh: true })
        if (!isRecord(entry)) return
        const target = canonical(pathname)
        if (hasPathnamesList(entry)) {
          const pathnames = entry.pathnames.filter((item): item is string => isString(item) && canonical(item) !== target)
          if (pathnames.length === entry.pathnames.length) return
          if (!pathnames.length) {
            await driver.delete([hashPath(hash)])
            return
          }
          const existingPrimary = isString(entry.pathname) ? entry.pathname : undefined
          const primary = existingPrimary !== undefined && pathnames.some(item => canonical(item) === canonical(existingPrimary))
            ? existingPrimary
            : pathnames[0]!
          await writeJson(hashPath(hash), { pathname: primary, pathnames })
          return
        }
        if (isString(entry.pathname) && canonical(entry.pathname) === target) {
          await repair(hash, pathname)
        }
      })
    },
  }
}

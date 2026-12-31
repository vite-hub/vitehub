import { randomId } from "@vite-hub/internal/runtime/random"
import { logFailure } from "@vite-hub/internal/runtime/request-log"
import { parseDuration } from "@vite-hub/runtime"

import type { Duration } from "@vite-hub/runtime"
import type { ScheduleRunAttemptRecord, ScheduleRunError, ScheduleRunRecord, ScheduleRunAttemptStatus, ScheduleRunListOptions, ScheduleRunStatus, ScheduleRunStore } from "../types.ts"
import { scheduleKVSetManyPartial } from "./kv-storage.ts"
import type { ScheduleKVSetOptions, ScheduleKVStorage, ScheduleKVWriteEntry } from "./kv-storage.ts"
import { scheduleErrorDiagnostics } from "../error-diagnostics.ts"

export const separateRunCheckpoint: unique symbol = Symbol("vitehub.schedule.separate-run-checkpoint")
export const scheduleRunStoreBatch: unique symbol = Symbol("vitehub.schedule.run-store-batch")

export interface ScheduleRunStoreBatch {
  failAttempts(
    attemptIds: readonly string[],
    patch: Partial<Pick<ScheduleRunAttemptRecord, "completedAt" | "error" | "status">> & { updatedAt: Date },
  ): Promise<void>
  startRun(
    run: ScheduleRunRecord,
    attempt: ScheduleRunAttemptRecord,
    options?: { oneShot?: boolean },
  ): Promise<{ attempt?: ScheduleRunAttemptRecord, created: boolean, run: ScheduleRunRecord }>
  finishRun(
    run: ScheduleRunRecord,
    attemptId: string,
    status: "completed" | "failed",
    extra: { error?: ScheduleRunError, response?: ScheduleRunRecord["response"] },
    now: Date,
  ): Promise<ScheduleRunRecord | undefined>
}

export interface KVScheduleStoreOptions {
  kvStore: Omit<ScheduleKVStorage, "get"> & {
    get(key: string): unknown
  }
  prefix?: string
  retention?: Duration
}

type KVWrite = ScheduleKVWriteEntry

export const DEFAULT_SCHEDULE_RETENTION = "30 days"

type StoredScheduleRunRecord = Omit<ScheduleRunRecord, "completedAt" | "createdAt" | "scheduledAt" | "startedAt" | "updatedAt"> & {
  completedAt?: string
  createdAt: string
  creationId?: string
  expiresAt?: number
  oneShot?: boolean
  scheduledAt: string
  startedAt?: string
  updatedAt: string
}

type StoredScheduleRunAttemptRecord = Omit<ScheduleRunAttemptRecord, "completedAt" | "createdAt" | "startedAt" | "updatedAt"> & {
  completedAt?: string
  createdAt: string
  expiresAt?: number
  startedAt: string
  updatedAt: string
}

interface NewestRun {
  id: string
  scheduledAt: number
}

function trimPrefix(prefix: string): string {
  return prefix.replace(/^\/+|\/+$/g, "")
}

/**
 * Decoded trailing segments of a listed key. Some KV stores, such as unstorage, list keys with `:` instead of `/`.
 * Encoded parts contain neither, so both separators are safe to split on.
 */
export function keySegments(key: string, count: number): string[] {
  return key.split(/[/:]/).slice(-count).map(decodeURIComponent)
}

export function joinKey(prefix: string, ...parts: string[]): string {
  const base = trimPrefix(prefix)
  const suffix = parts.map(encodeURIComponent).join("/")
  return base ? `${base}/${suffix}` : suffix
}

function scheduleRunKey(prefix: string, id: string): string {
  return joinKey(prefix, "schedule-runs", id)
}

function scheduleRunAttemptKey(prefix: string, id: string): string {
  return joinKey(prefix, "schedule-run-attempts", id)
}

const latestPossibleTime = 8_640_000_000_000_000n

function newestFirst(scheduledAt: number): string {
  return (latestPossibleTime - BigInt(scheduledAt)).toString().padStart(17, "0")
}

function shortHash(value: string): string {
  let left = 0x811C9DC5
  let right = 0x050C5D1F
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    left = Math.imul(left ^ code, 0x01000193)
    right = Math.imul(right ^ code, 0x01000193)
  }
  return `${(left >>> 0).toString(36).padStart(7, "0")}${(right >>> 0).toString(36).padStart(7, "0")}`
}

function runSource(id: string): string {
  return /^srun_([^_]+)_/.exec(id)?.[1] ?? "-"
}

function ttlUntil(expiresAt: number | undefined): ScheduleKVSetOptions | undefined {
  return expiresAt === undefined ? undefined : { ttl: Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000)) }
}

const keyLocks = new Map<string, Promise<void>>()

async function withKVKeyLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = keyLocks.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>(resolve => {
    release = resolve
  })
  const queued = previous.then(() => current, () => current)
  keyLocks.set(key, queued)

  await previous
  try {
    return await operation()
  }
  finally {
    release()
    if (keyLocks.get(key) === queued) {
      keyLocks.delete(key)
    }
  }
}

function withKVKeyLocks<T>(keys: readonly string[], operation: () => Promise<T>): Promise<T> {
  const unique = [...new Set(keys)].sort()
  const run = (index: number): Promise<T> =>
    index >= unique.length ? operation() : withKVKeyLock(unique[index]!, () => run(index + 1))
  return run(0)
}

function runStatus(status: ScheduleRunStatus): ScheduleRunStatus {
  const stored = String(status)
  return stored === "pending" ? "queued" : stored === "succeeded" ? "completed" : status
}

function attemptStatus(status: ScheduleRunAttemptStatus): ScheduleRunAttemptStatus {
  return String(status) === "succeeded" ? "completed" : status
}

function cloneScheduleRun(stored: (ScheduleRunRecord | StoredScheduleRunRecord) & { creationId?: string, expiresAt?: number, oneShot?: boolean }): ScheduleRunRecord {
  const { creationId: _creationId, expiresAt: _expiresAt, oneShot: _oneShot, ...record } = stored
  return {
    ...record,
    completedAt: record.completedAt ? new Date(record.completedAt) : undefined,
    createdAt: new Date(record.createdAt),
    error: record.error ? { ...record.error } : undefined,
    response: record.response ? structuredClone(record.response) : undefined,
    scheduledAt: new Date(record.scheduledAt),
    startedAt: record.startedAt ? new Date(record.startedAt) : undefined,
    status: runStatus(record.status),
    updatedAt: new Date(record.updatedAt),
  }
}

function cloneScheduleRunAttempt(stored: (ScheduleRunAttemptRecord | StoredScheduleRunAttemptRecord) & { expiresAt?: number }): ScheduleRunAttemptRecord {
  const { expiresAt: _expiresAt, ...record } = stored
  return {
    ...record,
    completedAt: record.completedAt ? new Date(record.completedAt) : undefined,
    createdAt: new Date(record.createdAt),
    error: record.error ? { ...record.error } : undefined,
    startedAt: new Date(record.startedAt),
    status: attemptStatus(record.status),
    updatedAt: new Date(record.updatedAt),
  }
}

function serializeScheduleRun(record: ScheduleRunRecord): StoredScheduleRunRecord {
  return {
    ...record,
    completedAt: record.completedAt?.toISOString(),
    createdAt: record.createdAt.toISOString(),
    error: record.error ? { ...record.error } : undefined,
    response: record.response ? structuredClone(record.response) : undefined,
    scheduledAt: record.scheduledAt.toISOString(),
    startedAt: record.startedAt?.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  }
}

function serializeScheduleRunAttempt(record: ScheduleRunAttemptRecord): StoredScheduleRunAttemptRecord {
  return {
    ...record,
    completedAt: record.completedAt?.toISOString(),
    createdAt: record.createdAt.toISOString(),
    error: record.error ? { ...record.error } : undefined,
    startedAt: record.startedAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  }
}

function createMemoryMapCrud<T extends { id: string, updatedAt: Date }>(
  map: Map<string, T>,
  clone: (value: T) => T,
  onDuplicate: (id: string) => Error,
) {
  return {
    create(record: T): T {
      if (map.has(record.id)) throw onDuplicate(record.id)
      const copy = clone(record)
      map.set(record.id, copy)
      return clone(copy)
    },
    get(id: string): T | undefined {
      const record = map.get(id)
      return record ? clone(record) : undefined
    },
    update(id: string, patch: Partial<T> & { updatedAt: Date }): T | undefined {
      const existing = map.get(id)
      if (!existing) return undefined
      const next = clone({ ...existing, ...patch, updatedAt: patch.updatedAt })
      map.set(id, next)
      return clone(next)
    },
  }
}

export function createMemoryScheduleRunStore(): ScheduleRunStore {
  const runs = new Map<string, ScheduleRunRecord>()
  const attempts = new Map<string, ScheduleRunAttemptRecord>()
  const runCrud = createMemoryMapCrud(runs, cloneScheduleRun, id => scheduleErrorDiagnostics.SCHEDULE_R0031({ message: `Schedule Run already exists: ${id}` }))
  const attemptCrud = createMemoryMapCrud(attempts, cloneScheduleRunAttempt, id => scheduleErrorDiagnostics.SCHEDULE_R0030({ message: `Schedule Run Attempt already exists: ${id}` }))

  return {
    createAttempt: attemptCrud.create,
    createRun: runCrud.create,
    getAttempt: attemptCrud.get,
    getRun: runCrud.get,
    listAttempts(runId) {
      const result: ScheduleRunAttemptRecord[] = []
      for (const attempt of attempts.values()) {
        if (attempt.runId === runId) result.push(cloneScheduleRunAttempt(attempt))
      }
      return result
    },
    listRuns: options => selectRuns([...runs.values()], options).map(cloneScheduleRun),
    updateAttempt: attemptCrud.update,
    updateRun: runCrud.update,
  }
}

function selectRuns(runs: ScheduleRunRecord[], options: ScheduleRunListOptions = {}): ScheduleRunRecord[] {
  const since = options.since?.getTime()
  const selected = runs.filter(run => (options.scheduleId === undefined || run.scheduleId === options.scheduleId)
    && (options.idPrefix === undefined || run.id.startsWith(options.idPrefix))
    && (since === undefined || run.scheduledAt.getTime() >= since))
  selected.sort((left, right) => right.scheduledAt.getTime() - left.scheduledAt.getTime())
  return options.limit === undefined ? selected : selected.slice(0, options.limit)
}

interface HistoryEntry {
  indexKey: string
  order: string
  orderKey: string
  scheduleSegment: string
}

interface HistoryIndexValue {
  id: string
}

interface ReadCache {
  ids: Map<string, Promise<string | undefined>>
  runs: Map<string, Promise<ScheduleRunRecord | undefined>>
}

function listedSegments(key: string, count: number): string[] | undefined {
  const segments = key.split(/[/:]/).slice(-count)
  return segments.length === count ? segments : undefined
}

function isFinished(run: { status: ScheduleRunRecord["status"] }): boolean {
  const status = runStatus(run.status)
  return status === "completed" || status === "failed"
}

async function mapInBatches<T, U>(items: readonly T[], map: (item: T) => Promise<U>): Promise<U[]> {
  const result: U[] = []
  for (let offset = 0; offset < items.length; offset += 16) {
    result.push(...await Promise.all(items.slice(offset, offset + 16).map(map)))
  }
  return result
}

export function createKVScheduleRunStore(options: KVScheduleStoreOptions): ScheduleRunStore {
  const prefix = options.prefix ?? "vitehub:schedule"
  const store = options.kvStore
  const atomicSetMany = Boolean(store.setMany && !(scheduleKVSetManyPartial in store))
  type KeyKind = {
    attempt: StoredScheduleRunAttemptRecord
    attemptIds: string[]
    history: HistoryIndexValue
    newest: NewestRun
    run: StoredScheduleRunRecord
  }
  const get = async <T>(key: string) => {
    // SAFETY: Each run store key identifies the record shape written by this module or the started Schedule store.
    return await store.get(key) as T | undefined | null
  }
  const readRawMany = async (keys: readonly string[]): Promise<readonly unknown[]> => {
    if (!keys.length) return []
    return store.getMany ? await store.getMany(keys) : await mapInBatches(keys, key => Promise.resolve(store.get(key)))
  }
  async function readMany<K extends keyof KeyKind>(_kind: K, keys: readonly string[]): Promise<readonly (KeyKind[K] | null | undefined)[]> {
    // SAFETY: The caller pairs each homogeneous key list with its KeyKind tag written by this store.
    return await readRawMany(keys) as readonly (KeyKind[K] | null | undefined)[]
  }
  async function readPair<A extends keyof KeyKind, B extends keyof KeyKind>(
    first: readonly [A, string],
    second: readonly [B, string],
  ): Promise<[KeyKind[A] | null | undefined, KeyKind[B] | null | undefined]> {
    const [a, b] = await readRawMany([first[1], second[1]])
    // SAFETY: Each tagged key resolves to the corresponding KeyKind record shape stored at that key.
    return [a, b] as [KeyKind[A] | null | undefined, KeyKind[B] | null | undefined]
  }
  async function readTriple<A extends keyof KeyKind, B extends keyof KeyKind, C extends keyof KeyKind>(
    first: readonly [A, string],
    second: readonly [B, string],
    third: readonly [C, string],
  ): Promise<[KeyKind[A] | null | undefined, KeyKind[B] | null | undefined, KeyKind[C] | null | undefined]> {
    const [a, b, c] = await readRawMany([first[1], second[1], third[1]])
    // SAFETY: All three tagged keys resolve to their matching KeyKind record shapes stored by this store.
    return [a, b, c] as [KeyKind[A] | null | undefined, KeyKind[B] | null | undefined, KeyKind[C] | null | undefined]
  }
  async function readQuad<A extends keyof KeyKind, B extends keyof KeyKind, C extends keyof KeyKind, D extends keyof KeyKind>(
    first: readonly [A, string],
    second: readonly [B, string],
    third: readonly [C, string],
    fourth: readonly [D, string],
  ): Promise<[KeyKind[A] | null | undefined, KeyKind[B] | null | undefined, KeyKind[C] | null | undefined, KeyKind[D] | null | undefined]> {
    const [a, b, c, d] = await readRawMany([first[1], second[1], third[1], fourth[1]])
    // SAFETY: All four tagged keys resolve to their matching KeyKind record shapes stored by this store.
    return [a, b, c, d] as [KeyKind[A] | null | undefined, KeyKind[B] | null | undefined, KeyKind[C] | null | undefined, KeyKind[D] | null | undefined]
  }
  async function writeMany(entries: readonly KVWrite[]) {
    if (!entries.length) return
    if (store.setMany) return await store.setMany(entries)
    for (let offset = 0; offset < entries.length; offset += 16) {
      const results = await Promise.allSettled(
        entries.slice(offset, offset + 16).map(async ([key, value, options]) => { await store.set(key, value, options) }),
      )
      const failed = results.find(result => result.status === "rejected")
      if (failed) throw failed.reason
    }
  }
  const retentionMs = parseDuration(options.retention ?? DEFAULT_SCHEDULE_RETENTION, "retention")
  const historyIndex = joinKey(prefix, "run-history-index")
  const attemptIndex = joinKey(prefix, "run-attempt-index")
  const newestRuns = joinKey(prefix, "newest-run")

  const runKey = (id: string) => scheduleRunKey(prefix, id)
  const attemptKey = (id: string) => scheduleRunAttemptKey(prefix, id)
  const historyKey = (run: { id: string, scheduleId: string, scheduledAt: Date | string }) =>
    joinKey(historyIndex, shortHash(run.scheduleId), newestFirst(new Date(run.scheduledAt).getTime()), shortHash(run.id))
  const runAttemptsKey = (runId: string) => joinKey(attemptIndex, shortHash(runId))
  const newestRunKey = (scheduleId: string, source: string) => joinKey(newestRuns, shortHash(scheduleId), source)
  const newestKeyFor = (run: { id: string, scheduleId: string }) => newestRunKey(run.scheduleId, runSource(run.id))

  async function listAttemptIds(runId: string): Promise<string[]> {
    return await get<string[]>(runAttemptsKey(runId)) ?? []
  }

  async function withExpiringRunWrites<T>(
    run: StoredScheduleRunRecord,
    expiresAt: number,
    writeOptions: { attemptIds?: string[], lockedAttemptId?: string, updatedAttempt?: StoredScheduleRunAttemptRecord },
    onWrites: (writes: KVWrite[]) => Promise<T>,
  ): Promise<T> {
    const ids = writeOptions.attemptIds ?? await listAttemptIds(run.id)
    const lockedId = writeOptions.lockedAttemptId
    const otherIds = lockedId ? ids.filter(id => id !== lockedId) : ids
    return await withKVKeyLocks(otherIds.map(attemptKey), async () => {
      const ttl = ttlUntil(expiresAt)
      const writes: KVWrite[] = []
      if (writeOptions.updatedAttempt) {
        writes.push([attemptKey(writeOptions.updatedAttempt.id), { ...writeOptions.updatedAttempt, expiresAt }, ttl])
      }
      if (otherIds.length) {
        const attempts = await readMany("attempt", otherIds.map(attemptKey))
        for (let index = 0; index < otherIds.length; index++) {
          const attempt = attempts[index]
          if (attempt?.runId === run.id) {
            writes.push([attemptKey(otherIds[index]!), { ...attempt, expiresAt }, ttl])
          }
        }
      }
      if (ids.length) writes.push([runAttemptsKey(run.id), ids, ttl])
      writes.push([historyKey(run), { id: run.id }, ttl])
      writes.push([runKey(run.id), { ...run, expiresAt }, ttl])
      return await onWrites(writes)
    })
  }

  async function writeExpiringRun(run: StoredScheduleRunRecord, expiresAt: number) {
    await withExpiringRunWrites(run, expiresAt, {}, writes => writeMany(writes))
  }

  async function restoreRetirement(retirement: KVWrite[], error: unknown): Promise<never> {
    const restored = await Promise.allSettled(retirement.map(async ([key, value]) => {
      if (value && typeof value === "object" && "expiresAt" in value) {
        const { expiresAt: _expiresAt, ...original } = value
        await store.set(key, original)
      }
      else {
        await store.set(key, value)
      }
    }))
    const failed = restored.find(result => result.status === "rejected")
    if (failed) throw new AggregateError([error, failed.reason], "Could not restore the previous schedule run")
    throw error
  }

  async function reserveRun(key: string, run: StoredScheduleRunRecord, creationId: string, ttl?: ScheduleKVSetOptions) {
    try {
      return await store.setIfAbsent!(key, { ...run, creationId }, ttl)
    }
    catch (error) {
      const saved = await get<StoredScheduleRunRecord>(key)
      if (saved?.creationId !== creationId) throw error
      return true
    }
  }

  async function publishRun(writes: KVWrite[], retirement: KVWrite[], checkpoint?: KVWrite) {
    if (atomicSetMany) {
      const entries = [...writes, ...retirement]
      if (checkpoint) entries.push(checkpoint)
      try {
        await store.setMany!(entries)
      }
      catch (error) {
        await restoreRetirement(retirement, error)
      }
      return
    }
    await writeMany(writes)
    try {
      await writeMany(retirement)
      if (checkpoint) await store.set(checkpoint[0], checkpoint[1], checkpoint[2])
    }
    catch (error) {
      await restoreRetirement(retirement, error)
    }
  }

  async function withRetireRunWrites<T extends { created: boolean } | void>(id: string, onWrites: (writes: KVWrite[]) => Promise<T>): Promise<T> {
    return await withKVKeyLock(runKey(id), async () => {
      const [stored, ids] = await readPair(["run", runKey(id)], ["attemptIds", runAttemptsKey(id)])
      if (!stored || stored.expiresAt !== undefined) return await onWrites([])
      if (!isFinished(stored)) {
        const result = await onWrites([])
        if (result && !result.created) return result
        try {
          const latest = await get<StoredScheduleRunRecord>(runKey(id))
          if (latest && isFinished(latest) && latest.expiresAt === undefined) {
            await writeExpiringRun(latest, Date.now() + retentionMs)
          }
        }
        catch (error) {
          logFailure({ field: "schedule", fields: { op: "retire", id }, message: "Could not retire the previous schedule run", error }, () => console.error("[vitehub:schedule]", error))
        }
        return result
      }
      return await withExpiringRunWrites(stored, Date.now() + retentionMs, { attemptIds: ids ?? [] }, onWrites)
    })
  }

  async function readHistory(scheduleId?: string): Promise<HistoryEntry[]> {
    const base = scheduleId === undefined ? `${historyIndex}/` : `${joinKey(historyIndex, shortHash(scheduleId))}/`
    const entries: HistoryEntry[] = []
    for (const key of await store.keys(base)) {
      const [scheduleSegment, order, runSegment] = listedSegments(key, 3) ?? []
      if (scheduleSegment !== undefined && order !== undefined && runSegment !== undefined) {
        entries.push({ indexKey: key, order, orderKey: `${order}/${runSegment}`, scheduleSegment })
      }
    }
    return entries.sort((left, right) => left.orderKey < right.orderKey ? -1 : left.orderKey > right.orderKey ? 1 : 0)
  }

  function cached<T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>): Promise<T> {
    let value = cache.get(key)
    if (!value) {
      value = read()
      cache.set(key, value)
    }
    return value
  }

  async function prefetchSlice(slice: readonly HistoryEntry[], options: ScheduleRunListOptions, cache: ReadCache) {
    if (!store.getMany) return
    const missingIndexKeys: string[] = []
    const seenIndexKeys = new Set<string>()
    for (const entry of slice) {
      if (!cache.ids.has(entry.indexKey) && !seenIndexKeys.has(entry.indexKey)) {
        seenIndexKeys.add(entry.indexKey)
        missingIndexKeys.push(entry.indexKey)
      }
    }
    if (missingIndexKeys.length) {
      const values = await readMany("history", missingIndexKeys)
      for (let index = 0; index < missingIndexKeys.length; index++) {
        cache.ids.set(missingIndexKeys[index]!, Promise.resolve(values[index]?.id))
      }
    }
    const resolvedIds = await Promise.all(slice.map(entry => cache.ids.get(entry.indexKey)))
    const missingRunIds = [...new Set(resolvedIds.filter((id): id is string =>
      id !== undefined && (options.idPrefix === undefined || id.startsWith(options.idPrefix)) && !cache.runs.has(id)))]
    if (missingRunIds.length) {
      const storedRuns = await readMany("run", missingRunIds.map(runKey))
      for (let index = 0; index < missingRunIds.length; index++) {
        const stored = storedRuns[index]
        cache.runs.set(missingRunIds[index]!, Promise.resolve(stored ? cloneScheduleRun(stored) : undefined))
      }
    }
  }

  async function readEntry(entry: HistoryEntry, options: ScheduleRunListOptions, cache: ReadCache) {
    const id = await cached(cache.ids, entry.indexKey, async () => (await get<HistoryIndexValue>(entry.indexKey))?.id)
    if (id === undefined || (options.idPrefix !== undefined && !id.startsWith(options.idPrefix))) return
    const run = await cached(cache.runs, id, async () => {
      const stored = await get<StoredScheduleRunRecord>(runKey(id))
      return stored ? cloneScheduleRun(stored) : undefined
    })
    if (run && (options.scheduleId === undefined || run.scheduleId === options.scheduleId)) return run
  }

  function matchingHistory(history: readonly HistoryEntry[], options: ScheduleRunListOptions): HistoryEntry[] {
    const scheduleSegment = options.scheduleId === undefined ? undefined : shortHash(options.scheduleId)
    const maxOrder = options.since === undefined ? undefined : newestFirst(options.since.getTime())
    return history.filter(entry =>
      (scheduleSegment === undefined || entry.scheduleSegment === scheduleSegment)
      && (maxOrder === undefined || entry.order <= maxOrder))
  }

  async function prefetchBatchSlices(
    queries: readonly ScheduleRunListOptions[],
    matches: readonly HistoryEntry[][],
    cache: ReadCache,
  ) {
    if (!store.getMany) return
    const indexPrefixes = new Map<string, Set<string | undefined>>()
    const missingIndexKeys: string[] = []
    for (let queryIndex = 0; queryIndex < queries.length; queryIndex++) {
      const query = queries[queryIndex]!
      if (query.limit === 0) continue
      const size = query.limit === undefined ? 100 : Math.min(100, query.limit)
      for (const entry of matches[queryIndex]!.slice(0, size)) {
        let prefixes = indexPrefixes.get(entry.indexKey)
        if (!prefixes) {
          prefixes = new Set()
          indexPrefixes.set(entry.indexKey, prefixes)
          if (!cache.ids.has(entry.indexKey)) missingIndexKeys.push(entry.indexKey)
        }
        prefixes.add(query.idPrefix)
      }
    }
    for (let offset = 0; offset < missingIndexKeys.length; offset += 100) {
      const chunk = missingIndexKeys.slice(offset, offset + 100)
      const values = await readMany("history", chunk)
      for (let index = 0; index < chunk.length; index++) {
        cache.ids.set(chunk[index]!, Promise.resolve(values[index]?.id))
      }
    }
    const missingRunIds: string[] = []
    const seenRunIds = new Set<string>()
    for (const [indexKey, prefixes] of indexPrefixes) {
      const id = await cache.ids.get(indexKey)
      if (id === undefined || cache.runs.has(id) || seenRunIds.has(id)) continue
      let needed = false
      for (const idPrefix of prefixes) {
        if (idPrefix === undefined || id.startsWith(idPrefix)) {
          needed = true
          break
        }
      }
      if (!needed) continue
      seenRunIds.add(id)
      missingRunIds.push(id)
    }
    for (let offset = 0; offset < missingRunIds.length; offset += 100) {
      const chunk = missingRunIds.slice(offset, offset + 100)
      const storedRuns = await readMany("run", chunk.map(runKey))
      for (let index = 0; index < chunk.length; index++) {
        const stored = storedRuns[index]
        cache.runs.set(chunk[index]!, Promise.resolve(stored ? cloneScheduleRun(stored) : undefined))
      }
    }
  }

  async function listRuns(options: ScheduleRunListOptions, matching: readonly HistoryEntry[], cache: ReadCache) {
    const pageSize = store.getMany ? 100 : 16
    const runs: ScheduleRunRecord[] = []
    let offset = 0
    while (offset < matching.length && (options.limit === undefined || runs.length < options.limit)) {
      const size = Math.min(pageSize, options.limit === undefined ? pageSize : options.limit - runs.length)
      const slice = matching.slice(offset, offset + size)
      await prefetchSlice(slice, options, cache)
      const batch = await Promise.all(slice.map(entry => readEntry(entry, options, cache)))
      offset += size
      runs.push(...batch.filter(run => run !== undefined))
    }
    runs.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    return selectRuns(runs, options).map(cloneScheduleRun)
  }

  const batch: ScheduleRunStoreBatch = {
    async failAttempts(attemptIds, patch) {
      if (!attemptIds.length) return
      const uniqueIds = [...new Set(attemptIds)]
      const keys = uniqueIds.map(attemptKey)
      await withKVKeyLocks(keys, async () => {
        const existing = await readMany("attempt", keys)
        const writes: KVWrite[] = []
        for (let index = 0; index < uniqueIds.length; index++) {
          const stored = existing[index]
          if (!stored) continue
          const next = cloneScheduleRunAttempt({ ...cloneScheduleRunAttempt(stored), ...patch, updatedAt: patch.updatedAt })
          const { expiresAt } = stored
          writes.push([
            keys[index]!,
            { ...serializeScheduleRunAttempt(next), ...(expiresAt === undefined ? {} : { expiresAt }) },
            ttlUntil(expiresAt),
          ])
        }
        await writeMany(writes)
      })
    },
    async startRun(run, attempt, runOptions) {
      const oneShot = runOptions?.oneShot
      const key = runKey(run.id)
      const attKey = attemptKey(attempt.id)
      const newestKey = newestKeyFor(run)
      return await withKVKeyLock(newestKey, () => withKVKeyLock(key, () => withKVKeyLock(attKey, async () => {
        let existing: StoredScheduleRunRecord | null | undefined
        let previous: NewestRun | null | undefined
        if (oneShot) {
          existing = await get<StoredScheduleRunRecord>(key)
        }
        else {
          [existing, previous] = await readPair(["run", key], ["newest", newestKey])
        }
        if (existing != null) {
          return { created: false, run: cloneScheduleRun(existing) }
        }
        const isNewest = !oneShot && (!previous || previous.id === run.id || run.scheduledAt.getTime() >= previous.scheduledAt)
        const indexKey = historyKey(run)
        const attemptsIdxKey = runAttemptsKey(run.id)
        const storedRun = { ...serializeScheduleRun(run), ...(oneShot ? { oneShot } : {}) }
        const storedAttempt = serializeScheduleRunAttempt(attempt)
        const writes: KVWrite[] = [[indexKey, { id: run.id }]]
        if (!store.setIfAbsent) writes.push([key, storedRun])
        writes.push([attKey, storedAttempt], [attemptsIdxKey, [attempt.id]])
        const commit = async (extraWrites: KVWrite[]): ReturnType<ScheduleRunStoreBatch["startRun"]> => {
          if (store.setIfAbsent) {
            if (!await reserveRun(key, storedRun, attempt.id)) {
              const winner = await get<StoredScheduleRunRecord>(key)
              if (winner) return { created: false, run: cloneScheduleRun(winner) }
              throw scheduleErrorDiagnostics.SCHEDULE_R0033({ message: `Schedule Run already exists: ${run.id}` })
            }
          }
          try {
            await publishRun(writes, extraWrites, isNewest
              ? [newestKey, { id: run.id, scheduledAt: run.scheduledAt.getTime() } satisfies NewestRun]
              : undefined)
          }
          catch (error) {
            await Promise.allSettled([store.delete(indexKey), store.delete(key), store.delete(attKey), store.delete(attemptsIdxKey)])
            throw error
          }
          return { attempt: cloneScheduleRunAttempt(attempt), created: true, run: cloneScheduleRun(run) }
        }
        return isNewest && previous && previous.id !== run.id
          ? await withRetireRunWrites(previous.id, commit)
          : await commit([])
      })))
    },
    async finishRun(run, attemptId, status, extra, now) {
      const key = runKey(run.id)
      const attKey = attemptKey(attemptId)
      const newestKey = newestKeyFor(run)
      return await withKVKeyLock(key, () => withKVKeyLock(attKey, async () => {
        const [existingRun, existingAttempt, newest, loadedIds] = store.getMany
          ? await readQuad(["run", key], ["attempt", attKey], ["newest", newestKey], ["attemptIds", runAttemptsKey(run.id)])
          : [...await readTriple(["run", key], ["attempt", attKey], ["newest", newestKey]), undefined]
        if (!existingRun) return undefined
        const nextRun = cloneScheduleRun({ ...cloneScheduleRun(existingRun), completedAt: now, ...extra, status, updatedAt: now })
        const nextAttempt = existingAttempt
          ? cloneScheduleRunAttempt({ ...cloneScheduleRunAttempt(existingAttempt), completedAt: now, ...(extra.error ? { error: extra.error } : {}), status, updatedAt: now })
          : undefined
        const { expiresAt, oneShot } = existingRun
        const storedRun = { ...serializeScheduleRun(nextRun), ...(oneShot ? { oneShot } : {}), ...(expiresAt === undefined ? {} : { expiresAt }) }
        async function writeRunLast(writes: KVWrite[]) {
          if (atomicSetMany) {
            await writeMany(writes)
            return
          }
          const terminal = writes.pop()!
          await writeMany(writes)
          await store.set(...terminal)
        }
        if (expiresAt === undefined && isFinished(nextRun) && !isFinished(existingRun) && (oneShot || (newest && newest.id !== run.id))) {
          await withExpiringRunWrites(
            storedRun,
            Date.now() + retentionMs,
            {
              ...(store.getMany ? { attemptIds: loadedIds ?? [] } : {}),
              lockedAttemptId: attemptId,
              ...(nextAttempt ? { updatedAttempt: serializeScheduleRunAttempt(nextAttempt) } : {}),
            },
            writeRunLast,
          )
          return cloneScheduleRun(nextRun)
        }
        const writes: KVWrite[] = []
        if (nextAttempt && existingAttempt) {
          const attemptExpiresAt = existingAttempt.expiresAt
          writes.push([
            attKey,
            { ...serializeScheduleRunAttempt(nextAttempt), ...(attemptExpiresAt === undefined ? {} : { expiresAt: attemptExpiresAt }) },
            ttlUntil(attemptExpiresAt),
          ])
        }
        writes.push([key, storedRun, ttlUntil(expiresAt)])
        await writeRunLast(writes)
        return cloneScheduleRun(nextRun)
      }))
    },
  }

  const runStore: ScheduleRunStore = {
    async createAttempt(attempt) {
      const key = attemptKey(attempt.id)
      const indexKey = runAttemptsKey(attempt.runId)
      return await withKVKeyLock(runKey(attempt.runId), () => withKVKeyLock(key, async () => {
        let run: StoredScheduleRunRecord | null | undefined
        let ids: string[]
        if (store.getMany) {
          const [existing, loadedRun, loadedIds] = await readTriple(["attempt", key], ["run", runKey(attempt.runId)], ["attemptIds", indexKey])
          if (existing != null) {
            throw scheduleErrorDiagnostics.SCHEDULE_R0032({ message: `Schedule Run Attempt already exists: ${attempt.id}` })
          }
          run = loadedRun
          ids = loadedIds ?? []
        }
        else {
          if (await store.has(key)) {
            throw scheduleErrorDiagnostics.SCHEDULE_R0032({ message: `Schedule Run Attempt already exists: ${attempt.id}` })
          }
          const [loadedRun, loadedIds] = await Promise.all([get<StoredScheduleRunRecord>(runKey(attempt.runId)), listAttemptIds(attempt.runId)])
          run = loadedRun
          ids = loadedIds
        }
        const expiresAt = run ? run.expiresAt : Date.now() + retentionMs
        try {
          const ttl = ttlUntil(expiresAt)
          await writeMany([
            [key, { ...serializeScheduleRunAttempt(attempt), ...(expiresAt === undefined ? {} : { expiresAt }) }, ttl],
            [indexKey, [...new Set([...ids, attempt.id])], ttl],
          ])
        }
        catch (error) {
          await Promise.allSettled([ids.length ? store.set(indexKey, ids, ttlUntil(expiresAt)) : store.delete(indexKey), store.delete(key)])
          throw error
        }
        return cloneScheduleRunAttempt(attempt)
      }))
    },
    async createRun(run, runOptions) {
      const oneShot = runOptions?.oneShot
      const key = runKey(run.id)
      const newestKey = newestKeyFor(run)
      return await withKVKeyLock(newestKey, () => withKVKeyLock(key, async () => {
        let previous: NewestRun | null | undefined
        if (store.getMany && !oneShot) {
          const [existing, loadedPrevious] = await readPair(["run", key], ["newest", newestKey])
          if (existing != null) {
            throw scheduleErrorDiagnostics.SCHEDULE_R0033({ message: `Schedule Run already exists: ${run.id}` })
          }
          previous = loadedPrevious
        }
        else {
          if (await store.has(key)) {
            throw scheduleErrorDiagnostics.SCHEDULE_R0033({ message: `Schedule Run already exists: ${run.id}` })
          }
          previous = oneShot ? undefined : await get<NewestRun>(newestKey)
        }
        const isNewest = !oneShot && (!previous || previous.id === run.id || run.scheduledAt.getTime() >= previous.scheduledAt)
        const expiresAt = !isNewest && isFinished(run) ? Date.now() + retentionMs : undefined
        const indexKey = historyKey(run)
        const ttl = ttlUntil(expiresAt)
        const stored = { ...serializeScheduleRun(run), ...(oneShot ? { oneShot } : {}), ...(expiresAt === undefined ? {} : { expiresAt }) }
        const writes: KVWrite[] = [[indexKey, { id: run.id }, ttl]]
        if (!store.setIfAbsent) writes.push([key, stored, ttl])
        const commit = async (extraWrites: KVWrite[]) => {
          if (store.setIfAbsent) {
            if (!await reserveRun(key, stored, randomId(), ttl)) {
              throw scheduleErrorDiagnostics.SCHEDULE_R0033({ message: `Schedule Run already exists: ${run.id}` })
            }
          }
          try {
            await publishRun(writes, extraWrites, isNewest
              ? [newestKey, { id: run.id, scheduledAt: run.scheduledAt.getTime() } satisfies NewestRun]
              : undefined)
          }
          catch (error) {
            await Promise.allSettled([store.delete(indexKey), store.delete(key)])
            throw error
          }
        }
        if (isNewest && previous && previous.id !== run.id) {
          await withRetireRunWrites(previous.id, commit)
        }
        else {
          await commit([])
        }
        return cloneScheduleRun(run)
      }))
    },
    async getAttempt(id) {
      const attempt = await get<StoredScheduleRunAttemptRecord>(attemptKey(id))
      return attempt ? cloneScheduleRunAttempt(attempt) : undefined
    },
    async getRun(id) {
      const run = await get<StoredScheduleRunRecord>(runKey(id))
      return run ? cloneScheduleRun(run) : undefined
    },
    ...(store.getMany && { async getRuns(ids: readonly string[]) {
      // SAFETY: Each run key holds only a serialized Schedule Run or a missing value.
      const runs = await store.getMany!(ids.map(runKey)) as readonly (StoredScheduleRunRecord | null | undefined)[]
      return runs.map(run => run ? cloneScheduleRun(run) : undefined)
    } }),
    async listAttempts(runId) {
      const ids = await listAttemptIds(runId)
      if (!ids.length) return []
      if (store.getMany) {
        const attempts = await readMany("attempt", ids.map(attemptKey))
        return attempts.flatMap(attempt => attempt?.runId === runId ? [cloneScheduleRunAttempt(attempt)] : [])
      }
      const attempts = await mapInBatches(ids, async (id) => {
        const attempt = await get<StoredScheduleRunAttemptRecord>(attemptKey(id))
        if (attempt?.runId === runId) return cloneScheduleRunAttempt(attempt)
      })
      return attempts.filter(attempt => attempt !== undefined)
    },
    async listRuns(options = {}) {
      if (options.scheduleId !== undefined && options.idPrefix === "srun_static_" && options.limit === 1) {
        const newest = await get<NewestRun>(newestRunKey(options.scheduleId, "static"))
        const run = newest && await get<StoredScheduleRunRecord>(runKey(newest.id))
        return run ? selectRuns([cloneScheduleRun(run)], options) : []
      }
      return listRuns(options, matchingHistory(await readHistory(options.scheduleId), options), { ids: new Map(), runs: new Map() })
    },
    async listRunsBatch(options) {
      if (!options.length) return []
      const results: ScheduleRunRecord[][] = Array.from({ length: options.length }, () => [])
      const fastIndices: number[] = []
      const slowIndices: number[] = []
      for (let index = 0; index < options.length; index++) {
        const query = options[index]!
        if (query.scheduleId !== undefined && query.idPrefix === "srun_static_" && query.limit === 1) fastIndices.push(index)
        else slowIndices.push(index)
      }
      const cache: ReadCache = { ids: new Map(), runs: new Map() }
      if (fastIndices.length > 0) {
        const uniqueScheduleIds = [...new Set(fastIndices.map(index => options[index]!.scheduleId!))]
        const newestValues: Array<NewestRun | null | undefined> = []
        for (let offset = 0; offset < uniqueScheduleIds.length; offset += 100) {
          newestValues.push(...await readMany("newest", uniqueScheduleIds.slice(offset, offset + 100).map(id => newestRunKey(id, "static"))))
        }
        const newestIdBySchedule = new Map<string, string>()
        const uniqueRunIds: string[] = []
        const seenRunIds = new Set<string>()
        for (let index = 0; index < uniqueScheduleIds.length; index++) {
          const newest = newestValues[index]
          if (!newest) continue
          newestIdBySchedule.set(uniqueScheduleIds[index]!, newest.id)
          if (!seenRunIds.has(newest.id)) {
            seenRunIds.add(newest.id)
            uniqueRunIds.push(newest.id)
          }
        }
        const runById = new Map<string, ScheduleRunRecord | undefined>()
        for (let offset = 0; offset < uniqueRunIds.length; offset += 100) {
          const chunk = uniqueRunIds.slice(offset, offset + 100)
          const storedRuns = await readMany("run", chunk.map(runKey))
          for (let index = 0; index < chunk.length; index++) {
            const stored = storedRuns[index]
            const cloned = stored ? cloneScheduleRun(stored) : undefined
            runById.set(chunk[index]!, cloned)
            cache.runs.set(chunk[index]!, Promise.resolve(cloned))
          }
        }
        for (const index of fastIndices) {
          const query = options[index]!
          const newestId = newestIdBySchedule.get(query.scheduleId!)
          const run = newestId === undefined ? undefined : runById.get(newestId)
          results[index] = run ? selectRuns([cloneScheduleRun(run)], query) : []
        }
      }
      if (!slowIndices.length) return results
      const slowQueries = slowIndices.map(index => options[index]!)
      const history = await readHistory()
      const matches = slowQueries.map(query => matchingHistory(history, query))
      if (store.getMany && slowQueries.length > 1) await prefetchBatchSlices(slowQueries, matches, cache)
      for (let index = 0; index < slowIndices.length; index++) {
        results[slowIndices[index]!] = await listRuns(slowQueries[index]!, matches[index]!, cache)
      }
      return results
    },
    async updateAttempt(id, patch) {
      const key = attemptKey(id)
      return await withKVKeyLock(key, async () => {
        const existing = await get<StoredScheduleRunAttemptRecord>(key)
        if (!existing) return undefined
        const next = cloneScheduleRunAttempt({ ...cloneScheduleRunAttempt(existing), ...patch, updatedAt: patch.updatedAt })
        const { expiresAt } = existing
        await store.set(key, { ...serializeScheduleRunAttempt(next), ...(expiresAt === undefined ? {} : { expiresAt }) }, ttlUntil(expiresAt))
        return cloneScheduleRunAttempt(next)
      })
    },
    async updateRun(id, patch) {
      const key = runKey(id)
      return await withKVKeyLock(key, async () => {
        const existing = await get<StoredScheduleRunRecord>(key)
        if (!existing) return undefined
        const next = cloneScheduleRun({ ...cloneScheduleRun(existing), ...patch, updatedAt: patch.updatedAt })
        const { expiresAt, oneShot } = existing
        const stored = { ...serializeScheduleRun(next), ...(oneShot ? { oneShot } : {}), ...(expiresAt === undefined ? {} : { expiresAt }) }
        if (expiresAt === undefined && isFinished(next) && !isFinished(existing)) {
          if (oneShot) {
            await writeExpiringRun(stored, Date.now() + retentionMs)
            return cloneScheduleRun(next)
          }
          const [newest, ids] = await readPair(["newest", newestKeyFor(existing)], ["attemptIds", runAttemptsKey(id)])
          if (newest && newest.id !== id) {
            await withExpiringRunWrites(stored, Date.now() + retentionMs, { attemptIds: ids ?? [] }, writes => writeMany(writes))
            return cloneScheduleRun(next)
          }
        }
        await store.set(key, stored, ttlUntil(expiresAt))
        return cloneScheduleRun(next)
      })
    },
  }
  if (!atomicSetMany || store.setIfAbsent) Object.assign(runStore, { [separateRunCheckpoint]: true })
  Object.defineProperty(runStore, scheduleRunStoreBatch, { value: batch })
  return runStore
}

import { parseDuration } from "@vite-hub/runtime"

import type { Duration } from "@vite-hub/runtime"
import type { ScheduleRunAttemptRecord, ScheduleRunRecord, ScheduleRunAttemptStatus, ScheduleRunListOptions, ScheduleRunStatus, ScheduleRunStore } from "../types.ts"
import type { ScheduleKVStorage, ScheduleKVSetOptions } from "./kv-storage.ts"
import { scheduleErrorDiagnostics } from "../error-diagnostics.ts"

export interface KVScheduleStoreOptions {
  kvStore: Omit<ScheduleKVStorage, "get"> & {
    get(key: string): unknown
    setMany?(entries: readonly KVWrite[]): Promise<void>
  }
  prefix?: string
  retention?: Duration
}

type KVWrite = readonly [key: string, value: unknown, options?: ScheduleKVSetOptions]

export const DEFAULT_SCHEDULE_RETENTION = "30 days"

type StoredScheduleRunRecord = Omit<ScheduleRunRecord, "completedAt" | "createdAt" | "scheduledAt" | "startedAt" | "updatedAt"> & {
  completedAt?: string
  createdAt: string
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

function scheduleRunBase(prefix: string): string {
  return `${joinKey(prefix, "schedule-runs")}/`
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

function runStatus(status: ScheduleRunStatus): ScheduleRunStatus {
  const stored = String(status)
  return stored === "pending" ? "queued" : stored === "succeeded" ? "completed" : status
}

function attemptStatus(status: ScheduleRunAttemptStatus): ScheduleRunAttemptStatus {
  return String(status) === "succeeded" ? "completed" : status
}

function cloneScheduleRun(stored: (ScheduleRunRecord | StoredScheduleRunRecord) & { expiresAt?: number, oneShot?: boolean }): ScheduleRunRecord {
  const { expiresAt: _expiresAt, oneShot: _oneShot, ...record } = stored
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

export function createMemoryScheduleRunStore(): ScheduleRunStore {
  const runs = new Map<string, ScheduleRunRecord>()
  const attempts = new Map<string, ScheduleRunAttemptRecord>()

  return {
    createAttempt(attempt) {
      if (attempts.has(attempt.id)) {
        throw scheduleErrorDiagnostics.SCHEDULE_R0030({ message: `Schedule Run Attempt already exists: ${attempt.id}` })
      }
      attempts.set(attempt.id, cloneScheduleRunAttempt(attempt))
      return cloneScheduleRunAttempt(attempt)
    },
    createRun(run) {
      if (runs.has(run.id)) {
        throw scheduleErrorDiagnostics.SCHEDULE_R0031({ message: `Schedule Run already exists: ${run.id}` })
      }
      runs.set(run.id, cloneScheduleRun(run))
      return cloneScheduleRun(run)
    },
    getAttempt(id) {
      const attempt = attempts.get(id)
      return attempt ? cloneScheduleRunAttempt(attempt) : undefined
    },
    getRun(id) {
      const run = runs.get(id)
      return run ? cloneScheduleRun(run) : undefined
    },
    listAttempts(runId) {
      return [...attempts.values()]
        .filter(attempt => attempt.runId === runId)
        .map(cloneScheduleRunAttempt)
    },
    listRuns(options) {
      return selectRuns([...runs.values()], options).map(cloneScheduleRun)
    },
    updateAttempt(id, patch) {
      const existing = attempts.get(id)
      if (!existing) {
        return undefined
      }
      const next = cloneScheduleRunAttempt({
        ...existing,
        ...patch,
        updatedAt: patch.updatedAt,
      })
      attempts.set(id, next)
      return cloneScheduleRunAttempt(next)
    },
    updateRun(id, patch) {
      const existing = runs.get(id)
      if (!existing) {
        return undefined
      }
      const next = cloneScheduleRun({
        ...existing,
        ...patch,
        updatedAt: patch.updatedAt,
      })
      runs.set(id, next)
      return cloneScheduleRun(next)
    },
  }
}

function selectRuns(runs: ScheduleRunRecord[], options: ScheduleRunListOptions = {}): ScheduleRunRecord[] {
  const selected = runs.filter(run => (options.scheduleId === undefined || run.scheduleId === options.scheduleId)
    && (options.idPrefix === undefined || run.id.startsWith(options.idPrefix)))
  selected.sort((left, right) => right.scheduledAt.getTime() - left.scheduledAt.getTime())
  return options.limit === undefined ? selected : selected.slice(0, options.limit)
}

interface HistoryEntry {
  indexKey: string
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
  const get = async <T>(key: string) => {
    // SAFETY: Each run store key identifies the record shape written by this module or the started Schedule store.
    return await store.get(key) as T | undefined | null
  }
  async function writeMany(entries: readonly KVWrite[]) {
    if (store.setMany) return await store.setMany(entries)
    for (const [key, value, options] of entries) await store.set(key, value, options)
  }
  const retentionMs = parseDuration(options.retention ?? DEFAULT_SCHEDULE_RETENTION, "retention")
  const historyIndex = joinKey(prefix, "run-history-index")
  const attemptIndex = joinKey(prefix, "run-attempt-index")
  const newestRuns = joinKey(prefix, "newest-run")
  const upgradeKey = joinKey(prefix, "indexes-v3")
  let indexesReady = false

  const runKey = (id: string) => scheduleRunKey(prefix, id)
  const attemptKey = (id: string) => scheduleRunAttemptKey(prefix, id)
  const historyKey = (run: { id: string, scheduleId: string, scheduledAt: Date | string }) =>
    joinKey(historyIndex, shortHash(run.scheduleId), newestFirst(new Date(run.scheduledAt).getTime()), shortHash(run.id))
  const writeHistory = (run: { id: string, scheduleId: string, scheduledAt: Date | string }, expiresAt: number | undefined) =>
    store.set<HistoryIndexValue>(historyKey(run), { id: run.id }, ttlUntil(expiresAt))
  const runAttemptsKey = (runId: string) => joinKey(attemptIndex, shortHash(runId))
  const newestRunKey = (scheduleId: string, source: string) => joinKey(newestRuns, shortHash(scheduleId), source)
  const newestKeyFor = (run: { id: string, scheduleId: string }) => newestRunKey(run.scheduleId, runSource(run.id))

  async function listAttemptIds(runId: string): Promise<string[]> {
    return await get<string[]>(runAttemptsKey(runId)) ?? []
  }

  async function expireAttempt(runId: string, id: string, expiresAt: number) {
    await withKVKeyLock(attemptKey(id), async () => {
      const attempt = await get<StoredScheduleRunAttemptRecord>(attemptKey(id))
      if (attempt?.runId !== runId) return
      await store.set(attemptKey(id), { ...attempt, expiresAt }, ttlUntil(expiresAt))
    })
  }

  async function writeExpiringRun(run: StoredScheduleRunRecord, expiresAt: number) {
    const ids = await listAttemptIds(run.id)
    for (const id of ids) await expireAttempt(run.id, id, expiresAt)
    const ttl = ttlUntil(expiresAt)
    await writeMany([
      ...(ids.length ? [[runAttemptsKey(run.id), ids, ttl] as const] : []),
      [historyKey(run), { id: run.id }, ttl],
      [runKey(run.id), { ...run, expiresAt }, ttl],
    ])
  }

  async function retireRun(id: string) {
    await withKVKeyLock(runKey(id), async () => {
      const stored = await get<StoredScheduleRunRecord>(runKey(id))
      if (!stored || !isFinished(stored) || stored.expiresAt !== undefined) return
      await writeExpiringRun(stored, Date.now() + retentionMs)
    })
  }

  async function upgradeIndexes() {
    const runs = (await mapInBatches(await store.keys(scheduleRunBase(prefix)), async key => get<StoredScheduleRunRecord>(key)))
      .filter((run): run is StoredScheduleRunRecord => typeof run?.id === "string" && typeof run.scheduleId === "string")
    const newest = new Map<string, NewestRun>()
    for (const run of runs) {
      if (runSource(run.id) === "started" && run.scheduleId.startsWith("sched_")) {
        const schedule = await get<{ at?: string }>(joinKey(prefix, "started-schedules", run.scheduleId))
        if (!schedule || schedule.at !== undefined) run.oneShot = true
      }
      if (run.oneShot) continue
      const key = newestKeyFor(run)
      const scheduledAt = new Date(run.scheduledAt).getTime()
      if (run.expiresAt === undefined && scheduledAt >= (newest.get(key)?.scheduledAt ?? -Infinity)) newest.set(key, { id: run.id, scheduledAt })
    }
    const attempts = (await mapInBatches(await store.keys(`${joinKey(prefix, "schedule-run-attempts")}/`), key =>
      Promise.resolve(get<StoredScheduleRunAttemptRecord>(key))))
      .filter((attempt): attempt is StoredScheduleRunAttemptRecord => typeof attempt?.id === "string" && typeof attempt.runId === "string")
    const attemptIdsByRun = new Map<string, string[]>()
    const runIds = new Set(runs.map(run => run.id))
    for (const attempt of attempts) {
      const ids = attemptIdsByRun.get(attempt.runId) ?? []
      ids.push(attempt.id)
      attemptIdsByRun.set(attempt.runId, ids)
    }
    await mapInBatches([...attemptIdsByRun], async ([runId, ids]) => {
      await store.set(runAttemptsKey(runId), ids, runIds.has(runId) ? undefined : ttlUntil(Date.now() + retentionMs))
    })
    await mapInBatches(attempts.filter(attempt => !runIds.has(attempt.runId)), attempt => expireAttempt(attempt.runId, attempt.id, Date.now() + retentionMs))
    await mapInBatches([...newest], async ([key, candidate]) => store.set(key, candidate))
    await mapInBatches(runs, async (run) => {
      if (isFinished(run) && (run.oneShot || newest.get(newestKeyFor(run))?.id !== run.id)) {
        await writeExpiringRun(run, run.expiresAt ?? Date.now() + retentionMs)
      }
      else {
        await writeHistory(run, undefined)
        if (run.oneShot) await store.set(runKey(run.id), run)
      }
    })
    const legacyKeys = [
      ...await store.keys(`${joinKey(prefix, "run-index")}/`),
      ...await store.keys(`${joinKey(prefix, "attempt-index")}/`),
      joinKey(prefix, "indexes-v2"),
    ]
    await mapInBatches(legacyKeys, async key => store.delete(key))
    await store.set(upgradeKey, true)
  }

  async function ensureIndexes() {
    if (indexesReady) return
    await withKVKeyLock(upgradeKey, async () => {
      if (indexesReady) return
      if (!await store.has(upgradeKey)) await upgradeIndexes()
      indexesReady = true
    })
  }

  async function readHistory(scheduleId?: string): Promise<HistoryEntry[]> {
    const base = scheduleId === undefined ? `${historyIndex}/` : `${joinKey(historyIndex, shortHash(scheduleId))}/`
    const entries: HistoryEntry[] = []
    for (const key of await store.keys(base)) {
      const [scheduleSegment, order, runSegment] = listedSegments(key, 3) ?? []
      if (scheduleSegment !== undefined && order !== undefined && runSegment !== undefined) {
        entries.push({ indexKey: key, orderKey: `${order}/${runSegment}`, scheduleSegment })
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

  async function readEntry(entry: HistoryEntry, options: ScheduleRunListOptions, cache: ReadCache) {
    const id = await cached(cache.ids, entry.indexKey, async () => (await get<HistoryIndexValue>(entry.indexKey))?.id)
    if (id === undefined || (options.idPrefix !== undefined && !id.startsWith(options.idPrefix))) return
    const run = await cached(cache.runs, id, async () => {
      const stored = await get<StoredScheduleRunRecord>(runKey(id))
      return stored ? cloneScheduleRun(stored) : undefined
    })
    if (run && (options.scheduleId === undefined || run.scheduleId === options.scheduleId)) return run
  }

  async function listRuns(options: ScheduleRunListOptions, history: HistoryEntry[], cache: ReadCache) {
    const scheduleSegment = options.scheduleId === undefined ? undefined : shortHash(options.scheduleId)
    const matching = scheduleSegment === undefined ? history : history.filter(entry => entry.scheduleSegment === scheduleSegment)
    const runs: ScheduleRunRecord[] = []
    let offset = 0
    while (offset < matching.length && (options.limit === undefined || runs.length < options.limit)) {
      const size = Math.min(16, options.limit === undefined ? 16 : options.limit - runs.length)
      const batch = await Promise.all(matching.slice(offset, offset + size).map(entry => readEntry(entry, options, cache)))
      offset += size
      runs.push(...batch.filter(run => run !== undefined))
    }
    runs.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    return selectRuns(runs, options).map(cloneScheduleRun)
  }

  return {
    async createAttempt(attempt) {
      await ensureIndexes()
      const key = attemptKey(attempt.id)
      return await withKVKeyLock(runKey(attempt.runId), () => withKVKeyLock(key, async () => {
        if (await store.has(key)) {
          throw scheduleErrorDiagnostics.SCHEDULE_R0032({ message: `Schedule Run Attempt already exists: ${attempt.id}` })
        }
        const run = await get<StoredScheduleRunRecord>(runKey(attempt.runId))
        const expiresAt = run ? run.expiresAt : Date.now() + retentionMs
        const indexKey = runAttemptsKey(attempt.runId)
        const ids = await listAttemptIds(attempt.runId)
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
      await ensureIndexes()
      const key = runKey(run.id)
      const newestKey = newestKeyFor(run)
      return await withKVKeyLock(newestKey, () => withKVKeyLock(key, async () => {
        if (await store.has(key)) {
          throw scheduleErrorDiagnostics.SCHEDULE_R0033({ message: `Schedule Run already exists: ${run.id}` })
        }
        const previous = oneShot ? undefined : await get<NewestRun>(newestKey)
        const isNewest = !oneShot && (!previous || previous.id === run.id || run.scheduledAt.getTime() >= previous.scheduledAt)
        const expiresAt = !isNewest && isFinished(run) ? Date.now() + retentionMs : undefined
        const indexKey = historyKey(run)
        try {
          const ttl = ttlUntil(expiresAt)
          const writes: KVWrite[] = [
            [indexKey, { id: run.id }, ttl],
            [key, { ...serializeScheduleRun(run), ...(oneShot ? { oneShot } : {}), ...(expiresAt === undefined ? {} : { expiresAt }) }, ttl],
          ]
          if (isNewest) writes.push([newestKey, { id: run.id, scheduledAt: run.scheduledAt.getTime() } satisfies NewestRun])
          await writeMany(writes)
        }
        catch (error) {
          await Promise.allSettled([store.delete(indexKey), store.delete(key)])
          throw error
        }
        if (isNewest && previous && previous.id !== run.id) await retireRun(previous.id)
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
    async listAttempts(runId) {
      await ensureIndexes()
      const attempts = await mapInBatches(await listAttemptIds(runId), async (id) => {
        const attempt = await get<StoredScheduleRunAttemptRecord>(attemptKey(id))
        if (attempt?.runId === runId) return cloneScheduleRunAttempt(attempt)
      })
      return attempts.filter(attempt => attempt !== undefined)
    },
    async listRuns(options = {}) {
      await ensureIndexes()
      if (options.scheduleId !== undefined && options.idPrefix === "srun_static_" && options.limit === 1) {
        const newest = await get<NewestRun>(newestRunKey(options.scheduleId, "static"))
        const run = newest && await get<StoredScheduleRunRecord>(runKey(newest.id))
        return run && run.scheduleId === options.scheduleId ? [cloneScheduleRun(run)] : []
      }
      return listRuns(options, await readHistory(options.scheduleId), { ids: new Map(), runs: new Map() })
    },
    async listRunsBatch(options) {
      if (!options.length) return []
      await ensureIndexes()
      const history = await readHistory()
      const cache: ReadCache = { ids: new Map(), runs: new Map() }
      const results: ScheduleRunRecord[][] = []
      for (const query of options) results.push(await listRuns(query, history, cache))
      return results
    },
    async updateAttempt(id, patch) {
      const key = attemptKey(id)
      return await withKVKeyLock(key, async () => {
        const existing = await get<StoredScheduleRunAttemptRecord>(key)
        if (!existing) {
          return undefined
        }
        const next = cloneScheduleRunAttempt({
          ...cloneScheduleRunAttempt(existing),
          ...patch,
          updatedAt: patch.updatedAt,
        })
        const { expiresAt } = existing
        await store.set(key, { ...serializeScheduleRunAttempt(next), ...(expiresAt === undefined ? {} : { expiresAt }) }, ttlUntil(expiresAt))
        return cloneScheduleRunAttempt(next)
      })
    },
    async updateRun(id, patch) {
      await ensureIndexes()
      const key = runKey(id)
      return await withKVKeyLock(key, async () => {
        const existing = await get<StoredScheduleRunRecord>(key)
        if (!existing) {
          return undefined
        }
        const next = cloneScheduleRun({
          ...cloneScheduleRun(existing),
          ...patch,
          updatedAt: patch.updatedAt,
        })
        const { expiresAt, oneShot } = existing
        const stored = { ...serializeScheduleRun(next), ...(oneShot ? { oneShot } : {}), ...(expiresAt === undefined ? {} : { expiresAt }) }
        if (expiresAt === undefined && isFinished(next) && !isFinished(existing)) {
          const newest = oneShot ? undefined : await get<NewestRun>(newestKeyFor(existing))
          if (oneShot || (newest && newest.id !== id)) {
            await writeExpiringRun(stored, Date.now() + retentionMs)
            return cloneScheduleRun(next)
          }
        }
        await store.set(key, stored, ttlUntil(expiresAt))
        return cloneScheduleRun(next)
      })
    },
  }
}

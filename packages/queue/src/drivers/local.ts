import { randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { hostname } from "node:os"

import { join, resolve } from "pathe"

import { readQueueTimes } from "../duration.ts"
import { createQueueMessageId, normalizeQueueEnqueueInput } from "../enqueue.ts"
import { queueCapabilities, queueUnsupportedEnqueueOptions } from "../internal/capabilities.ts"
import { queueBatchOptionsError, queueDedupeError, queueIdempotencyPrerequisiteError, queueProviderResult, queueUnsupportedOptionsError } from "../errors.ts"
import { createQueueDeliveryErrorReport, isNonRetryableQueueError, reportQueueDeliveryError } from "../internal/delivery-error.ts"
import { decodeQueueJobsCursor, encodeQueueJobsCursor, queueJobsLimit } from "../internal/jobs-cursor.ts"
import { queueRetryPolicy } from "../internal/retries.ts"
import { runQueueJob } from "../internal/run-handler.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"

import type { Duration } from "@vite-hub/runtime"
import type { QueueRetryPolicy } from "../internal/retries.ts"
import type { QueueRetryLater } from "../internal/retry-later.ts"
import type { LocalQueueClient, LocalQueueDeliveryRules, LocalQueueJob, LocalQueueRules, LocalQueueStatus, QueueDefinition, QueueDeliveryErrorDetails, QueueEnqueueOptions, QueueJobClaim, QueueJobStore, QueueRetryDeadResult } from "../types.ts"

export type { LocalQueueClearFilter, LocalQueueDeliveryRules, LocalQueueJob, LocalQueueJobDetail, LocalQueueStatus, QueueJobsFilter, QueueJobStore } from "../types.ts"

/** Dead jobs that the local provider keeps per Queue Definition. It deletes the oldest above this count. */
export const localQueueDeadLimit = 100

/** Dead jobs that one step of `retryDead()` gives new attempts. */
export const retryDeadBatchSize = 500

type DeliveryError = QueueDeliveryErrorDetails

interface StoredJob {
  attempts: number
  availableAt: number
  enqueuedAt: number
  error?: DeliveryError
  expiresAt?: number
  failedAt?: number
  id: string
  idempotencyKey?: string
  key: string
  queue: string
  retentionMs?: number
  state: "dead" | "done" | "pending"
}

type JobPayload = { payload?: unknown }
type StoredJobFile = StoredJob & JobPayload

/** One job for the engine. `vite dev` and the clients read `delay` and `retention` into seconds first. */
export interface LocalQueueEntry {
  /** Keeps `idempotencyKey` taken for this long after the send, also when the job has run. */
  dedupeSeconds?: number
  delaySeconds?: number
  id: string
  idempotencyKey?: string
  payload: unknown
  retentionSeconds?: number
}

export interface LocalQueueEngine extends QueueJobStore {
  readonly driver: "local"
  close: () => void
  /**
   * Stores the jobs and returns their message IDs. A pending or running job with the same `idempotencyKey`, or a key
   * that a `dedupeSeconds` window still holds, returns its ID instead. When one file of the batch cannot be written, no job of the batch is stored.
   */
  enqueue: (queue: string, entries: readonly LocalQueueEntry[]) => Promise<string[]>
  /** Reads the stored jobs and starts their delivery. Later calls return the same promise. */
  start: () => Promise<void>
}

export interface LocalQueueEngineOptions {
  base: string
  /** `vite dev` sets this. A stored job error then keeps the message and stack of a plain `Error`. */
  development?: boolean
  load: (queue: string) => Promise<QueueDefinition | undefined>
  missing: (queue: string) => Error
  /** Milliseconds before the next delivery after `attempts` failed deliveries. Defaults to `retries` of the Queue Definition. */
  retryDelayMs?: (attempts: number) => number
  /** Delivery rules: the limits of the provider of the build. Defaults to the local rules. */
  rules?: LocalQueueDeliveryRules
}

const maxTimerDelay = 2 ** 31 - 1
const storeRetryMaxMs = 30_000

function storeRetryDelayMs(failures: number): number {
  return Math.min(10 * 2 ** (failures - 1), storeRetryMaxMs)
}

const day = 24 * 60 * 60

/**
 * Delivery rules per provider. `vite dev` runs the jobs of a Cloudflare, Netlify, or Vercel app with the local engine and the
 * limits of that provider, so a send fails in dev as it does on the host. Retries follow `retries` of the Queue
 * Definition on every provider.
 */
export const localQueueDeliveryRules: Readonly<Record<LocalQueueRules, LocalQueueDeliveryRules>> = {
  cloudflare: {
    maxBatchBytes: 256 * 1024,
    maxBatchJobs: 100,
    maxDelaySeconds: day,
    maxPayloadBytes: 128 * 1024 - 100,
    rules: "cloudflare",
    unsupportedOptions: queueUnsupportedEnqueueOptions(queueCapabilities("cloudflare", true)),
  },
  local: {
    rules: "local",
    unsupportedOptions: queueUnsupportedEnqueueOptions(queueCapabilities("local", true)),
  },
  netlify: {
    maxDelaySeconds: 365 * day,
    rules: "netlify",
    unsupportedOptions: queueUnsupportedEnqueueOptions(queueCapabilities("netlify", true)),
  },
  postgres: {
    rules: "postgres",
    unsupportedOptions: queueUnsupportedEnqueueOptions(queueCapabilities("postgres", true)),
  },
  vercel: {
    maxBatchJobs: 100,
    maxDelaySeconds: 7 * day,
    maxPayloadBytes: 100 * 1024 * 1024,
    retention: { defaultSeconds: day, maxSeconds: 7 * day, minSeconds: 60 },
    rules: "vercel",
    unsupportedOptions: queueUnsupportedEnqueueOptions(queueCapabilities("vercel", true)),
  },
}

function isStoredJob(value: unknown): value is StoredJobFile {
  if (!value || typeof value !== "object") return false
  const job = value as Record<string, unknown>
  return typeof job.key === "string" && typeof job.id === "string" && typeof job.queue === "string"
    && typeof job.attempts === "number" && typeof job.availableAt === "number" && typeof job.enqueuedAt === "number"
    && (job.state === "pending" || job.state === "dead" || job.state === "done")
}

const providerNames: Readonly<Record<LocalQueueRules, string>> = { cloudflare: "Cloudflare", local: "The local provider", netlify: "Netlify", postgres: "The postgres provider", vercel: "Vercel" }

function toStoredPayload(payload: unknown): { bytes: number, stored: { payload?: unknown } } {
  const text = JSON.stringify(payload)
  return text === undefined ? { bytes: 0, stored: {} } : { bytes: Buffer.byteLength(text), stored: { payload: JSON.parse(text) } }
}

export function delayMs(delaySeconds: number | undefined, rules: LocalQueueDeliveryRules): number {
  if (delaySeconds === undefined) return 0
  if (!Number.isFinite(delaySeconds) || delaySeconds < 0) {
    throw queueErrorDiagnostics.QUEUE_LOCAL_LIMIT_EXCEEDED({ limit: "delay", provider: providerNames[rules.rules], value: String(delaySeconds) })
  }
  if (rules.maxDelaySeconds !== undefined && delaySeconds > rules.maxDelaySeconds) {
    throw queueErrorDiagnostics.QUEUE_LOCAL_LIMIT_EXCEEDED({ limit: "delay-max", max: rules.maxDelaySeconds, provider: providerNames[rules.rules], value: delaySeconds })
  }
  return delaySeconds * 1000
}

function retentionMs(retentionSeconds: number | undefined, rules: LocalQueueDeliveryRules): number | undefined {
  const retention = rules.retention
  if (!retention) return undefined
  const seconds = retentionSeconds ?? retention.defaultSeconds
  if (!Number.isFinite(seconds) || seconds < retention.minSeconds || seconds > retention.maxSeconds) {
    throw queueErrorDiagnostics.QUEUE_LOCAL_LIMIT_EXCEEDED({ limit: "retention", max: retention.maxSeconds, min: retention.minSeconds, provider: providerNames[rules.rules], value: String(seconds) })
  }
  return seconds * 1000
}

function checkPayloadSize(bytes: number, rules: LocalQueueDeliveryRules) {
  if (rules.maxPayloadBytes !== undefined && bytes > rules.maxPayloadBytes) {
    throw queueErrorDiagnostics.QUEUE_LOCAL_LIMIT_EXCEEDED({ limit: "payload", max: rules.maxPayloadBytes, provider: providerNames[rules.rules], value: bytes })
  }
}

function checkBatch(entries: readonly LocalQueueEntry[], bytes: number, rules: LocalQueueDeliveryRules) {
  if (rules.rules === "vercel" && entries.length === 0) {
    throw queueErrorDiagnostics.QUEUE_LOCAL_LIMIT_EXCEEDED({ limit: "batch-empty", provider: providerNames[rules.rules], value: 0 })
  }
  if (entries.length < 2) return
  if (rules.maxBatchJobs !== undefined && entries.length > rules.maxBatchJobs) {
    throw queueErrorDiagnostics.QUEUE_LOCAL_LIMIT_EXCEEDED({ limit: "batch-jobs", max: rules.maxBatchJobs, provider: providerNames[rules.rules], value: entries.length })
  }
  if (rules.maxBatchBytes !== undefined && bytes > rules.maxBatchBytes) {
    throw queueErrorDiagnostics.QUEUE_LOCAL_LIMIT_EXCEEDED({ limit: "batch-bytes", max: rules.maxBatchBytes, provider: providerNames[rules.rules], value: bytes })
  }
}

function idempotencyIndexKey(queue: string, idempotencyKey: string): string {
  return `${queue}\u0000${idempotencyKey}`
}

class JobMap extends Map<string, StoredJob> {
  readonly byId = new Map<string, Set<StoredJob>>()
  readonly byIdempotency = new Map<string, Set<StoredJob>>()

  private index(job: StoredJob) {
    this.addTo(this.byId, job.id, job)
    if (job.idempotencyKey !== undefined) this.addTo(this.byIdempotency, idempotencyIndexKey(job.queue, job.idempotencyKey), job)
  }

  private unindex(job: StoredJob) {
    this.removeFrom(this.byId, job.id, job)
    if (job.idempotencyKey !== undefined) this.removeFrom(this.byIdempotency, idempotencyIndexKey(job.queue, job.idempotencyKey), job)
  }

  private addTo(index: Map<string, Set<StoredJob>>, key: string, job: StoredJob) {
    const set = index.get(key)
    if (set) set.add(job)
    else index.set(key, new Set([job]))
  }

  private removeFrom(index: Map<string, Set<StoredJob>>, key: string, job: StoredJob) {
    const set = index.get(key)
    set?.delete(job)
    if (set?.size === 0) index.delete(key)
  }

  override set(key: string, job: StoredJob) {
    const previous = super.get(key)
    if (previous) this.unindex(previous)
    this.index(job)
    return super.set(key, job)
  }

  override delete(key: string) {
    const previous = super.get(key)
    if (previous) this.unindex(previous)
    return super.delete(key)
  }

  override clear() {
    this.byId.clear()
    this.byIdempotency.clear()
    super.clear()
  }
}

const instant = (time: number) => new Date(time)

function toJobSummary(job: StoredJob, running: boolean, claim?: QueueJobClaim): LocalQueueJob {
  return {
    attempts: job.attempts,
    availableAt: instant(job.availableAt),
    ...(running && claim ? { claim: { ...claim } } : {}),
    enqueuedAt: instant(job.enqueuedAt),
    ...(job.error ? { error: job.error } : {}),
    ...(job.expiresAt === undefined ? {} : { expiresAt: instant(job.expiresAt) }),
    ...(job.failedAt === undefined ? {} : { failedAt: instant(job.failedAt) }),
    id: job.id,
    queue: job.queue,
    state: running ? "running" : job.state === "dead" ? "dead" : "pending",
  }
}

export function createLocalQueueEngine(options: LocalQueueEngineOptions): LocalQueueEngine {
  const base = resolve(options.base)
  const rules = options.rules ?? localQueueDeliveryRules.local
  const holder = `${hostname()}:${process.pid}`
  const jobs = new JobMap()
  const running = new Map<string, number>()
  const runningKeys = new Set<string>()
  const runningClaims = new Map<string, QueueJobClaim>()
  const writingKeys = new Set<string>()
  const expiringKeys = new Set<string>()
  const concurrency = new Map<string, number>()
  const storeFailures = new WeakMap<StoredJob, number>()
  let mutationTail = Promise.resolve()
  let started: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let armedAt = Number.POSITIVE_INFINITY
  let closed = false

  const file = (job: Pick<StoredJob, "key">) => join(base, `${job.key}.json`)
  const claimsFile = join(base, "dedupe.claims")
  /** Keys that `dedupeFor` holds after the job has run. They live in `dedupe.claims`, not in a job file. */
  const claims = new Map<string, { id: string, until: number }>()
  const attemptInFlight = (job: Pick<StoredJob, "key">) => runningKeys.has(job.key) || expiringKeys.has(job.key)
  const keyHeld = (job: StoredJob) => job.idempotencyKey !== undefined && [...jobs.byIdempotency.get(idempotencyIndexKey(job.queue, job.idempotencyKey)) ?? []].some(other => other.key !== job.key
    && (other.state === "pending" || attemptInFlight(other)))

  function mutate<T>(run: () => Promise<T>): Promise<T> {
    const result = mutationTail.then(run)
    mutationTail = result.then(() => undefined, () => undefined)
    return result
  }

  async function persist(job: StoredJob, payload: JobPayload) {
    const target = file(job)
    await writeFile(`${target}.tmp`, JSON.stringify({ ...job, ...payload }), "utf8")
    await rename(`${target}.tmp`, target)
  }

  async function persistClaims(now: number) {
    for (const [key, claim] of claims) if (claim.until <= now) claims.delete(key)
    await writeFile(`${claimsFile}.tmp`, JSON.stringify(Object.fromEntries(claims)), "utf8")
    await rename(`${claimsFile}.tmp`, claimsFile)
  }

  async function loadClaims() {
    const stored: unknown = await readFile(claimsFile, "utf8").then(JSON.parse, () => ({}))
    // SAFETY: persistClaims() is the only writer of this file, and the loop checks the fields that it reads.
    for (const [key, claim] of Object.entries(stored as Record<string, { id: string, until: number }>)) if (typeof claim.id === "string" && claim.until > Date.now()) claims.set(key, claim)
  }

  async function unlink(job: Pick<StoredJob, "key">) {
    await rm(`${file(job)}.tmp`, { force: true })
    await rm(file(job), { force: true })
  }

  function arm(at: number) {
    if (timer) clearTimeout(timer)
    timer = undefined
    armedAt = Number.POSITIVE_INFINITY
    if (closed || at === Number.POSITIVE_INFINITY) return
    armedAt = at
    timer = setTimeout(schedule, Math.min(Math.max(0, at - Date.now()), maxTimerDelay))
    timer.unref?.()
  }

  function consider(job: StoredJob, now: number): number {
    if (job.state !== "pending" || runningKeys.has(job.key) || writingKeys.has(job.key) || expiringKeys.has(job.key)) return Number.POSITIVE_INFINITY
    if (job.expiresAt !== undefined && job.expiresAt <= now) {
      void expire(job)
      return Number.POSITIVE_INFINITY
    }
    if (job.availableAt > now) return Math.min(job.availableAt, job.expiresAt ?? Number.POSITIVE_INFINITY)
    if ((running.get(job.queue) ?? 0) >= (concurrency.get(job.queue) ?? 1)) return job.expiresAt ?? Number.POSITIVE_INFINITY
    void deliver(job)
    return Number.POSITIVE_INFINITY
  }

  function schedule() {
    if (closed) return
    const now = Date.now()
    let next = Number.POSITIVE_INFINITY
    for (const job of jobs.values()) next = Math.min(next, consider(job, now))
    arm(next)
  }

  function scheduleNew(created: readonly StoredJob[]) {
    if (closed) return
    const now = Date.now()
    let next = Number.POSITIVE_INFINITY
    for (const job of created) next = Math.min(next, consider(job, now))
    if (next < armedAt) arm(next)
  }

  async function pruneDead(queue: string) {
    const dead = [...jobs.values()].filter(job => job.queue === queue && job.state === "dead" && !writingKeys.has(job.key))
      .sort((a, b) => (a.failedAt ?? 0) - (b.failedAt ?? 0))
    for (const job of dead.slice(0, Math.max(0, dead.length - localQueueDeadLimit))) {
      if (writingKeys.has(job.key) || jobs.get(job.key) !== job) continue
      jobs.delete(job.key)
      await unlink(job).catch((error: unknown) => {
        console.error(`[vitehub:queue] The local provider cannot delete the dead job file ${file(job)}.`, error)
      })
    }
  }

  async function markDead(job: StoredJob, payload: JobPayload, error: DeliveryError, reason = `after ${job.attempts} attempts`) {
    storeFailures.delete(job)
    job.state = "dead"
    job.error = error
    job.failedAt = Date.now()
    console.error(`[vitehub:queue] The local provider stopped delivery of a "${job.queue}" job ${reason}. The job stays in ${file(job)}.`)
    await persist(job, payload)
    await pruneDead(job.queue)
  }

  async function expire(job: StoredJob) {
    expiringKeys.add(job.key)
    try {
      await mutate(async () => markDead(job, await readPayload(job), { message: "[vitehub] The job expired at the end of its retention period.", name: "Error" }, "because its retention period ended"))
    }
    catch (error) {
      console.error(`[vitehub:queue] The local provider cannot update the job file in ${base}.`, error)
    }
    finally {
      expiringKeys.delete(job.key)
    }
  }

  async function complete(job: StoredJob, payload: JobPayload) {
    job.state = "done"
    try {
      await unlink(job)
      jobs.delete(job.key)
    }
    catch (error) {
      console.error(`[vitehub:queue] The local provider ran a job, but cannot delete ${file(job)}.`, error)
      await persist(job, payload).catch((persistError: unknown) => console.error(`[vitehub:queue] The local provider cannot mark ${file(job)} done either. The job runs again after a restart.`, persistError))
    }
  }

  function retryPolicy(definition: QueueDefinition | undefined): QueueRetryPolicy {
    const policy = queueRetryPolicy(definition?.retries)
    return options.retryDelayMs ? { ...policy, delayMs: options.retryDelayMs } : policy
  }

  async function deliver(job: StoredJob) {
    runningKeys.add(job.key)
    runningClaims.set(job.key, { claimedAt: new Date(), holder })
    running.set(job.queue, (running.get(job.queue) ?? 0) + 1)
    let retries = retryPolicy(undefined)
    try {
      const payload = await readPayload(job)
      retries = await options.load(job.queue).then(retryPolicy).catch(() => retries)
      if (job.attempts > retries.limit) {
        await markDead(job, payload, { message: "[vitehub] The process stopped during the last attempt of this job.", name: "Error" })
        return
      }
      const attempts = job.attempts + 1
      await persist({ ...job, attempts }, payload)
      storeFailures.delete(job)
      job.attempts = attempts
      let handled = false
      let retryLater: QueueRetryLater | undefined
      try {
        const definition = await options.load(job.queue)
        if (!definition) throw options.missing(job.queue)
        const limit = Number(definition.concurrency ?? 1)
        concurrency.set(job.queue, Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1)
        schedule()
        retryLater = await runQueueJob(definition, { attempts: job.attempts, enqueuedAt: instant(job.enqueuedAt), id: job.id, payload: payload.payload }, job.queue)
        handled = !retryLater
      }
      catch (error) {
        const context = { attempts: job.attempts, development: options.development, id: job.id, provider: "local", queue: job.queue } as const
        reportQueueDeliveryError(error, context)
        if (isNonRetryableQueueError(error) || job.attempts > retries.limit) {
          await markDead(job, payload, createQueueDeliveryErrorReport(error, context).error)
        }
        else {
          job.availableAt = Date.now() + retries.delayMs(job.attempts)
          job.error = createQueueDeliveryErrorReport(error, context).error
          await persist(job, payload)
        }
      }
      if (retryLater) {
        job.availableAt = Date.now() + retryLater.delaySeconds * 1000
        await persist(job, payload)
      }
      if (handled) await complete(job, payload)
    }
    catch (storeError) {
      if (job.state === "pending") {
        const failures = (storeFailures.get(job) ?? 0) + 1
        storeFailures.set(job, failures)
        job.availableAt = Math.max(job.availableAt, Date.now() + storeRetryDelayMs(failures))
      }
      console.error(`[vitehub:queue] The local provider cannot update the job file in ${base}.`, storeError)
    }
    finally {
      runningKeys.delete(job.key)
      runningClaims.delete(job.key)
      running.set(job.queue, (running.get(job.queue) ?? 1) - 1)
      schedule()
    }
  }

  async function recover() {
    await mkdir(base, { recursive: true })
    await loadClaims()
    const recovered: StoredJob[] = []
    for (const name of await readdir(base)) {
      if (!name.endsWith(".json")) continue
      try {
        const job: unknown = JSON.parse(await readFile(join(base, name), "utf8"))
        if (!isStoredJob(job) || `${job.key}.json` !== name) {
          console.error(`[vitehub:queue] The local provider skips ${join(base, name)}: it is not a stored job.`)
          continue
        }
        if (job.state === "done") {
          await unlink(job).catch(() => {})
          continue
        }
        if (options.development !== true && job.error && !job.error.code) {
          job.error = { message: "[vitehub] Queue Delivery failed.", name: "Error" }
          await persist(job, {})
        }
        delete job.payload
        recovered.push(job)
      }
      catch (error) {
        console.error(`[vitehub:queue] The local provider skips ${join(base, name)}: it cannot read it.`, error)
      }
    }
    for (const job of recovered.sort((a, b) => a.enqueuedAt - b.enqueuedAt)) jobs.set(job.key, job)
    for (const queue of new Set(recovered.map(job => job.queue))) await pruneDead(queue)
    schedule()
  }

  function findJob(id: string): StoredJob | undefined {
    let found: StoredJob | undefined
    for (const job of jobs.byId.get(id) ?? []) {
      if (job.state === "done" || writingKeys.has(job.key)) continue
      if (!found || job.enqueuedAt >= found.enqueuedAt) found = job
    }
    return found
  }

  async function revive(job: StoredJob, now: number): Promise<StoredJob> {
    const retry: StoredJob = { ...job, attempts: 0, state: "pending" }
    delete retry.error
    delete retry.failedAt
    if (job.expiresAt !== undefined) {
      retry.retentionMs = job.retentionMs ?? (job.expiresAt - job.enqueuedAt)
      retry.expiresAt = now + retry.retentionMs
    }
    retry.availableAt = now
    await persist(retry, await readPayload(job))
    jobs.set(job.key, retry)
    return retry
  }

  async function readPayload(job: StoredJob): Promise<JobPayload> {
    const stored: unknown = JSON.parse(await readFile(file(job), "utf8"))
    return isStoredJob(stored) && Object.hasOwn(stored, "payload") ? { payload: stored.payload } : {}
  }

  return {
    base,
    async clear(filter = {}) {
      await this.start()
      return await mutate(async () => {
        let cleared = 0
        if (filter.state === undefined) {
          for (const key of claims.keys()) if (filter.queue === undefined || key.startsWith(`${filter.queue}\u0000`)) claims.delete(key)
          await persistClaims(Date.now())
        }
        for (const job of jobs.values()) {
          if (job.state === "done" || attemptInFlight(job)) continue
          if (filter.queue !== undefined && job.queue !== filter.queue) continue
          if (filter.state !== undefined && job.state !== filter.state) continue
          jobs.delete(job.key)
          await unlink(job)
          cleared++
        }
        return cleared
      })
    },
    close() {
      closed = true
      arm(Number.POSITIVE_INFINITY)
    },
    async enqueue(queue, entries) {
      await this.start()
      return await mutate(async () => {
        const now = Date.now()
        const created: StoredJobFile[] = []
        const claimed: [string, { id: string, until: number }][] = []
        const ids: string[] = []
        const prepared = entries.map((entry) => {
          const { bytes, stored } = toStoredPayload(entry.payload)
          checkPayloadSize(bytes, rules)
          const retention = retentionMs(entry.retentionSeconds, rules)
          return { availableAt: now + delayMs(entry.delaySeconds, rules), bytes, entry, ...(retention === undefined ? {} : { expiresAt: now + retention }), stored }
        })
        checkBatch(entries, prepared.reduce((total, item) => total + item.bytes, 0), rules)
        for (const { availableAt, entry, expiresAt, stored } of prepared) {
          const key = entry.idempotencyKey === undefined ? undefined : idempotencyIndexKey(queue, entry.idempotencyKey)
          const held = key === undefined ? undefined : claims.get(key)
          if (held && held.until > now) {
            ids.push(held.id)
            continue
          }
          const duplicate = entry.idempotencyKey === undefined
            ? undefined
            : [...jobs.byIdempotency.get(idempotencyIndexKey(queue, entry.idempotencyKey)) ?? [], ...created].find(job => job.queue === queue && job.idempotencyKey === entry.idempotencyKey
              && (job.state === "pending" || (job.state === "dead" && attemptInFlight(job))))
          if (key !== undefined && entry.dedupeSeconds !== undefined) claimed.push([key, { id: duplicate?.id ?? entry.id, until: now + entry.dedupeSeconds * 1000 }])
          if (duplicate) {
            ids.push(duplicate.id)
            continue
          }
          const job: StoredJobFile = {
            attempts: 0,
            availableAt,
            enqueuedAt: now,
            ...(expiresAt === undefined ? {} : { expiresAt }),
            id: entry.id,
            ...(entry.idempotencyKey === undefined ? {} : { idempotencyKey: entry.idempotencyKey }),
            key: randomUUID(),
            ...stored,
            queue,
            state: "pending",
          }
          created.push(job)
          ids.push(job.id)
        }
        const written = await Promise.allSettled(created.map(job => persist(job, {})))
        const failed = written.find(result => result.status === "rejected")
        if (failed) {
          await Promise.allSettled(created.map(unlink))
          throw failed.reason
        }
        for (const job of created) {
          delete job.payload
          jobs.set(job.key, job)
        }
        if (claimed.length > 0) {
          for (const [key, claim] of claimed) claims.set(key, claim)
          await persistClaims(now).catch((error: unknown) => console.error(`[vitehub:queue] The local provider cannot write ${claimsFile}. A restart forgets the keys that dedupeFor holds.`, error))
        }
        scheduleNew(created)
        return ids
      })
    },
    async job(id) {
      await this.start()
      const job = findJob(id)
      if (!job) return undefined
      return {
        ...toJobSummary(job, attemptInFlight(job), runningClaims.get(job.key)),
        file: file(job),
        ...(job.idempotencyKey === undefined ? {} : { idempotencyKey: job.idempotencyKey }),
        ...await readPayload(job),
      }
    },
    async jobs(filter) {
      return (await this.jobsPage(filter)).jobs
    },
    async jobsPage(filter = {}) {
      const after = filter.cursor === undefined ? undefined : decodeQueueJobsCursor(filter.cursor)
      const afterTime = after === undefined ? 0 : Number(after.at)
      if (after && (!Number.isFinite(afterTime) || String(afterTime) !== after.at)) throw queueErrorDiagnostics.QUEUE_JOBS_CURSOR_INVALID()
      await this.start()
      const limit = queueJobsLimit(filter.limit)
      const isAfterCursor = (job: StoredJob) => after === undefined || job.enqueuedAt < afterTime || (job.enqueuedAt === afterTime && job.key < after.id)
      const matches = [...jobs.values()]
        .filter(job => job.state !== "done" && !writingKeys.has(job.key) && isAfterCursor(job) && (filter.queue === undefined || job.queue === filter.queue))
        .sort((a, b) => b.enqueuedAt - a.enqueuedAt || (a.key < b.key ? 1 : -1))
        .map(job => ({ job, summary: toJobSummary(job, attemptInFlight(job), runningClaims.get(job.key)) }))
        .filter(({ summary }) => filter.state === undefined || summary.state === filter.state)
      const page = matches.slice(0, limit)
      const last = page.at(-1)
      return {
        ...(matches.length > limit && last ? { cursor: encodeQueueJobsCursor({ at: String(last.job.enqueuedAt), id: last.job.key }) } : {}),
        jobs: page.map(({ summary }) => summary),
      }
    },
    async retry(id) {
      await this.start()
      return await mutate(async () => {
        const job = findJob(id)
        if (!job) return "missing"
        if (attemptInFlight(job)) return "running"
        if (job.state === "dead" && keyHeld(job)) return "duplicate"
        writingKeys.add(job.key)
        let retry: StoredJob
        try {
          if (job.state === "dead") retry = await revive(job, Date.now())
          else {
            retry = { ...job, availableAt: Date.now() }
            await persist(retry, await readPayload(job))
            jobs.set(job.key, retry)
          }
        }
        finally {
          writingKeys.delete(job.key)
          schedule()
        }
        return toJobSummary(retry, attemptInFlight(retry))
      })
    },
    async retryDead(queue) {
      await this.start()
      return await mutate(async () => {
        const now = Date.now()
        const held = new Set<string>()
        for (const job of jobs.values()) {
          if (job.queue === queue && job.idempotencyKey !== undefined && (job.state === "pending" || attemptInFlight(job))) held.add(job.idempotencyKey)
        }
        const dead = [...jobs.values()].filter(job => job.queue === queue && job.state === "dead" && !attemptInFlight(job))
          .sort((a, b) => (b.failedAt ?? 0) - (a.failedAt ?? 0) || b.enqueuedAt - a.enqueuedAt)
        const result: QueueRetryDeadResult = { retried: 0, skipped: [] }
        const selected: StoredJob[] = []
        for (const job of dead) {
          if (job.idempotencyKey !== undefined && held.has(job.idempotencyKey)) {
            result.skipped.push(job.id)
            continue
          }
          if (job.idempotencyKey !== undefined) held.add(job.idempotencyKey)
          selected.push(job)
          writingKeys.add(job.key)
        }
        try {
          for (let start = 0; start < selected.length; start += retryDeadBatchSize) {
            for (const job of selected.slice(start, start + retryDeadBatchSize)) {
              await revive(job, now)
              writingKeys.delete(job.key)
              result.retried++
            }
            schedule()
          }
        }
        finally {
          for (const job of selected) writingKeys.delete(job.key)
          if (result.retried) schedule()
        }
        return result
      })
    },
    driver: "local",
    rules,
    start() {
      started ??= recover()
      return started
    },
    async status() {
      await this.start()
      const queues: LocalQueueStatus["queues"] = {}
      for (const job of jobs.values()) {
        if (job.state === "done") continue
        const entry = queues[job.queue] ??= { dead: 0, pending: 0, running: 0 }
        if (attemptInFlight(job)) entry.running++
        else if (job.state === "dead") entry.dead++
        else entry.pending++
      }
      return { base, deadLimit: localQueueDeadLimit, durability: "single-host", queues }
    },
  }
}

function unsupportedOptions(options: QueueEnqueueOptions, rules: LocalQueueDeliveryRules) {
  return queueUnsupportedOptionsError(options, rules.rules, queueCapabilities(rules.rules, true))
}

export function createLocalQueueClient(engine: LocalQueueEngine, queue: string, defaultDatabase = false): LocalQueueClient {
  const round = engine.rules.rules === "vercel" || engine.rules.rules === "cloudflare" ? "ceil" : undefined
  return {
    driver: "local",
    native: engine,
    queue,
    async send(payload, options) {
      const normalized = normalizeQueueEnqueueInput(payload, options)
      const optionsError = unsupportedOptions(normalized.options, engine.rules)
      if (optionsError) return [optionsError, undefined]
      const [timeError, times] = readQueueTimes(normalized.options, round)
      if (timeError) return [timeError, undefined]
      const databaseError = queueIdempotencyPrerequisiteError(normalized.options, engine.rules.rules, defaultDatabase) ?? queueDedupeError(normalized.options, times, engine.rules.rules)
      if (databaseError) return [databaseError, undefined]
      const [error, ids] = await queueProviderResult("local", "send", () => engine.enqueue(queue, [{
        ...times,
        id: normalized.id,
        idempotencyKey: normalized.options.idempotencyKey,
        payload: normalized.payload,
      }]))
      if (error) return [error, undefined]
      return [undefined, { messageId: ids[0], status: ids[0] === normalized.id ? "queued" : "duplicate" }]
    },
    async sendBatch(items, options) {
      const removed = queueBatchOptionsError(engine.rules.rules, queueCapabilities(engine.rules.rules, true), options, items)
      if (removed) return [removed, undefined]
      const entries: LocalQueueEntry[] = []
      for (const item of items) {
        const retention = ("retention" in item ? item.retention : undefined) ?? (options && "retention" in options ? options.retention : undefined)
        // SAFETY: readQueueTimes() checks the value at runtime, and returns RUNTIME_DURATION_INVALID for a wrong one.
        const [timeError, times] = readQueueTimes({ delay: item.delay ?? options?.delay, retention: retention as Duration | undefined }, round)
        if (timeError) return [timeError, undefined]
        entries.push({ ...times, id: createQueueMessageId(), idempotencyKey: item.idempotencyKey, payload: item.payload })
      }
      const [error, ids] = await queueProviderResult("local", "send-batch", () => engine.enqueue(queue, entries))
      if (error) return [error, undefined]
      return [undefined, ids.map((messageId, index) => ({ messageId, status: messageId === entries[index]?.id ? "queued" : "duplicate" }))]
    },
  }
}

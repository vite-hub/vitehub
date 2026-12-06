import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { isQueueError, unsupportedQueueOperation } from "../errors.ts"
import { getQueueRuntimeConfig, getQueueRuntimeJobStore } from "../internal/runtime/state.ts"

import type { Result, ResultError } from "@vite-hub/runtime"
import type { Page } from "@vite-hub/runtime/grammar"
import type { QueueCapabilities } from "../internal/capabilities.ts"
import type { LocalQueueJob, LocalQueueJobDetail, QueueJobs, QueueJobsErrorCode, QueueJobStore } from "../types.ts"

/** The store of the local or postgres driver, or `undefined` when the active driver keeps no jobs that ViteHub reads. */
export async function loadQueueJobStore(): Promise<QueueJobStore | undefined> {
  const config = getQueueRuntimeConfig()
  if (config === false) throw queueErrorDiagnostics.QUEUE_DISABLED()
  if (config?.driver === "postgres") return await getQueueRuntimeJobStore()
  if (config?.driver === "local") return (await import("../internal/runtime/local-client.ts")).useLocalQueueEngine(config)
}

/** `QUEUE_JOBS_UNAVAILABLE` for the active driver. */
export function queueJobsUnavailable(): ResultError<"QUEUE_JOBS_UNAVAILABLE"> {
  const config = getQueueRuntimeConfig()
  return queueErrorDiagnostics.QUEUE_JOBS_UNAVAILABLE({ driver: getViteHubTestMode() ? "test" : config ? config.driver : "configured" })
}

type JobsResult<T> = Promise<Result<T, QueueJobsErrorCode>>

function jobNotFound(): ResultError<"QUEUE_JOB_NOT_FOUND"> {
  return queueErrorDiagnostics.QUEUE_JOB_NOT_FOUND()
}

/** The `jobs` of `useQueue(name)`: the stored jobs of one Queue, on drivers whose `capabilities.jobs` is `true`. */
export function namedQueueJobs(name: string, capabilities: () => QueueCapabilities): QueueJobs {
  async function withStore<T>(run: (store: QueueJobStore) => JobsResult<T>): JobsResult<T> {
    const flags = capabilities()
    if (!flags.jobs) return [unsupportedQueueOperation(flags, "jobs"), undefined]
    const store = getViteHubTestMode() ? undefined : await loadQueueJobStore()
    if (!store) return [queueJobsUnavailable(), undefined]
    try {
      return await run(store)
    }
    catch (error) {
      if (isQueueError(error, ["QUEUE_JOBS_CURSOR_INVALID"])) return [error, undefined]
      return [queueErrorDiagnostics.QUEUE_PROVIDER_FAILED({ cause: error, operation: "jobs", provider: store.provider }), undefined]
    }
  }

  async function ownJob(store: QueueJobStore, id: string): Promise<LocalQueueJobDetail | undefined> {
    const job = await store.job(id)
    return job?.queue === name ? job : undefined
  }

  return {
    clear: options => withStore(async store => [undefined, { cleared: await store.clear({ ...options, queue: name }) }]),
    get: id => withStore<LocalQueueJobDetail>(async (store) => {
      const job = await ownJob(store, id)
      return job ? [undefined, job] : [jobNotFound(), undefined]
    }),
    list: options => withStore(async (store) => {
      const page = await store.jobsPage({ ...options, queue: name })
      return [undefined, { cursor: page.cursor ?? null, items: page.jobs } satisfies Page<LocalQueueJob>]
    }),
    retry: id => withStore<LocalQueueJob>(async (store) => {
      if (!await ownJob(store, id)) return [jobNotFound(), undefined]
      const job = await store.retry(id)
      if (job === "missing") return [jobNotFound(), undefined]
      if (job === "running") return [queueErrorDiagnostics.QUEUE_JOB_RUNNING(), undefined]
      if (job === "duplicate") return [queueErrorDiagnostics.QUEUE_JOB_DUPLICATE(), undefined]
      return [undefined, job]
    }),
  }
}

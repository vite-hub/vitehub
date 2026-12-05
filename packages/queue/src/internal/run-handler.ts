import { parseDuration } from "@vite-hub/runtime"
import { runtimeErrorDiagnostics } from "@vite-hub/runtime/internal/error-diagnostics"
import { runInRunScopes } from "@vite-hub/runtime/internal/run-scope"

import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { checkQueueHandlerResponse } from "./handler-response.ts"
import { queueRetryPolicy } from "./retries.ts"
import { QueueRetryLater } from "./retry-later.ts"

import type { QueueDefinition, QueueJob, QueueJobRetryOptions } from "../types.ts"

type QueueJobInput = Omit<QueueJob, "retry" | "signal">

const defaultQueueTimeout = "15 minutes"
const maxTimerDelay = 2_147_483_647
const maxRetryDelaySeconds = 3600

function readRetryDelaySeconds({ delay }: QueueJobRetryOptions, queue: string): number {
  const seconds = typeof delay === "number" ? delay : parseDuration(delay, "delay") / 1000
  if (!Number.isFinite(seconds) || seconds < 0) throw runtimeErrorDiagnostics.RUNTIME_DURATION_INVALID({ option: "delay", value: String(delay) })
  if (seconds > maxRetryDelaySeconds) throw queueErrorDiagnostics.QUEUE_RETRY_DELAY_TOO_LONG({ delay: String(delay), queue })
  return Math.ceil(seconds)
}

/**
 * Runs one attempt of a Queue handler inside the run scopes and checks its HTTP response there, so a failed status or a
 * timeout drops the writes that the attempt staged, such as Workspace writes. When the Definition's `timeout` passes,
 * `job.signal` aborts and the attempt fails with `QUEUE_JOB_TIMEOUT`, so the provider frees the slot and retries the
 * job. When `claim` aborts, because the provider lost the job's claim to another worker, `job.signal` aborts with its
 * reason and the attempt fails the same way. A handler that ignores the signal keeps running in the background.
 *
 * When the handler calls `job.retry()` and returns, this returns a `QueueRetryLater` and ignores the handler's result.
 * The provider then runs the job again after its delay, with no error. When the job has no attempts left, the attempt
 * fails with `QUEUE_RETRY_EXHAUSTED` instead.
 */
export async function runQueueJob(definition: QueueDefinition, job: QueueJobInput, queue: string, claim?: AbortSignal): Promise<QueueRetryLater | undefined> {
  let retryLater: QueueRetryLater | undefined
  const retry = (options: QueueJobRetryOptions) => {
    retryLater = new QueueRetryLater(readRetryDelaySeconds(options, queue))
  }
  return await runInRunScopes(async () => {
    const result = await runWithTimeout(definition, { ...job, retry }, queue, claim)
    if (!retryLater) {
      checkQueueHandlerResponse(result)
      return undefined
    }
    const { limit } = queueRetryPolicy(definition.retries)
    if (job.attempts > limit) throw queueErrorDiagnostics.QUEUE_RETRY_EXHAUSTED({ attempts: job.attempts, queue })
    return retryLater
  })
}

async function runWithTimeout(definition: QueueDefinition, job: Omit<QueueJob, "signal">, queue: string, claim?: AbortSignal): Promise<unknown> {
  claim?.throwIfAborted()
  const timeout = definition.timeout ?? defaultQueueTimeout
  const deadline = performance.now() + Math.ceil(parseDuration(timeout, "timeout"))
  const controller = new AbortController()
  const abort = () => {
    const error = queueErrorDiagnostics.QUEUE_JOB_TIMEOUT({ queue, timeout: String(timeout) })
    controller.abort(error)
    return error
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    const arm = () => {
      timer = setTimeout(() => {
        if (performance.now() < deadline) return arm()
        reject(abort())
      }, Math.min(Math.max(Math.ceil(deadline - performance.now()), 1), maxTimerDelay))
      timer.unref?.()
    }
    arm()
  })
  const lost = new Promise<never>((_resolve, reject) => {
    claim?.addEventListener("abort", () => {
      controller.abort(claim.reason)
      reject(claim.reason)
    }, { once: true })
  })
  const run = (async () => {
    const result = await definition.handler({ ...job, signal: controller.signal })
    if (controller.signal.aborted) throw controller.signal.reason
    if (performance.now() >= deadline) throw abort()
    return result
  })()
  try {
    return await Promise.race([run, expired, lost])
  }
  finally {
    clearTimeout(timer)
  }
}

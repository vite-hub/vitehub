import { parseDuration } from "@vite-hub/runtime"
import { runInRunScopes } from "@vite-hub/runtime/internal/run-scope"

import { queueErrorDiagnostics } from "../error-diagnostics.ts"
import { checkQueueHandlerResponse } from "./handler-response.ts"

import type { QueueDefinition, QueueJob } from "../types.ts"

const defaultQueueTimeout = "15 minutes"
const maxTimerDelay = 2_147_483_647

/**
 * Runs one attempt of a Queue handler inside the run scopes and checks its HTTP response there, so a failed status or a
 * timeout drops the writes that the attempt staged, such as Workspace writes. When the Definition's `timeout` passes,
 * `job.signal` aborts and the attempt fails with `QUEUE_JOB_TIMEOUT`, so the provider frees the slot and retries the
 * job. When `claim` aborts, because the provider lost the job's claim to another worker, `job.signal` aborts with its
 * reason and the attempt fails the same way. A handler that ignores the signal keeps running in the background.
 */
export async function runQueueJob(definition: QueueDefinition, job: Omit<QueueJob, "signal">, queue: string, claim?: AbortSignal): Promise<void> {
  await runInRunScopes(async () => {
    checkQueueHandlerResponse(await runWithTimeout(definition, job, queue, claim))
  })
}

/** Runs one attempt of a Queue handler inside the run scopes, with its timeout. Returns what the handler returned. */
export function runQueueHandler(definition: QueueDefinition, job: Omit<QueueJob, "signal">, queue: string): Promise<unknown> {
  return runInRunScopes(() => runWithTimeout(definition, job, queue))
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

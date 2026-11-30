import { parseDuration } from "@vite-hub/runtime"
import { runInRunScopes } from "@vite-hub/runtime/internal/run-scope"

import { queueErrorDiagnostics } from "../error-diagnostics.ts"

import type { QueueDefinition, QueueJob } from "../types.ts"

const defaultQueueTimeout = "15 minutes"
const maxTimerDelay = 2_147_483_647

/**
 * Runs one attempt of a Queue handler. When the Definition's `timeout` passes, `job.signal` aborts and the attempt
 * fails with `QUEUE_JOB_TIMEOUT`, so the provider frees the slot and retries the job. A handler that ignores the
 * signal keeps running in the background. Returns what the handler returned.
 */
export async function runQueueHandler(definition: QueueDefinition, job: Omit<QueueJob, "signal">, queue: string): Promise<unknown> {
  const timeout = definition.timeout ?? defaultQueueTimeout
  const deadline = Date.now() + parseDuration(timeout, "timeout")
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_resolve, reject) => {
    const arm = () => {
      timer = setTimeout(() => {
        if (Date.now() < deadline) return arm()
        const error = queueErrorDiagnostics.QUEUE_JOB_TIMEOUT({ queue, timeout: String(timeout) })
        controller.abort(error)
        reject(error)
      }, Math.min(Math.max(deadline - Date.now(), 0), maxTimerDelay))
    }
    arm()
  })
  const run = runInRunScopes(() => definition.handler({ ...job, signal: controller.signal }))
  try {
    return await Promise.race([run, expired])
  }
  finally {
    clearTimeout(timer)
    run.catch(() => {})
  }
}

import { parseDuration } from "@vite-hub/runtime"

import { readQueueTimes } from "../duration.ts"
import { queueErrorDiagnostics } from "../error-diagnostics.ts"

import type { ResultError } from "@vite-hub/runtime"
import type { QueueCapabilities } from "./capabilities.ts"
import type { QueueDriver, QueueEnqueueOptions } from "../types.ts"

/** The error of a `delay` that is invalid or longer than `capabilities.delay.max`, or `undefined` when the delay is fine. */
export function queueDelayError(options: Pick<QueueEnqueueOptions, "delay">, capabilities: QueueCapabilities, queue: string, driver: QueueDriver): ResultError<"QUEUE_DELAY_TOO_LONG" | "RUNTIME_DELAY_INVALID" | "RUNTIME_DURATION_INVALID"> | undefined {
  const [error, times] = readQueueTimes({ delay: options.delay })
  if (error) return error
  const max = capabilities.delay.max
  if (max === false || times.delaySeconds === undefined) return
  if (times.delaySeconds * 1000 > parseDuration(max)) return queueErrorDiagnostics.QUEUE_DELAY_TOO_LONG({ driver, max, queue })
}

import { parseDuration } from "@vite-hub/runtime/duration"
import { normalizeRetries, retryDelayMs } from "@vite-hub/runtime/grammar"

import type { Duration } from "@vite-hub/runtime/duration"
import type { ResolvedRetries, Retries } from "@vite-hub/runtime/grammar"

export interface AttemptPolicy {
  retries: ResolvedRetries
  timeoutMs?: number
}

export interface AttemptOptions {
  retries?: Retries
  timeout?: Duration
}

export interface AttemptInput {
  attempt: number
  signal: AbortSignal
}

const noRetries: ResolvedRetries = { backoff: "constant", delayMs: 0, limit: 0 }

export function resolveAttemptPolicy(options: AttemptOptions): AttemptPolicy {
  const retries = options.retries === undefined ? noRetries : normalizeRetries(options.retries)
  return options.timeout === undefined ? { retries } : { retries, timeoutMs: parseDuration(options.timeout, "timeout") }
}

function timeoutError(timeoutMs: number): Error {
  const error = new Error(`The Schedule attempt ran longer than its timeout of ${timeoutMs} ms.`)
  error.name = "ScheduleTimeoutError"
  return error
}

export async function runAttempts<T>(
  policy: AttemptPolicy,
  attempt: (input: AttemptInput) => Promise<T>,
  onFailed?: (attempt: number, error: unknown, final: boolean) => Promise<void>,
  before?: (attempt: number) => Promise<void>,
): Promise<T> {
  for (let number = 1; ; number++) {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await before?.(number)
      const work = attempt({ attempt: number, signal: controller.signal })
      if (policy.timeoutMs === undefined) return await work
      const { timeoutMs } = policy
      work.catch(() => {})
      return await Promise.race([work, new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const error = timeoutError(timeoutMs)
          controller.abort(error)
          reject(error)
        }, timeoutMs)
      })])
    }
    catch (error) {
      controller.abort()
      const final = number > policy.retries.limit
      await onFailed?.(number, error, final)
      if (final) throw error
      await new Promise(resolve => setTimeout(resolve, retryDelayMs(policy.retries, number)))
    }
    finally {
      clearTimeout(timer)
      controller.abort()
    }
  }
}

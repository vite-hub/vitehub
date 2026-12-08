import { parseDuration } from "@vite-hub/runtime/duration"

import { emailProviderError } from "./provider.ts"

import type { EmailSendOptions } from "./types.ts"

const maxTimer = 2 ** 31 - 1

export function readTimeout(options: EmailSendOptions | undefined): number | undefined {
  return options?.timeout === undefined ? undefined : parseDuration(options.timeout, "timeout")
}

export async function runWithSendOptions<T>(
  options: EmailSendOptions | undefined,
  timeout: number | undefined,
  driver: () => string,
  retryable: () => boolean,
  run: (signal: AbortSignal | undefined, checkDeadline: () => void) => Promise<T>,
): Promise<T> {
  if (options?.signal === undefined && timeout === undefined) return await run(undefined, () => undefined)
  const controller = new AbortController()
  const start = performance.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  let expired = false
  const forward = () => controller.abort(options?.signal?.reason)
  const failure = () => expired
    ? emailProviderError(driver(), "TIMEOUT", `The ${driver()} Email send timed out.`, { retryable: retryable() })
    : emailProviderError(driver(), "CANCELLED", `The ${driver()} Email send was cancelled.`, { cause: controller.signal.reason, retryable: false })
  if (options?.signal?.aborted) {
    forward()
    throw failure()
  }
  const expire = () => {
    expired = true
    controller.abort(new DOMException("The send timed out.", "TimeoutError"))
  }
  const checkDeadline = () => {
    if (!controller.signal.aborted && timeout !== undefined && performance.now() - start >= timeout) expire()
    if (controller.signal.aborted) throw failure()
  }
  checkDeadline()
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener("abort", () => reject(failure()), { once: true })
  })
  options?.signal?.addEventListener("abort", forward, { once: true })
  if (timeout !== undefined) {
    const schedule = (remaining: number) => {
      timer = setTimeout(() => {
        const left = timeout - (performance.now() - start)
        if (left > 0) {
          schedule(left)
          return
        }
        expire()
      }, Math.min(maxTimer, Math.ceil(remaining)))
    }
    schedule(timeout)
  }
  try {
    const running = run(controller.signal, checkDeadline)
    running.catch(() => undefined)
    return await Promise.race([running, aborted])
  }
  finally {
    clearTimeout(timer)
    options?.signal?.removeEventListener("abort", forward)
  }
}

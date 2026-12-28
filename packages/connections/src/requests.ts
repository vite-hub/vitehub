import { parseDuration } from "@vite-hub/runtime"

import { connectionsErrorDiagnostics } from "./error-diagnostics.ts"
import type { ConnectionRequestPolicy } from "./types.ts"

const DEFAULT_ATTEMPTS = 3
const DEFAULT_DELAY_MS = 250
const DEFAULT_METHODS = ["GET", "HEAD", "OPTIONS"]
const MAX_TIMER_MS = 2 ** 31 - 1

interface Bucket {
  intervalMs?: number
  nextAt: number
  pausedUntil: number
}

/** A Connection's `requests` policy with its defaults applied. */
export interface ResolvedRequestPolicy {
  attempts: number
  bucket: Bucket
  delayMs: number
  intervalMs: number
  methods: readonly string[]
  minPauseMs: number
  retry: boolean
  timeoutMs?: number
}

export type RequestScheduler = ReturnType<typeof createRequestScheduler>

function scheduleLongTimeout(ms: number, onTimeout: () => void, unref = false): () => void {
  const deadline = performance.now() + ms
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (delay: number) => {
    timer = setTimeout(wake, Math.min(delay, MAX_TIMER_MS))
    if (unref && typeof timer === "object" && "unref" in timer) timer.unref()
  }
  const wake = () => {
    if (stopped) return
    const remaining = deadline - performance.now()
    if (remaining > 0) {
      arm(remaining)
      return
    }
    stopped = true
    timer = undefined
    onTimeout()
  }
  arm(ms)
  return () => {
    stopped = true
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  signal?.throwIfAborted()
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      stop()
      reject(signal?.reason)
    }
    const stop = scheduleLongTimeout(ms, () => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    })
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function retryAfterMs(response: Response): number {
  const value = response.headers.get("retry-after")?.trim()
  if (!value) return 0
  if (/^\d+$/.test(value)) return Number(value) * 1000
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined)
}

/**
 * Pace, retry, and time out provider requests by the provider `requests` policy.
 * Connections with the same `bucket` share one request schedule and one 429 pause.
 * One scheduler belongs to one Connections runtime.
 */
export function createRequestScheduler() {
  const buckets = new Map<string, Bucket>()
  const redirectedResponses = new WeakSet<Response>()

  function wasRedirected(response: Response): boolean {
    return response.redirected || redirectedResponses.has(response)
  }

  function resolve(name: string, requests: ConnectionRequestPolicy): ResolvedRequestPolicy {
    const key = requests.bucket ?? name
    let bucket = buckets.get(key)
    if (!bucket) buckets.set(key, bucket = { nextAt: 0, pausedUntil: 0 })
    const rate = requests.rate
    const intervalMs = !rate ? 0 : "interval" in rate ? parseDuration(rate.interval, "requests.rate.interval") : parseDuration(rate.per, "requests.rate.per") / rate.limit
    if (bucket.intervalMs === undefined) bucket.intervalMs = intervalMs
    else if (Math.abs(bucket.intervalMs - intervalMs) > Number.EPSILON * Math.max(1, Math.abs(bucket.intervalMs), Math.abs(intervalMs)) * 8) {
      throw connectionsErrorDiagnostics.CONNECTIONS_INVALID_DEFINITION({ bucket: key, problem: "request-bucket" })
    }
    const retry = requests.retry
    return {
      attempts: retry ? retry.attempts ?? DEFAULT_ATTEMPTS : 1,
      bucket,
      delayMs: retry?.delay === undefined ? DEFAULT_DELAY_MS : parseDuration(retry.delay, "requests.retry.delay"),
      intervalMs: bucket.intervalMs,
      methods: (retry?.methods ?? DEFAULT_METHODS).map(method => method.toUpperCase()),
      minPauseMs: retry?.on429?.minDelay === undefined ? 0 : parseDuration(retry.on429.minDelay, "requests.retry.on429.minDelay"),
      retry: retry !== undefined,
      timeoutMs: requests.timeout === undefined ? undefined : parseDuration(requests.timeout, "requests.timeout"),
    }
  }

  async function slot(policy: ResolvedRequestPolicy, signal: AbortSignal | undefined): Promise<void> {
    const { bucket } = policy
    for (;;) {
      signal?.throwIfAborted()
      const now = Date.now()
      const start = Math.max(now, bucket.nextAt, bucket.pausedUntil)
      bucket.nextAt = start + policy.intervalMs
      await sleep(start - now, signal)
      if (Date.now() >= bucket.pausedUntil) return
    }
  }

  async function attempt(policy: ResolvedRequestPolicy, init: RequestInit, dispatch: (init: RequestInit) => Promise<Response>): Promise<{ response: Response, stop: () => void }> {
    if (policy.timeoutMs === undefined) return { response: await dispatch(init), stop: () => undefined }
    const timeout = new AbortController()
    const ms = policy.timeoutMs
    const stop = scheduleLongTimeout(ms, () => timeout.abort(new DOMException(`The provider request timed out after ${ms} ms.`, "TimeoutError")), true)
    const signal = init.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal
    try {
      const response = await dispatch({ ...init, signal })
      if (!response.body) {
        stop()
        return { response, stop: () => undefined }
      }
      const reader = response.body.getReader()
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await reader.read()
            if (chunk.done) {
              stop()
              controller.close()
            }
            else controller.enqueue(chunk.value)
          }
          catch (error) {
            stop()
            controller.error(error)
          }
        },
        async cancel(reason) {
          stop()
          await reader.cancel(reason)
        },
      })
      const wrapped = new Response(body, response)
      if (response.redirected) redirectedResponses.add(wrapped)
      return { response: wrapped, stop }
    }
    catch (error) {
      stop()
      throw error
    }
  }

  async function send(policy: ResolvedRequestPolicy, init: RequestInit, dispatch: (init: RequestInit) => Promise<Response>, write?: { redirected: boolean }): Promise<Response> {
    const signal = init.signal ?? undefined
    const retryable = policy.methods.includes((init.method ?? "GET").toUpperCase())
    for (let count = 1; ; count += 1) {
      await slot(policy, signal)
      const last = count >= policy.attempts
      const backoff = policy.delayMs * 2 ** (count - 1)
      let result: Awaited<ReturnType<typeof attempt>>
      try {
        result = await attempt(policy, init, dispatch)
      }
      catch (error) {
        signal?.throwIfAborted()
        if (last || !retryable || write?.redirected) throw error
        await sleep(backoff, signal)
        continue
      }
      const { response, stop } = result
      if (write?.redirected) return response
      if (response.status === 429) {
        const pause = Math.max(policy.minPauseMs, retryAfterMs(response) || (policy.retry ? backoff : 0))
        policy.bucket.pausedUntil = Math.max(policy.bucket.pausedUntil, Date.now() + pause)
        if (last) return response
      }
      else if (last || !retryable || response.status < 500) {
        return response
      }
      stop()
      await discard(response)
      if (response.status !== 429) await sleep(backoff, signal)
    }
  }

  return { resolve, send, wasRedirected }
}

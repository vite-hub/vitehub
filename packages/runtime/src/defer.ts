import { resolveWaitUntil } from "@vite-hub/internal/runtime/cloudflare-env"

import type { MaybePromise } from "./core.ts"

/** The options of {@link defer}. */
export interface DeferOptions {
  /** What the task does, for the log, such as `queue "emails" send`. */
  label: string
  /** Runs when the task fails, after the log. A failure of the hook goes to the log too. */
  onError?: (error: unknown) => MaybePromise<unknown>
}

type WaitUntil = (promise: Promise<unknown>) => void

function standardWaitUntil(event: unknown): WaitUntil | undefined {
  if (typeof event !== "object" || event === null || !("~standard" in event)) return undefined
  const standard = event["~standard"]
  const waitUntil: unknown = typeof standard === "object" && standard !== null ? Reflect.get(standard, "waitUntil") : undefined
  return typeof waitUntil === "function" ? (promise: Promise<unknown>) => Reflect.apply(waitUntil, standard, [promise]) : undefined
}

/**
 * Starts `task` now and keeps the request alive until it ends, through the `waitUntil` of `event`. It does not throw:
 * a failure goes to the log and to `onError`. `event` is the request event or the `Request`. On a host without
 * `waitUntil`, the task still runs. Await the returned promise in a test or in a script.
 *
 * ```ts
 * defer(event, () => sendWelcomeEmail(user), { label: "welcome email" })
 * ```
 */
export function defer(event: unknown, task: () => MaybePromise<unknown>, options: DeferOptions): Promise<void> {
  const fail = async (error: unknown) => {
    console.error(`[vitehub] Deferred ${options.label} failed`, error)
    try {
      await options.onError?.(error)
    }
    catch (hookError) {
      console.error(`[vitehub] onError of deferred ${options.label} failed`, hookError)
    }
  }
  const promise = new Promise<unknown>(resolve => resolve(task())).then(() => undefined, fail)
  const waitUntil = standardWaitUntil(event) ?? resolveWaitUntil(event)
  waitUntil?.(promise)
  return promise
}

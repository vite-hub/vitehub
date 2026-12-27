import { invariantError } from "@vite-hub/internal/invariant"

import type { WorkflowProviderContext } from "../types.ts"

interface InlinePlaces {
  active: number
  waiting: Array<() => void>
}

const inlinePlaces = new Map<string, InlinePlaces>()
const retryDelay = { first: 1_000, max: 60_000 }
const slotStepOptions = { retries: { backoff: "exponential", delayMs: 1_000, limit: 5 } } as const

/** @internal Sets the wait between two tries of a run that waits for a place. Tests shorten it. */
export function setWorkflowConcurrencyRetryDelay(first: number, max = first): void {
  retryDelay.first = first
  retryDelay.max = max
}

/** @internal Forgets the inline places. Tests call it between cases. */
export function resetInlineWorkflowConcurrency(): void {
  inlinePlaces.clear()
}

async function takeInlinePlace(name: string, limit: number, signal?: AbortSignal): Promise<() => void> {
  signal?.throwIfAborted()
  let places = inlinePlaces.get(name)
  if (!places) inlinePlaces.set(name, places = { active: 0, waiting: [] })
  const state = places
  if (state.active < limit) state.active++
  else {
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal?.removeEventListener("abort", onAbort)
        resolve()
      }
      const onAbort = () => {
        const index = state.waiting.indexOf(wake)
        if (index !== -1) state.waiting.splice(index, 1)
        reject(signal?.reason)
      }
      state.waiting.push(wake)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
  }
  let released = false
  return () => {
    if (released) return
    released = true
    const next = state.waiting.shift()
    if (next) return next()
    state.active--
    if (state.active === 0 && inlinePlaces.get(name) === state) inlinePlaces.delete(name)
  }
}

/**
 * Runs `run` when the Workflow has a free place for this run. Without `context.slots`, the places are in the memory of
 * this process. A durable run asks its store in a step and sleeps between tries, so a waiting run holds no server. It
 * frees its place in a step after `run` ends. When the run fails, the store frees the place the next time it counts,
 * because it drops runs that ended.
 *
 * Each execution takes a lease on the place with `enter()` before `run`, renews it four times per lease while `run` runs,
 * and clears it with `leave()` when `run` stops, also when the provider parks the run with an error to sleep or wait.
 * The store keeps the place of a canceled run only while the lease runs, so a canceled body that still runs keeps its
 * place, and the place frees itself when the server that runs the body stops. When `enter()` finds no place, another run
 * took it after a cancel or after `release()`, so the run asks again. A canceled run cannot: the provider refuses its
 * next step, and its body never starts. A run that replays after its release step finds its released place with
 * `enter()`, so it does not ask again. An error of a renewal or of `leave()` never replaces the result, the error, or
 * the park signal of `run`: the run logs it, and a lease that stays ends after one lease window.
 */
export async function runInWorkflowPlace<TResult>(
  context: WorkflowProviderContext,
  limit: number | undefined,
  run: () => Promise<TResult>,
): Promise<TResult> {
  if (limit === undefined) return await run()

  const { slots, step } = context
  if (!slots) {
    const release = await takeInlinePlace(context.name, limit, context.signal)
    try {
      context.signal?.throwIfAborted()
      return await run()
    }
    finally {
      release()
    }
  }
  if (!step) throw invariantError(`The ${context.driver} runner passed the store that counts the runs of the Workflow ${JSON.stringify(context.name)} without its step primitives.`)
  for (let attempt = 1; ; attempt++) {
    const admitted = await step.do(`vitehub-concurrency-${attempt}`, slotStepOptions, async () => await slots.acquire(limit))
    if (admitted && await slots.enter()) break
    if (admitted) continue
    await step.sleep(`vitehub-concurrency-wait-${attempt}`, Math.min(retryDelay.first * 2 ** (attempt - 1), retryDelay.max))
  }
  const warn = (action: string) => (error: unknown) => console.warn(`[vitehub:workflow] The run ${JSON.stringify(context.id)} of the Workflow ${JSON.stringify(context.name)} could not ${action} its concurrency lease.`, error)
  let renewal: Promise<unknown> = Promise.resolve()
  const lease = slots.lease
  const heartbeat = lease === undefined ? undefined : setInterval(() => renewal = renewal.then(() => slots.enter()).catch(warn("renew")), lease / 4)
  try {
    const result = await run()
    await step.do("vitehub-concurrency-release", slotStepOptions, async () => {
      await slots.release()
      return null
    })
    return result
  }
  finally {
    clearInterval(heartbeat)
    await renewal
    await slots.leave().catch(warn("clear"))
  }
}

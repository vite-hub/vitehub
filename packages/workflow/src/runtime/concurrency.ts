import { invariantError } from "@vite-hub/internal/invariant"

import type { WorkflowProviderContext } from "../types.ts"

interface InlinePlaces {
  active: number
  waiting: Array<() => void>
}

const inlinePlaces = new Map<string, InlinePlaces>()
const retryDelay = { first: 1_000, max: 60_000 }
const slotStepOptions = { retries: { backoff: "exponential", delay: "1 second", limit: 5 } } as const

/** @internal Sets the wait between two tries of a run that waits for a place. Tests shorten it. */
export function setWorkflowConcurrencyRetryDelay(first: number, max = first): void {
  retryDelay.first = first
  retryDelay.max = max
}

/** @internal Forgets the inline places. Tests call it between cases. */
export function resetInlineWorkflowConcurrency(): void {
  inlinePlaces.clear()
}

async function takeInlinePlace(name: string, limit: number): Promise<() => void> {
  let places = inlinePlaces.get(name)
  if (!places) inlinePlaces.set(name, places = { active: 0, waiting: [] })
  const state = places
  if (state.active < limit) state.active++
  else await new Promise<void>(resolve => state.waiting.push(resolve))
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
 * Runs `run` when the Workflow has a free place for this run. A durable run asks its store in a step and sleeps between
 * tries, so a waiting run holds no server. It frees its place in a step after `run` ends. When the run fails, the store
 * frees the place the next time it counts, because it drops runs that ended.
 *
 * Each execution marks the place with `enter()` before `run` and clears the mark with `leave()` when `run` stops, also
 * when the provider parks the run with an error to sleep or wait. The store keeps the place of a canceled run only while
 * the mark is set. When `enter()` finds no place, another run took it after a cancel or after `release()`, so the run asks
 * again. A canceled run cannot: the provider refuses its next step, and its body never starts. An error of `leave()`
 * never replaces the result, the error, or the park signal of `run`: a mark that stays keeps the place of a canceled run
 * only until the hold of the store ends.
 */
export async function runInWorkflowPlace<TResult>(
  context: WorkflowProviderContext,
  limit: number | undefined,
  run: () => Promise<TResult>,
): Promise<TResult> {
  if (limit === undefined) return await run()

  const step = context.step
  if (!step?.do) {
    const release = await takeInlinePlace(context.name, limit)
    try {
      return await run()
    }
    finally {
      release()
    }
  }

  const slots = context.slots
  if (!slots || !step.sleep) throw invariantError(`The ${context.provider} runner started the Workflow ${JSON.stringify(context.name)} without the store that counts its runs.`)
  for (let attempt = 1; ; attempt++) {
    const admitted = await step.do(`vitehub-concurrency-${attempt}`, slotStepOptions, async () => await slots.acquire(limit))
    if (admitted && await slots.enter()) break
    if (admitted) continue
    await step.sleep(`vitehub-concurrency-wait-${attempt}`, Math.min(retryDelay.first * 2 ** (attempt - 1), retryDelay.max))
  }
  try {
    const result = await run()
    await step.do("vitehub-concurrency-release", slotStepOptions, async () => {
      await slots.release()
      return null
    })
    return result
  }
  finally {
    await slots.leave().catch(() => {})
  }
}

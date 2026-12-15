// @vitest-environment happy-dom
import { expect, it, vi } from "vitest"
import { effectScope, nextTick, ref } from "vue"

import { useAdjacentQueries } from "../src/vue.ts"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

it("prepares reads in both directions and steps from the latest target", async () => {
  const scope = effectScope()
  const current = ref("b")
  const slots = ref(1)
  const loads: string[] = []
  const first = deferred()
  const window = scope.run(() => useAdjacentQueries({
    items: () => ["a", "b", "c", "d", "e"],
    current: () => current.value,
    key: item => item,
    queries: key => [{ key, load: async () => {
      loads.push(key)
      if (key === "c") await first.promise
    } }],
    concurrency: () => slots.value,
  }))!
  await nextTick()
  expect(loads).toEqual(["c"])
  first.resolve()
  await vi.waitFor(() => expect(loads).toEqual(["c", "a", "d", "e"]))
  expect(window.step(1)).toBe("c")
  expect(window.step(1)).toBe("d")
  current.value = "d"
  window.settle()
  await vi.waitFor(() => expect(loads.at(-1)).toBe("b"))
  slots.value = 0
  window.refresh()
  await nextTick()
  expect(loads).toHaveLength(5)
  scope.stop()
})

it("cancels unused reads but keeps the new foreground request alive", async () => {
  const scope = effectScope()
  const signals = new Map<string, AbortSignal>()
  const pending = deferred()
  const window = scope.run(() => useAdjacentQueries({
    items: () => ["a", "b", "c", "d"],
    current: () => "b",
    key: item => item,
    limit: 2,
    queries: key => [{ key, load: async (signal) => {
      signals.set(key, signal)
      await pending.promise
    } }],
  }))!
  await nextTick()
  window.step(1)
  await nextTick()
  expect(signals.get("a")?.aborted).toBe(true)
  expect(signals.get("c")?.aborted).toBe(false)
  scope.stop()
  expect(signals.get("c")?.aborted).toBe(true)
  pending.resolve()
})

it("replaces a read invalidated while still loading", async () => {
  const scope = effectScope()
  const pending = deferred()
  const load = vi.fn(() => pending.promise)
  const review = scope.run(() => useAdjacentQueries({
    items: () => ["a", "b"], current: () => "a", key: item => item,
    queries: key => [{ key, load }],
  }))!
  await nextTick()
  review.refresh()
  await nextTick()
  expect(load).toHaveBeenCalledTimes(1)
  pending.resolve()
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  scope.stop()
})

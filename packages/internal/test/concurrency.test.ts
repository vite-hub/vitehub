import { setImmediate } from "node:timers/promises"

import { expect, it } from "vitest"

import { mapWithLimit } from "../src/concurrency.ts"

it("keeps input order and runs at most the limit at once", async () => {
  let running = 0
  let peak = 0
  const items = Array.from({ length: 50 }, (_, index) => index)

  const results = await mapWithLimit(items, 4, async (item, index) => {
    peak = Math.max(peak, ++running)
    await setImmediate()
    running--
    return `${index}:${item}`
  })

  expect(results).toEqual(items.map(item => `${item}:${item}`))
  expect(peak).toBe(4)
  await expect(mapWithLimit([], 4, async item => item)).resolves.toEqual([])
})

it("stops scheduling on the first failure and waits for active calls, even if the rejection has no reason", async () => {
  const started: number[] = []
  const finished: number[] = []
  const batch = mapWithLimit([0, 1, 2, 3], 3, async (item) => {
    started.push(item)
    if (item === 0) return Promise.reject()
    await setImmediate()
    finished.push(item)
    if (item === 1) throw new Error("later failure")
  })

  await expect(batch).rejects.toBeUndefined()
  expect(started).toEqual([0, 1, 2])
  expect(finished).toEqual([1, 2])
})

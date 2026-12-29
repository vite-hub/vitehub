// @vitest-environment happy-dom
import { expect, it, vi } from "vitest"
import { effectScope, markRaw, nextTick, reactive, ref, shallowReactive } from "vue"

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

it("follows the first match after stepping, editing and reordering", () => {
  const scope = effectScope()
  const rows = ref(["a", "b", "c", "d"].map(id => ({ id })))
  const current = ref<string | undefined>("b")
  const nav = scope.run(() => useAdjacentQueries({
    items: () => rows.value,
    current: () => current.value,
    key: row => row.id,
    queries: () => [],
  }))!
  expect(nav.step(1)?.id).toBe("c")
  rows.value[0]!.id = "c"
  expect(nav.adjacent(1)?.id).toBe("b")
  rows.value.reverse()
  expect(nav.adjacent(-1)?.id).toBe("d")
  rows.value = [{ id: "new" }, { id: "c" }]
  expect(nav.step(-1)?.id).toBe("new")
  current.value = "missing"
  nav.settle()
  expect(nav.adjacent(0)).toBeUndefined()
  expect(nav.adjacent(1)?.id).toBe("new")
  current.value = undefined
  expect(nav.step(-1)).toBeUndefined()
  rows.value = []
  expect(nav.step(1)).toBeUndefined()
  scope.stop()
})

it("isolates lists with the same keys", () => {
  const scope = effectScope()
  function list(account: string) {
    const rows = reactive([{ id: "0", account }, { id: "1", account }])
    return scope.run(() => useAdjacentQueries({
      items: () => rows, current: () => "0",
      key: row => row.id, queries: () => [],
    }))!
  }
  const first = list("a")
  const second = list("b")
  expect(first.step(1)).toEqual({ id: "1", account: "a" })
  expect(second.adjacent(0)).toEqual({ id: "0", account: "b" })
  scope.stop()
})

it("rescans after untracked row edits when the target changes", () => {
  for (const rows of [
    [{ id: "a" }, { id: "b" }],
    shallowReactive([{ id: "a" }, { id: "b" }]),
    reactive([markRaw({ id: "a" }), { id: "b" }]),
  ]) {
    const scope = effectScope()
    const nav = scope.run(() => useAdjacentQueries({
      items: () => rows, current: () => "a", key: row => row.id, queries: () => [],
    }))!
    expect(nav.step(1)).toBe(rows[1])
    rows[0]!.id = "b"
    expect(nav.adjacent(0)).toBe(rows[0])
    scope.stop()
  }
})

it.each([
  shallowReactive({ meta: { id: "a" } }),
  { meta: markRaw({ id: "a" }) },
])("finds the first duplicate after an untracked nested edit (%#)", (first) => {
  const scope = effectScope()
  const rows = reactive([first, { meta: { id: "b" } }, { meta: { id: "c" } }])
  const nav = scope.run(() => useAdjacentQueries({
    items: () => rows, current: () => "a", key: row => row.meta.id, queries: () => [],
  }))!
  expect(nav.step(1)).toBe(rows[1])
  rows[0]!.meta.id = "b"
  expect(nav.adjacent(0)).toBe(rows[0])
  scope.stop()
})

it("reevaluates keys that depend on state outside Vue when the target changes", () => {
  const scope = effectScope()
  const rows = reactive(["a", "b", "c"])
  const aliases = new Map<string, string>()
  const nav = scope.run(() => useAdjacentQueries({
    items: () => rows, current: () => "a", key: row => aliases.get(row) ?? row, queries: () => [],
  }))!
  expect(nav.step(1)).toBe("b")
  aliases.set("a", "b")
  expect(nav.adjacent(0)).toBe("a")
  scope.stop()
})

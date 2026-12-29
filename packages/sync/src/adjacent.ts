/**
 * Schedules speculative reads in navigation order. One instance belongs to one list and
 * account. The caller supplies only side-effect-free reads and owns the displayed item.
 * Deep reactive lists cache keys through the requested row and a short lookahead.
 * Plain and shallow lists need a fresh scan because row edits can bypass Vue.
 */
import { computed, isReactive, isShallow, onScopeDispose, shallowRef, watchEffect } from "vue"

export interface AdjacentQuery {
  key: string
  load: (signal: AbortSignal) => Promise<unknown>
}

export interface AdjacentOptions<Item> {
  items: () => readonly Item[]
  current: () => string | undefined
  key: (item: Item) => string
  queries: (item: Item) => readonly AdjacentQuery[]
  /** Number of rows to prepare, nearest first. */
  limit?: number
  /** Set to zero to pause background work. */
  concurrency?: () => number
}

/** Prepare adjacent reads and step from the last requested item, even before navigation finishes. */
export function useAdjacentQueries<Item>(options: AdjacentOptions<Item>) {
  const direction = shallowRef(1)
  const target = shallowRef<string>()
  const rows = computed(options.items)
  const lookup = computed(() => {
    const items = rows.value
    const scan = (key: string) => items.findIndex(row => options.key(row) === key)
    if (!isReactive(items) || isShallow(items)) return scan
    function readKeys(through: string) {
      return computed(() => {
        const keys: string[] = []
        let end = Infinity
        items.some(row => {
          if (row !== null && typeof row === "object" && !isReactive(row)) return true
          const key = options.key(row)
          keys.push(key)
          if (key === through && end === Infinity) end = keys.length + 64
          return keys.length === end
        })
        return keys.length === end || keys.length === items.length ? keys : undefined
      })
    }
    let prefix: ReturnType<typeof readKeys> | undefined
    return (key: string) => {
      if (prefix) {
        const keys = prefix.value
        if (!keys) return scan(key)
        const index = keys.indexOf(key)
        if (index >= 0 || keys.length === items.length) return index
      }
      prefix = readKeys(key)
      return prefix.value?.indexOf(key) ?? scan(key)
    }
  })
  const at = computed(() => {
    const key = target.value ?? options.current()
    return key === undefined ? -1 : lookup.value(key)
  })
  const adjacent = (by: number) => rows.value[at.value + by]
  function step(by: -1 | 1) {
    const item = adjacent(by)
    if (item !== undefined) {
      direction.value = by
      target.value = options.key(item)
    }
    return item
  }

  const running = new Map<string, AbortController>()
  const done = new Set<string>()
  let invalidation = 0
  let queued: AdjacentQuery[] = []
  let slots = 0
  function pump() {
    while (running.size < slots && queued.length) {
      const query = queued.shift()!
      const started = invalidation
      const controller = new AbortController()
      running.set(query.key, controller)
      void Promise.resolve().then(() => query.load(controller.signal)).then(() => {
        if (started === invalidation && !controller.signal.aborted) done.add(query.key)
      }, () => done.delete(query.key)).finally(() => {
        running.delete(query.key)
        if (controller.signal.aborted || started !== invalidation) generation.value++
        pump()
      })
    }
  }

  function cancel() {
    queued = []
    for (const controller of running.values()) controller.abort()
  }

  const generation = shallowRef(0)
  if (typeof window !== "undefined") {
    watchEffect(() => {
      void generation.value
      slots = options.concurrency?.() ?? 2
      const wanted = new Map<string, AdjacentQuery>()
      const secondary: AdjacentQuery[] = []
      const count = rows.value.length
      const start = Math.max(0, at.value)
      let left = options.limit ?? 4
      for (let distance = at.value < 0 ? 0 : 1; slots && distance < count && left > 0; distance++) {
        const offset = distance * direction.value
        for (const index of distance ? [start + offset, start - offset] : [start]) {
          const item = rows.value[index]
          if (item === undefined || left <= 0) continue
          left--
          const [first, ...rest] = options.queries(item)
          if (first) wanted.set(first.key, first)
          secondary.push(...rest)
        }
        if (distance === 1) {
          for (const query of secondary.splice(0)) wanted.set(query.key, query)
        }
      }
      for (const query of secondary) wanted.set(query.key, query)
      for (const key of done) if (!wanted.has(key)) done.delete(key)
      const active = adjacent(0)
      const foreground = new Set(active === undefined ? [] : options.queries(active).map(query => query.key))
      for (const [key, controller] of running) {
        if (!wanted.has(key) && !foreground.has(key)) controller.abort()
      }
      queued = [...wanted.values()].filter(query => !running.has(query.key) && !done.has(query.key) && !foreground.has(query.key))
      pump()
    })
    onScopeDispose(cancel)
  }
  return {
    adjacent,
    step,
    settle: () => { target.value = undefined },
    refresh() {
      invalidation++
      done.clear()
      generation.value++
    },
  }
}

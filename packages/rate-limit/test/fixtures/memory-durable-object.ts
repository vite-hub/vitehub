import { createRateLimitCounter } from "../../src/internal/durable-object-counter.ts"

import type { RateLimitDurableObjectNamespace } from "../../src/drivers/durable-object.ts"
import type { RateLimitCounter, RateLimitCounterState } from "../../src/internal/durable-object-counter.ts"

/** Runs one `ViteHubRateLimit` counter for each object name in memory, like the Durable Object namespace binding. */
export function memoryDurableObjects(now: () => number = Date.now): RateLimitDurableObjectNamespace {
  const objects = new Map<string, RateLimitCounter>()
  let ids = 0
  return {
    get: (name: never) => {
      let counter = objects.get(name)
      if (!counter) {
        let state: RateLimitCounterState = { fixed: [], sliding: [] }
        counter = createRateLimitCounter({
          clear: () => { state = { fixed: [], sliding: [] } },
          read: () => structuredClone(state),
          setAlarm: () => {},
          write: (next) => { state = structuredClone(next) },
        }, { newId: () => String(++ids), now })
        objects.set(name, counter)
      }
      return counter
    },
    idFromName: name => name,
  }
}

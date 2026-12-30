import { aggregate, aggregateFunnel } from "../aggregate.ts"

import type { AnalyticsDriver, AnalyticsEvent } from "../types.ts"

const maxEvents = 10_000

/** Keeps the last 10,000 events in the memory of this process, for tests and for an app without a store in `vite dev`. */
export function createMemoryAnalyticsDriver(): AnalyticsDriver {
  let events: AnalyticsEvent[] = []
  let oldest = 0
  function ordered() {
    if (oldest !== 0) {
      events = events.slice(oldest).concat(events.slice(0, oldest))
      oldest = 0
    }
    return events
  }
  const salt = crypto.randomUUID()
  return {
    name: "memory",
    write: async (added) => {
      if (added.length >= maxEvents) {
        events = added.slice(-maxEvents)
        oldest = 0
        return
      }
      for (const event of added) {
        if (events.length < maxEvents) events.push(event)
        else {
          events[oldest] = event
          oldest = (oldest + 1) % maxEvents
        }
      }
    },
    salt: async day => `${salt}:${day}`,
    query: async query => aggregate(ordered(), query),
    funnel: async query => aggregateFunnel(ordered(), query),
    deleteUser: async (user) => { events = events.map(event => event.user === user ? { ...event, user: null } : event) },
  }
}

export default createMemoryAnalyticsDriver

import { aggregate, aggregateFunnel, aggregateNames } from "../aggregate.ts"

import type { AnalyticsDriver, AnalyticsEvent } from "../types.ts"

const maxEvents = 10_000

/** Keeps the last 10,000 events in the memory of this process, for tests and for an app without a store in `vite dev`. */
export function createMemoryAnalyticsDriver(): AnalyticsDriver {
  let events: AnalyticsEvent[] = []
  const salt = crypto.randomUUID()
  return {
    name: "memory",
    write: async (added) => { events = [...events, ...added].slice(-maxEvents) },
    salt: async day => `${salt}:${day}`,
    query: async query => aggregate(events, query),
    funnel: async query => aggregateFunnel(events, query),
    names: async range => aggregateNames(events, range),
    deleteUser: async (user) => { events = events.map(event => event.user === user ? { ...event, user: null } : event) },
  }
}

export default createMemoryAnalyticsDriver

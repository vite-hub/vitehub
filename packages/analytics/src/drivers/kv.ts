import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { parseDuration } from "@vite-hub/runtime"

import { aggregate, aggregateFunnel } from "../aggregate.ts"
import { analyticsErrors } from "../errors.ts"

import type { AnalyticsDriver, AnalyticsEvent, AnalyticsRange } from "../types.ts"
import type { KVStorage } from "@vite-hub/kv"
import type { Duration, Result } from "@vite-hub/runtime"

export interface KVAnalyticsOptions {
  /** How long to keep events. Default `"90d"`. */
  retention?: Duration
}

/** The signed-in keys and unsettled anonymous keys that one read may load. Past it, a read fails instead of counting a part of the events. */
export const maxKeys = 2_000

const prefix = "vitehub:analytics:"
const dayMs = 86_400_000
const settledMs = 3_600_000

async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const [error, data] = await result
  if (error) throw error
  return data
}

function toEvents(value: unknown): AnalyticsEvent[] {
  // SAFETY: Only this driver writes the keys below its prefix, and an expired key reads as null.
  return (value ?? []) as AnalyticsEvent[]
}

function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10)
}

function daysOf(range: AnalyticsRange): string[] {
  const days: string[] = []
  for (let start = Math.floor(range.since / dayMs) * dayMs; start < range.until; start += dayMs) days.push(dayOf(start))
  return days
}

/**
 * Each key holds events for one user so simultaneous deletions never rewrite the same batch.
 * Only anonymous batches can be joined. A stale reader must never copy a deleted ID back into KV.
 * Keep the original keys until expiry so concurrent reads work even when the joined key is too large
 * or is not visible yet.
 */
export function createKVAnalyticsDriver(kv: Pick<KVStorage, "capabilities" | "get" | "list" | "set" | "setIfAbsent">, options: KVAnalyticsOptions = {}): AnalyticsDriver {
  const retention = parseDuration(options.retention ?? "90d", "retention")
  const expiry = (day: string) => ({ expiresAt: new Date(Date.parse(day) + dayMs + retention) })
  const dayKey = (day: string) => `${prefix}day:${day}`
  const readKey = async (key: string) => toEvents(await unwrap(kv.get(key)))

  const listParts = async (kind: "event" | "user", day: string, budget: { left: number }) => {
    const parts: { key: string, events: AnalyticsEvent[] }[] = []
    let cursor: string | undefined
    do {
      const page = await unwrap(kv.list({ prefix: `${prefix}${kind}:${day}:`, limit: 1000, values: true, ...cursor ? { cursor } : {} }))
      budget.left -= page.items.length
      if (budget.left < 0) throw analyticsErrors.ANALYTICS_RANGE_TOO_LARGE({ limit: maxKeys, unit: "KV keys" })
      parts.push(...page.items.map(item => ({ key: item.key, events: toEvents(item.value) })))
      cursor = page.cursor ?? undefined
    } while (cursor)
    return parts
  }

  const readAnonymous = async (day: string, budget: { left: number }): Promise<AnalyticsEvent[]> => {
    const settled = Date.now() > Date.parse(day) + dayMs + settledMs
    const joined = settled ? await readKey(dayKey(day)) : []
    if (joined.length) return joined
    const events = (await listParts("event", day, settled ? { left: Number.POSITIVE_INFINITY } : budget)).flatMap(part => part.events)
    if (settled && events.length) await kv.set(dayKey(day), events, expiry(day))
    return events
  }

  const readDay = async (day: string, budget: { left: number }): Promise<AnalyticsEvent[]> => {
    const [users, anonymous] = await Promise.all([listParts("user", day, budget), readAnonymous(day, budget)])
    return anonymous.concat(users.flatMap(part => part.events))
  }

  const load = async (range: AnalyticsRange): Promise<AnalyticsEvent[]> => {
    const oldest = Date.now() - retention - dayMs
    const budget = { left: maxKeys }
    const events: AnalyticsEvent[] = []
    const days = daysOf({ since: Math.max(range.since, oldest), until: Math.min(range.until, Date.now() + dayMs) })
    for (let index = 0; index < days.length; index += 16) {
      events.push(...(await Promise.all(days.slice(index, index + 16).map(day => readDay(day, budget)))).flat())
    }
    return events
  }

  return {
    name: "kv",
    async write(events) {
      const batches = new Map<string, { day: string, kind: string, events: AnalyticsEvent[] }>()
      for (const event of events) {
        const day = dayOf(event.time)
        const key = JSON.stringify([day, event.user])
        const batch = batches.get(key)
        if (batch) batch.events.push(event)
        else batches.set(key, { day, kind: event.user === null ? "event" : "user", events: [event] })
      }
      await mapWithLimit([...batches.values()], 10, ({ day, kind, events: batch }) =>
        unwrap(kv.set(`${prefix}${kind}:${day}:${crypto.randomUUID()}`, batch, expiry(day))))
    },
    async salt(day) {
      const key = `${prefix}salt:${day}`
      const stored = await unwrap(kv.get(key))
      if (typeof stored === "string") return stored
      const salt = crypto.randomUUID()
      if (!kv.capabilities.setIfAbsent) {
        await unwrap(kv.set(key, salt, { ttl: "2d" }))
        return salt
      }
      if (await unwrap(kv.setIfAbsent(key, salt, { ttl: "2d" }))) return salt
      return String(await unwrap(kv.get(key)))
    },
    query: async query => aggregate(await load(query), query),
    funnel: async query => aggregateFunnel(await load(query), query),
    async deleteUser(user) {
      const now = Date.now()
      const days = daysOf({ since: now - retention, until: now + 1 })
      const forget = (events: AnalyticsEvent[]) => events.map(event => event.user === user ? { ...event, user: null } : event)
      for (let index = 0; index < days.length; index += 16) {
        const rewrites = (await Promise.all(days.slice(index, index + 16).map(async (day) => {
          const parts = await listParts("user", day, { left: Number.POSITIVE_INFINITY })
          return parts
            .filter(part => part.events.some(event => event.user === user))
            .map(part => ({ day, part }))
        }))).flat()
        await mapWithLimit(rewrites, 10, ({ day, part }) => unwrap(kv.set(part.key, forget(part.events), expiry(day))))
      }
    },
  }
}

export default createKVAnalyticsDriver

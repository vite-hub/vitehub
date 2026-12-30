import type { AnalyticsEvent, AnalyticsField, AnalyticsFunnelStep, AnalyticsInterval, AnalyticsMetric, AnalyticsRange, AnalyticsRow, ResolvedAnalyticsQuery } from "./types.ts"

/** A visit ends after this time without an event. */
export const sessionGap = 30 * 60_000

export const intervalMs = { __proto__: null, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000 } as const

/** The first Monday after the Unix epoch, so weeks start on Monday. */
export const weekOffset = 4 * 86_400_000

/** The start of the step that holds `time`, in UTC. */
export function stepStart(time: number, every: AnalyticsInterval): number {
  if (every === "month") {
    const date = new Date(time)
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth())
  }
  const offset = every === "week" ? weekOffset : 0
  return Math.floor((time - offset) / intervalMs[every]) * intervalMs[every] + offset
}

function nextStep(start: number, every: AnalyticsInterval): number {
  if (every !== "month") return start + intervalMs[every]
  const date = new Date(start)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1)
}

/** The start of every step from `since` up to `until`, and at most `limit` of them. */
export function steps(range: AnalyticsRange, every: AnalyticsInterval, limit = Number.POSITIVE_INFINITY): number[] {
  const starts: number[] = []
  for (let start = stepStart(range.since, every); start < range.until && starts.length < limit; start = nextStep(start, every)) starts.push(start)
  return starts
}

/** Adds a row with `0` for each step without events, and sorts the rows of each group by time. */
export function fillSteps(rows: readonly AnalyticsRow[], query: ResolvedAnalyticsQuery): AnalyticsRow[] {
  const { every } = query
  if (!every) return [...rows]
  const times = steps(query, every).map(start => new Date(start).toISOString())
  const groups = new Map<string | null | undefined, Map<string | undefined, number>>()
  if (!query.by) groups.set(undefined, new Map())
  for (const row of rows) {
    const series = groups.get(row.group) ?? new Map<string | undefined, number>()
    series.set(row.time, row.value)
    groups.set(row.group, series)
  }
  return [...groups].flatMap(([group, series]) => times.map(time => ({ time, ...group === undefined ? {} : { group }, value: series.get(time) ?? 0 })))
}

/** The text of a field, or `null` when the event has none. */
export function fieldValue(event: AnalyticsEvent, field: AnalyticsField): string | null {
  const value: unknown = field.startsWith("props.") ? event.props[field.slice(6)] : Reflect.get(event, field)
  return value === null || value === undefined ? null : String(value)
}

function markSessions(events: readonly AnalyticsEvent[]): Map<AnalyticsEvent, string> {
  const sessions = new Map<AnalyticsEvent, string>()
  const last = new Map<string, { time: number, session: string }>()
  for (const event of [...events].sort((left, right) => left.time - right.time)) {
    if (event.visitor === null) continue
    const previous = last.get(event.visitor)
    const session = previous && event.time - previous.time < sessionGap ? previous.session : event.id
    last.set(event.visitor, { time: event.time, session })
    sessions.set(event, session)
  }
  return sessions
}

function measure(events: readonly AnalyticsEvent[], metric: AnalyticsMetric, sessions: Map<AnalyticsEvent, string>): number {
  if (metric === "events") return events.length
  const key = (event: AnalyticsEvent) => metric === "sessions" ? sessions.get(event) : metric === "users" ? event.user : event.visitor
  return new Set(events.map(key).filter(value => value !== null && value !== undefined)).size
}

function groupBy<T>(events: readonly AnalyticsEvent[], key: (event: AnalyticsEvent) => T): Map<T, AnalyticsEvent[]> {
  const groups = new Map<T, AnalyticsEvent[]>()
  for (const event of events) {
    const group = groups.get(key(event))
    if (group) group.push(event)
    else groups.set(key(event), [event])
  }
  return groups
}

function inRange(events: readonly AnalyticsEvent[], range: AnalyticsRange): AnalyticsEvent[] {
  return events.filter(event => event.time >= range.since && event.time < range.until)
}

/** Orders groups by value, then by name, with `null` last, as the Database does. */
export function compareGroups(left: AnalyticsRow, right: AnalyticsRow): number {
  if (left.value !== right.value) return right.value - left.value
  if (left.group === right.group) return 0
  if (left.group === null || left.group === undefined) return 1
  if (right.group === null || right.group === undefined) return -1
  return left.group < right.group ? -1 : 1
}

/** Groups rows by key in one pass and returns them in the order of `keys`. */
export function orderGroupedRows<Key, Row>(keys: readonly Key[], rows: readonly Row[], keyOf: (row: Row) => Key | undefined): Row[]
export function orderGroupedRows<Key, Row, Output>(keys: readonly Key[], rows: readonly Row[], keyOf: (row: Row) => Key | undefined, project: (row: Row, key: Key) => Output): Output[]
export function orderGroupedRows<Key, Row, Output>(
  keys: readonly Key[],
  rows: readonly Row[],
  keyOf: (row: Row) => Key | undefined,
  project?: (row: Row, key: Key) => Output,
): Array<Row | Output> {
  const buckets = new Map<Key | undefined, Row[]>()
  for (const row of rows) {
    const key = keyOf(row)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(row)
    else buckets.set(key, [row])
  }
  const ordered: Array<Row | Output> = []
  for (const key of keys) {
    const bucket = buckets.get(key)
    if (!bucket) continue
    for (const row of bucket) ordered.push(project ? project(row, key) : row)
  }
  return ordered
}

/** Runs a query over events in memory. The `memory` and `kv` drivers use it. */
export function aggregate(all: readonly AnalyticsEvent[], query: ResolvedAnalyticsQuery): AnalyticsRow[] {
  const { by, every, metric } = query
  const events = inRange(all, query)
  const sessions = metric === "sessions" ? markSessions(events) : new Map<AnalyticsEvent, string>()
  const matching = events.filter(event => (query.event === undefined || event.name === query.event)
    && query.where.every(([field, value]) => fieldValue(event, field) === (value === null ? null : String(value))))
  const series = (list: readonly AnalyticsEvent[], group?: string | null): AnalyticsRow[] => every
    ? [...groupBy(list, event => stepStart(event.time, every))].map(([start, step]) => ({ time: new Date(start).toISOString(), ...group === undefined ? {} : { group }, value: measure(step, metric, sessions) }))
    : [{ ...group === undefined ? {} : { group }, value: measure(list, metric, sessions) }]
  if (!by) return series(matching)
  const groups = groupBy(matching, event => fieldValue(event, by))
  return [...groups]
    .map(([group, list]) => ({ group, value: measure(list, metric, sessions) }))
    .filter(row => row.value > 0)
    .sort(compareGroups)
    .slice(0, query.limit)
    .flatMap(row => series(groups.get(row.group) ?? [], row.group))
}

/** Runs a funnel over events in memory. */
export function aggregateFunnel(all: readonly AnalyticsEvent[], query: AnalyticsRange & { steps: readonly string[] }): AnalyticsFunnelStep[] {
  const events = inRange(all, query)
  let reached: Map<string, number> | undefined
  return query.steps.map((name) => {
    const next = new Map<string, number>()
    for (const { time, visitor, name: event } of events) {
      if (event !== name || visitor === null) continue
      const from = reached ? reached.get(visitor) : 0
      if (from === undefined || time < from) continue
      next.set(visitor, Math.min(time, next.get(visitor) ?? time))
    }
    reached = next
    return { event: name, visitors: next.size }
  })
}

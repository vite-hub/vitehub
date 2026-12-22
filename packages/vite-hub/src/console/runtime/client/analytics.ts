import { ConsoleRequestError, requestConsoleOperation } from "./request"

export const analyticsRanges = ["24h", "7d", "30d", "90d"] as const

export type ConsoleAnalyticsRange = (typeof analyticsRanges)[number]

export const analyticsMetrics = ["visitors", "views", "sessions"] as const

export type ConsoleAnalyticsMetric = (typeof analyticsMetrics)[number]

/** The fields that a ranking lists and a click filters on. Each one is a query parameter of the page. */
export const analyticsFilterFields = ["path", "referrer", "source", "campaign", "country", "device", "browser", "os"] as const

export type ConsoleAnalyticsField = (typeof analyticsFilterFields)[number]

export type ConsoleAnalyticsFilters = Partial<Record<ConsoleAnalyticsField, string>>

/** One row of `analytics.query`. */
export interface ConsoleAnalyticsRow {
  time?: string
  group?: string | null
  value: number
}

export interface ConsoleAnalyticsPeriod {
  every: "day" | "hour"
  since: string
  until: string
}

const hour = 3_600_000
const day = 24 * hour

/**
 * The period of a range and the same length of time before it. The first step is a whole hour or day in UTC. Both end
 * at the same moment of their last step, so a day that is still running compares with the same part of an earlier day.
 * `before` is the same length of time right before the previous period.
 */
export function analyticsPeriods(range: ConsoleAnalyticsRange, now: number): { before: Omit<ConsoleAnalyticsPeriod, "every">, current: ConsoleAnalyticsPeriod, previous: ConsoleAnalyticsPeriod } {
  const every = range === "24h" ? "hour" : "day"
  const step = every === "hour" ? hour : day
  const length = range === "24h" ? day : Number.parseInt(range) * day
  const since = Math.floor(now / step) * step - length + step
  const period = (offset: number): ConsoleAnalyticsPeriod => ({ every, since: new Date(since - offset).toISOString(), until: new Date(now - offset).toISOString() })
  return { before: { since: period(length * 2).since, until: period(length).since }, current: period(0), previous: period(length) }
}

/** The input of `analytics.query` that counts a metric. Every metric counts `pageview`, or the event that the page filters on. */
export function analyticsQueryInput(metric: ConsoleAnalyticsMetric, period: ConsoleAnalyticsPeriod, filters: ConsoleAnalyticsFilters, event = "pageview"): Record<string, unknown> {
  return {
    metric: metric === "views" ? "events" : metric,
    since: period.since,
    until: period.until,
    event,
    ...Object.keys(filters).length ? { where: filters } : {},
  }
}

/** The change between two periods, such as `+12%`, or undefined when the earlier one is empty or incomplete. */
export function analyticsChange(current: number, previous: number | undefined): string | undefined {
  if (!previous) return undefined
  const percent = Math.round((current - previous) / previous * 100)
  return `${percent > 0 ? "+" : percent < 0 ? "−" : ""}${Math.abs(percent)}%`
}

const regions = new Intl.DisplayNames("en", { type: "region" })

/** The label of a ranking row, such as `Spain` for `ES` and `Direct` for a visit without a referrer. */
export function analyticsGroupLabel(field: ConsoleAnalyticsField | "name", group: string | null): string {
  if (group === null) return field === "referrer" ? "Direct" : "Unknown"
  if (field === "country" && /^[A-Z]{2}$/.test(group)) return regions.of(group) ?? group
  if (field === "device") return `${group.charAt(0).toUpperCase()}${group.slice(1)}`
  return group
}

const maxReadsPostHogAccepts = 3
let reads = 0
const waiting: Array<() => void> = []

/** Reads rows with `analytics.query`. */
export async function readAnalytics(input: Record<string, unknown>, signal: AbortSignal): Promise<ConsoleAnalyticsRow[]> {
  if (reads >= maxReadsPostHogAccepts) await new Promise<void>(resolve => waiting.push(resolve))
  else reads++
  try {
    signal.throwIfAborted()
    // SAFETY: `analytics.query` answers with an array of rows.
    return await requestConsoleOperation("analytics.query", input, { signal }) as ConsoleAnalyticsRow[]
  }
  finally {
    const next = waiting.shift()
    if (next) next()
    else reads--
  }
}

export async function readAnalyticsTotal(input: Record<string, unknown>, signal: AbortSignal): Promise<number> {
  return (await readAnalytics(input, signal))[0]?.value ?? 0
}

/** Whether the app recorded any event in the last 90 days. */
export async function hasAnalyticsEvents(signal: AbortSignal): Promise<boolean> {
  return await readAnalyticsTotal({ metric: "events", since: "90d" }, signal) > 0
}

/** Whether the driver of the app cannot answer this query, so another try gives the same result. */
export function isAnalyticsUnsupported(error: unknown): boolean {
  return error instanceof ConsoleRequestError && error.code === "ANALYTICS_OPERATION_UNSUPPORTED"
}

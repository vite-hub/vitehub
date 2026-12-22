import type { Duration, Result } from "@vite-hub/runtime"

/** A value of an event property. */
export type AnalyticsProperty = string | number | boolean | null

/** The properties of an event, such as `{ plan: "pro", total: 42 }`. */
export type AnalyticsProperties = Readonly<Record<string, AnalyticsProperty>>

/** One recorded event. ViteHub fills everything except `name`, `props`, and `user` from the request. */
export interface AnalyticsEvent {
  id: string
  /** The name of the event. A page view is `pageview`. */
  name: string
  /** Milliseconds since the Unix epoch. */
  time: number
  /** A hash that changes every day, or `null` for an event without a request. */
  visitor: string | null
  /** The id of the signed-in user. */
  user: string | null
  /** The page path, without its query. */
  path: string | null
  /** The host of the site that linked to the page. */
  referrer: string | null
  /** An ISO 3166-1 alpha-2 code, such as `ES`, when the host tells it. */
  country: string | null
  device: "desktop" | "mobile" | "tablet" | null
  browser: string | null
  os: string | null
  /** `utm_source` of the page. */
  source: string | null
  /** `utm_medium` of the page. */
  medium: string | null
  /** `utm_campaign` of the page. */
  campaign: string | null
  props: AnalyticsProperties
}

/** The columns that a query can group by and filter on. */
export const analyticsColumns = ["name", "path", "referrer", "country", "device", "browser", "os", "source", "medium", "campaign", "user"] as const

/** A column of an event, or a property as `props.<key>`. */
export type AnalyticsField = (typeof analyticsColumns)[number] | `props.${string}`

/** What a query counts: events, daily visitors, visits with less than 30 minutes between events, or signed-in users. */
export type AnalyticsMetric = "events" | "visitors" | "sessions" | "users"

/** The length of one step of a time series. A week starts on Monday, and every step is in UTC. */
export type AnalyticsInterval = "hour" | "day" | "week" | "month"

/** What `analytics.query()` reads. */
export interface AnalyticsQuery {
  /** What to count. Default `events`. */
  metric?: AnalyticsMetric
  /** Only events with this name, such as `pageview`. Default: every event. */
  event?: string
  /** The start: a duration before now, such as `"7d"`, or a `Date`. Default `"30d"`. */
  since?: Duration | Date
  /** The end. Default: now. */
  until?: Date
  /** Returns one row for each step, with `0` for a step without events. */
  every?: AnalyticsInterval
  /** Returns one row for each value of this field, highest first. */
  by?: AnalyticsField
  /** Only events whose fields have these values. */
  where?: Readonly<Partial<Record<AnalyticsField, AnalyticsProperty>>>
  /** How many values of `by` to return, 1 to 1,000. Default 10. */
  limit?: number
}

/** One row of a query. `time` is there with `every`, and `group` with `by`. */
export interface AnalyticsRow {
  /** The start of the step, as an ISO string. */
  time?: string
  /** The value of the field, or `null` for events without one. */
  group?: string | null
  value: number
}

/** What `analytics.funnel()` reads. */
export interface AnalyticsFunnelQuery {
  /** Two to ten event names, in order, such as `["pageview", "signup", "order_paid"]`. */
  steps: readonly string[]
  since?: Duration | Date
  until?: Date
}

/** One step of a funnel. */
export interface AnalyticsFunnelStep {
  event: string
  /** The visitors who reached this step after every step before it, on the same day. */
  visitors: number
}

/** One event name that the app recorded. */
export interface AnalyticsEventName {
  name: string
  count: number
  /** Milliseconds since the Unix epoch. */
  lastSeen: number
}

/** A query with its defaults filled in and its times resolved. A driver receives this. */
export interface ResolvedAnalyticsQuery {
  metric: AnalyticsMetric
  event?: string
  since: number
  until: number
  every?: AnalyticsInterval
  by?: AnalyticsField
  where: ReadonlyArray<readonly [AnalyticsField, AnalyticsProperty]>
  limit: number
}

/** The times that a read covers, from `since` up to `until`, in milliseconds since the Unix epoch. */
export interface AnalyticsRange {
  since: number
  until: number
}

/** The browser that caused an event, for a platform that tells its visitors apart itself. ViteHub does not store it. */
export interface AnalyticsClient {
  /** The network address, when the host tells it. */
  address: string | undefined
  userAgent: string
  /** The host name of the site, such as `shop.example`. */
  host: string
}

/**
 * Where events go and come from. A method throws when it fails. A driver without `query` only records events. ViteHub
 * adds the steps without events to the rows of a series.
 */
export interface AnalyticsDriver {
  /** The name in errors and logs, such as `posthog`. */
  name: string
  /** `client` is there when a request caused the events. */
  write: (events: readonly AnalyticsEvent[], client?: AnalyticsClient) => Promise<void>
  /** The secret of a UTC day, such as `2026-12-22`, that hashes its visitors. */
  salt: (day: string) => Promise<string>
  query?: (query: ResolvedAnalyticsQuery) => Promise<AnalyticsRow[]>
  funnel?: (query: AnalyticsRange & { steps: readonly string[] }) => Promise<AnalyticsFunnelStep[]>
  names?: (range: AnalyticsRange) => Promise<AnalyticsEventName[]>
  /** Removes the user from their events when the account is deleted. */
  deleteUser?: (user: string) => Promise<void>
}

export type AnalyticsErrorCode =
  | "ANALYTICS_DRIVER_UNKNOWN"
  | "ANALYTICS_ENV_MISSING"
  | "ANALYTICS_EVENT_INVALID"
  | "ANALYTICS_NOT_INSTALLED"
  | "ANALYTICS_OPERATION_FAILED"
  | "ANALYTICS_OPERATION_UNSUPPORTED"
  | "ANALYTICS_QUERY_INVALID"
  | "ANALYTICS_RANGE_TOO_LARGE"
  | "ANALYTICS_TABLES_MISSING"

export interface AnalyticsTrackOptions {
  /** The H3 event or `Request` that caused the event. It fills the page, visitor, country, and device. */
  event?: unknown
  /** The id of the signed-in user. */
  user?: string
}

/** Records events and reads them back. */
export interface Analytics {
  /** Records one event, such as `track("order_paid", { total: 42 })`. */
  track: (name: string, props?: AnalyticsProperties, options?: AnalyticsTrackOptions) => Promise<Result<void, AnalyticsErrorCode>>
  /** Counts events, visitors, sessions, or users: one number, a time series, a ranking, or a time series for each value. */
  query: (query?: AnalyticsQuery) => Promise<Result<AnalyticsRow[], AnalyticsErrorCode>>
  /** Counts the visitors who reached each step in order. */
  funnel: (query: AnalyticsFunnelQuery) => Promise<Result<AnalyticsFunnelStep[], AnalyticsErrorCode>>
  /** Lists the event names that the app recorded, most frequent first. */
  names: (range?: Pick<AnalyticsQuery, "since" | "until">) => Promise<Result<AnalyticsEventName[], AnalyticsErrorCode>>
}

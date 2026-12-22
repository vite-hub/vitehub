import { compareGroups, stepStart } from "../aggregate.ts"
import { optionalEnv, postJson, refused, request, requiredEnv, rowsOf, serverUserAgent, unsupported } from "./http.ts"

import type { AnalyticsClient, AnalyticsDriver, AnalyticsEvent, AnalyticsField, AnalyticsMetric, AnalyticsRange, AnalyticsRow, ResolvedAnalyticsQuery } from "../types.ts"

export interface UmamiAnalyticsOptions {
  /** The id of the website in Umami. */
  websiteId: string
  /** An API key. Without it, ViteHub only records events. */
  apiKey?: string | undefined
  /** The host of your own Umami, such as `https://umami.example.com`. Without it, events go to Umami Cloud. */
  endpoint?: string | undefined
  fetch?: typeof fetch
}

const types = new Map<AnalyticsField, string>([
  ["path", "path"],
  ["referrer", "referrer"],
  ["country", "country"],
  ["device", "device"],
  ["browser", "browser"],
  ["os", "os"],
  ["source", "utmSource"],
  ["medium", "utmMedium"],
  ["campaign", "utmCampaign"],
])

const measures = { __proto__: null, events: "pageviews", visitors: "visitors", sessions: "visits" } as const
type Measure = Exclude<AnalyticsMetric, "users">

const day = 86_400_000

const longestRange = { hour: 28 * day, day: 180 * day } as const
type Unit = keyof typeof longestRange

function splitRange({ since, until }: AnalyticsRange, unit: Unit): AnalyticsRange[] {
  const ranges: AnalyticsRange[] = []
  for (let start = since; start < until;) {
    const end = Math.min(until, stepStart(start + longestRange[unit], "day"))
    ranges.push({ since: start, until: end })
    start = end
  }
  return ranges
}

function pageUrl(event: AnalyticsEvent): string {
  const query = new URLSearchParams()
  for (const name of ["source", "medium", "campaign"] as const) if (event[name]) query.set(`utm_${name}`, event[name])
  return `${event.path ?? "/"}${query.size ? `?${query}` : ""}`
}

const number = (row: unknown, key: string) => Number(Reflect.get(Object(row), key) ?? 0)
const text = (row: unknown, key: string) => String(Reflect.get(Object(row), key))

/** Sends events to Umami, and reads them with its API. */
export function createUmamiAnalyticsDriver(options: UmamiAnalyticsOptions): AnalyticsDriver {
  const { apiKey, websiteId } = options
  const own = options.endpoint?.replace(/\/$/, "")
  const provider = { label: "Umami", fetch: options.fetch ?? fetch }
  const headers: Record<string, string> = own ? { authorization: `Bearer ${apiKey}` } : { "x-umami-api-key": String(apiKey) }

  const send = async (event: AnalyticsEvent, client: AnalyticsClient | undefined) => {
    const response = await postJson(provider, `${own ?? "https://cloud.umami.is"}/api/send`, {
      type: "event",
      payload: {
        website: websiteId,
        url: pageUrl(event),
        ...client ? { hostname: client.host } : {},
        ...event.referrer ? { referrer: `https://${event.referrer}/` } : {},
        ...event.name === "pageview" ? {} : { name: event.name },
        ...Object.keys(event.props).length ? { data: event.props } : {},
        ...event.visitor ? { id: event.visitor } : {},
        ip: client?.address ?? "127.0.0.1",
        userAgent: client?.userAgent || serverUserAgent,
      },
    }, { "user-agent": serverUserAgent })
    const answer: unknown = await response.json().catch(() => undefined)
    if (Reflect.has(Object(answer), "beep")) throw refused(provider, "it took the browser of this visitor for a bot and dropped the event.")
  }

  const get = (path: string, range: AnalyticsRange, parameters: Record<string, string> = {}) => {
    const query = new URLSearchParams({ startAt: String(Math.floor(range.since)), endAt: String(Math.ceil(range.until) - 1), ...parameters })
    return request(provider, `${own ?? "https://api.umami.is/v1"}${own ? "/api" : ""}/websites/${websiteId}/${path}?${query}`, { headers })
  }

  const filtersOf = (where: ResolvedAnalyticsQuery["where"]): Record<string, string> => Object.fromEntries(where.map(([field, value]) => {
    const type = types.get(field)
    if (!type || value === null || String(value).includes(",")) throw unsupported("umami", `filter by \`${field}\` with this value`)
    return [type, `eq.${value}`]
  }))

  const pageviews = async (range: AnalyticsRange, filters: Record<string, string>, measure: Measure): Promise<number> =>
    number(await (await get("stats", range, filters)).json(), measures[measure])

  const customEvents = async (range: AnalyticsRange, filters: Record<string, string>, measure: Measure): Promise<number> => {
    const body: unknown = await (await get("events/stats", range, filters)).json()
    return number(Reflect.get(Object(body), "data"), measure === "events" ? "events" : measures[measure])
  }

  const pageviewSteps = async (range: AnalyticsRange, unit: Unit, filters: Record<string, string>, key: "pageviews" | "sessions") => {
    const parts = await Promise.all(splitRange(range, unit).map(async part => await rowsOf(await get("pageviews", part, { ...filters, unit, timezone: "UTC" }), key)))
    return parts.flat().map(row => ({ name: "pageview", time: Date.parse(text(row, "x")), value: number(row, "y") }))
  }

  const eventSteps = async (range: AnalyticsRange, unit: Unit, filters: Record<string, string>) => {
    const parts = await Promise.all(splitRange(range, unit).map(async part => await rowsOf(await get("events/series", part, { ...filters, unit, timezone: "UTC" }))))
    return parts.flat().map(row => ({ name: text(row, "x"), time: Date.parse(text(row, "t")), value: number(row, "y") }))
  }

  const series = async ({ event, every, metric, where, ...range }: ResolvedAnalyticsQuery): Promise<AnalyticsRow[]> => {
    const filters = filtersOf(where)
    const unit = every === "hour" ? "hour" : "day"
    if (metric === "sessions" || (metric === "visitors" && event !== undefined && event !== "pageview")) throw unsupported("umami", `read ${metric} for each step of this event`)
    const rows = [
      ...event === undefined || event === "pageview" ? await pageviewSteps(range, unit, filters, metric === "visitors" ? "sessions" : "pageviews") : [],
      ...metric === "events" && event !== "pageview" ? await eventSteps(range, unit, { ...filters, ...event === undefined ? {} : { event } }) : [],
    ]
    const values = new Map<number, number>()
    for (const row of rows) {
      const start = stepStart(row.time, every ?? "day")
      values.set(start, (values.get(start) ?? 0) + row.value)
    }
    return [...values].map(([time, value]) => ({ time: new Date(time).toISOString(), value }))
  }

  const ranking = async (field: AnalyticsField, { event, limit, metric, where, ...range }: ResolvedAnalyticsQuery & { metric: Measure }): Promise<AnalyticsRow[]> => {
    const filters = filtersOf(where)
    const type = field === "name" ? "event" : types.get(field)
    let rows: AnalyticsRow[]
    if (field.startsWith("props.") && event !== undefined && event !== "pageview" && metric === "events" && !where.length) {
      const values = await rowsOf(await get("event-data/values", range, { eventName: event, propertyName: field.slice(6) }))
      rows = values.map(row => ({ group: text(row, "value"), value: number(row, "total") }))
    }
    else if (field === "name" && event === undefined) {
      const events = await rowsOf(await get("metrics/expanded", range, { ...filters, type: "event", limit: String(limit + 1) }))
      rows = [
        { group: "pageview", value: await pageviews(range, filters, metric) },
        ...events.map(row => ({ group: text(row, "name"), value: number(row, measures[metric]) })),
      ]
    }
    else if (type && field !== "name" && (event === "pageview" || (event === undefined && metric !== "events"))) {
      const values = await rowsOf(await get("metrics/expanded", range, { ...filters, type, limit: String(limit + 1) }))
      rows = values.map(row => ({ group: Reflect.get(Object(row), "name") ? text(row, "name") : null, value: number(row, measures[metric]) }))
    }
    else {
      throw unsupported("umami", `count ${metric} of this event by \`${field}\``)
    }
    return rows.filter(row => row.value > 0).sort(compareGroups).slice(0, limit)
  }

  const reads: Pick<AnalyticsDriver, "names" | "query"> = {
    async query(query) {
      const { by, event, every, metric, where } = query
      if (metric === "users") throw unsupported("umami", "read users")
      if (by && every) throw unsupported("umami", "read `by` and `every` in one query")
      if (every) return await series(query)
      if (by) return await ranking(by, { ...query, metric })
      const filters = filtersOf(where)
      const custom = async () => await customEvents(query, { ...filters, ...event === undefined ? {} : { event } }, metric)
      if (event === undefined && metric === "events") return [{ value: await pageviews(query, filters, metric) + await custom() }]
      return [{ value: event === undefined || event === "pageview" ? await pageviews(query, filters, metric) : await custom() }]
    },
    async names(range) {
      const unit = range.until - range.since > 31 * day ? "day" : "hour"
      const names = new Map<string, { name: string, count: number, lastSeen: number }>()
      for (const { name, time, value } of [...await pageviewSteps(range, unit, {}, "pageviews"), ...await eventSteps(range, unit, {})]) {
        const known = names.get(name) ?? { name, count: 0, lastSeen: 0 }
        if (value > 0) names.set(name, { name, count: known.count + value, lastSeen: Math.max(known.lastSeen, time) })
      }
      return [...names.values()].sort((left, right) => right.count - left.count || (left.name < right.name ? -1 : 1)).slice(0, 1000)
    },
  }

  return {
    name: "umami",
    async write(events, client) {
      for (const event of events) await send(event, client)
    },
    salt: async date => `${websiteId}:${apiKey}:${date}`,
    ...apiKey ? reads : {},
  }
}

/** Makes the driver from `UMAMI_WEBSITE_ID`, `UMAMI_API_KEY`, and `UMAMI_HOST`. */
export function umamiFromEnv(env: Readonly<Record<string, unknown>>): AnalyticsDriver {
  return createUmamiAnalyticsDriver({
    websiteId: requiredEnv(env, "Umami", "UMAMI_WEBSITE_ID"),
    apiKey: optionalEnv(env, "UMAMI_API_KEY"),
    endpoint: optionalEnv(env, "UMAMI_HOST"),
  })
}

export default umamiFromEnv

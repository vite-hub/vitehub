import { intervalMs, sessionGap, weekOffset } from "../aggregate.ts"
import { optionalEnv, requestJson, requiredEnv } from "./http.ts"

import type { AnalyticsDriver, AnalyticsEvent, AnalyticsField, AnalyticsProperty, AnalyticsRange, AnalyticsRow, ResolvedAnalyticsQuery } from "../types.ts"

export interface PostHogAnalyticsOptions {
  /** The project API key that records events. It starts with `phc_`. */
  apiKey: string
  /** A personal API key with the scope Query Read. Without it, ViteHub only records events. */
  personalApiKey?: string | undefined
  /** The number of the project, from its settings. Reads need it. */
  projectId?: string | undefined
  /**
   * The PostHog host where you log in, such as `https://eu.posthog.com`.
   * @default "https://us.posthog.com"
   */
  endpoint?: string | undefined
  fetch?: typeof fetch
}

const columns = new Map<AnalyticsField, string>([
  ["name", "event"],
  ["path", "$pathname"],
  ["referrer", "$referring_domain"],
  ["country", "$geoip_country_code"],
  ["device", "$device_type"],
  ["browser", "$browser"],
  ["os", "$os"],
  ["source", "utm_source"],
  ["medium", "utm_medium"],
  ["campaign", "utm_campaign"],
  ["user", "$vitehub_user"],
])

const devices = { __proto__: null, desktop: "Desktop", mobile: "Mobile", tablet: "Tablet" } as const

function keptApartFromFields(name: string): string {
  return /^(?:\$|utm_)/.test(name) ? `props.${name}` : name
}

function toPostHog(event: AnalyticsEvent) {
  const { device, id, name, props, time, user, visitor } = event
  const known = Object.entries({
    $pathname: event.path,
    $current_url: event.path,
    $referring_domain: event.referrer,
    $geoip_country_code: event.country,
    $device_type: device && devices[device],
    $browser: event.browser,
    $os: event.os,
    utm_source: event.source,
    utm_medium: event.medium,
    utm_campaign: event.campaign,
    $vitehub_user: user,
    $vitehub_visitor: visitor,
  }).filter(([, value]) => value !== null)
  return {
    event: name === "pageview" ? "$pageview" : name,
    uuid: id,
    timestamp: new Date(time).toISOString(),
    distinct_id: user ?? visitor ?? "server",
    properties: { ...Object.fromEntries(Object.entries(props).map(([key, value]) => [keptApartFromFields(key), value])), ...Object.fromEntries(known), $lib: "vitehub", $geoip_disable: true, $process_person_profile: user !== null },
  }
}

const eventName = (name: string) => name === "pageview" ? "$pageview" : name

function quote(text: string): string {
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`
}

function field(name: AnalyticsField): string {
  if (name === "name") return "if(event = '$pageview', 'pageview', event)"
  if (name === "device") return "lower(properties.$device_type)"
  return `properties.\`${name.startsWith("props.") ? keptApartFromFields(name.slice(6)) : columns.get(name)}\``
}

const milliseconds = "toUnixTimestamp(timestamp) * 1000"

function step(every: NonNullable<ResolvedAnalyticsQuery["every"]>): string {
  if (every === "month") return "toUnixTimestamp(toStartOfMonth(toTimeZone(timestamp, 'UTC'))) * 1000"
  const offset = every === "week" ? weekOffset : 0
  return `${milliseconds} - (${milliseconds} - ${offset}) % ${intervalMs[every]}`
}

function inRange({ since, until }: AnalyticsRange): string {
  const at = (time: number) => `toDateTime64(${time / 1000}, 3, 'UTC')`
  return `timestamp >= ${at(since)} and timestamp < ${at(until)}`
}

const visitor = "properties.$vitehub_visitor"

function equals([name, value]: readonly [AnalyticsField, AnalyticsProperty]): string {
  return value === null ? `${field(name)} is null` : `toString(${field(name)}) = ${quote(String(value))}`
}

const measures = { __proto__: null, events: "count()", visitors: `count(distinct ${visitor})`, users: "count(distinct properties.$vitehub_user)", sessions: "count(distinct session)" } as const

function sessions(query: ResolvedAnalyticsQuery): string {
  const order = `over (partition by ${visitor} order by timestamp, uuid rows between unbounded preceding and current row)`
  const marked = `select *, if(row_number() ${order} > 1 and ${milliseconds} - lagInFrame(${milliseconds}) ${order} < ${sessionGap}, 0, 1) as starts from events where ${inRange(query)} and ${visitor} is not null`
  return `(select *, concat(${visitor}, ':', toString(sum(starts) ${order})) as session from (${marked}))`
}

/** Sends events to PostHog, and reads them with HogQL. */
export function createPostHogAnalyticsDriver(options: PostHogAnalyticsOptions): AnalyticsDriver {
  const app = (options.endpoint ?? "https://us.posthog.com").replace(/\/$/, "").replace(/\.i\.posthog\.com$/, ".posthog.com")
  const ingest = app.replace(/^https:\/\/(us|eu)\.posthog\.com$/, "https://$1.i.posthog.com")
  const { apiKey, personalApiKey, projectId } = options
  const provider = { label: "PostHog", fetch: options.fetch ?? fetch }

  const hogql = async (query: string): Promise<unknown[][]> => {
    const body = await requestJson(provider, `${app}/api/projects/${projectId}/query/`, { query: { kind: "HogQLQuery", query } }, { authorization: `Bearer ${personalApiKey}` })
    const results: unknown = Reflect.get(Object(body), "results")
    return Array.isArray(results) ? results : []
  }

  const read = async (query: ResolvedAnalyticsQuery, groups?: readonly (string | null)[]): Promise<AnalyticsRow[]> => {
    const { by, every, metric } = query
    const group = by ? `toString(${field(by)})` : "null"
    const names = groups?.filter(name => name !== null).map(quote)
    const conditions = [
      inRange(query),
      ...query.event === undefined ? [] : [`event = ${quote(eventName(query.event))}`],
      ...query.where.map(equals),
      ...groups ? [`(${[...names?.length ? [`${group} in (${names.join(", ")})`] : [], ...groups.includes(null) ? [`${by && field(by)} is null`] : []].join(" or ")})`] : [],
    ]
    const keys = [...by ? ["grouped"] : [], ...every ? ["step"] : []]
    const rows = await hogql([
      `select ${group} as grouped, ${every ? step(every) : "null"} as step, ${measures[metric]} as value`,
      `from ${metric === "sessions" ? sessions(query) : "events"}`,
      `where ${conditions.join(" and ")}`,
      ...keys.length ? [`group by ${keys.join(", ")}`] : [],
      by && !every ? `order by value desc, isNull(grouped), grouped limit ${query.limit}` : "limit 50000",
    ].join(" "))
    return rows.map(([name, time, value]) => ({
      ...every ? { time: new Date(Number(time)).toISOString() } : {},
      ...by ? { group: name === null || name === undefined ? null : String(name) } : {},
      value: Number(value),
    }))
  }

  const reads: Pick<AnalyticsDriver, "funnel" | "names" | "query"> = {
    async query(query) {
      if (!query.by || !query.every) return (await read(query)).filter(row => !query.by || row.value > 0)
      const names = (await read({ ...query, every: undefined })).filter(row => row.value > 0).map(row => row.group ?? null)
      if (!names.length) return []
      const rows = await read(query, names)
      return names.flatMap(name => rows.filter(row => row.group === name))
    },
    async funnel(query) {
      let from = ""
      const counts = query.steps.map((name, index) => {
        const conditions = `${inRange(query)} and event = ${quote(eventName(name))} and ${visitor} is not null`
        from = index === 0
          ? `(select ${visitor} as visitor, min(timestamp) as reached from events where ${conditions} group by visitor)`
          : `(select e.visitor as visitor, min(e.at) as reached from (select ${visitor} as visitor, timestamp as at from events where ${conditions}) as e inner join ${from} as p on p.visitor = e.visitor where e.at >= p.reached group by visitor)`
        return `(select count() from ${from})`
      })
      const [row = []] = await hogql(`select ${counts.join(", ")}`)
      return query.steps.map((event, index) => ({ event, visitors: Number(row[index] ?? 0) }))
    },
    async names(range) {
      const rows = await hogql(`select ${field("name")} as name, count() as total, max(${milliseconds}) as seen from events where ${inRange(range)} group by name order by total desc, name limit 1000`)
      return rows.map(([name, count, lastSeen]) => ({ name: String(name), count: Number(count), lastSeen: Number(lastSeen) }))
    },
  }

  return {
    name: "posthog",
    async write(events) {
      await requestJson(provider, `${ingest}/batch/`, { api_key: apiKey, batch: events.map(toPostHog) })
    },
    salt: async day => `${apiKey}:${day}`,
    ...personalApiKey && projectId ? reads : {},
  }
}

/** Makes the driver from `POSTHOG_API_KEY`, `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_PROJECT_ID`, and `POSTHOG_HOST`. */
export function postHogFromEnv(env: Readonly<Record<string, unknown>>): AnalyticsDriver {
  return createPostHogAnalyticsDriver({
    apiKey: requiredEnv(env, "PostHog", "POSTHOG_API_KEY"),
    personalApiKey: optionalEnv(env, "POSTHOG_PERSONAL_API_KEY"),
    projectId: optionalEnv(env, "POSTHOG_PROJECT_ID"),
    endpoint: optionalEnv(env, "POSTHOG_HOST"),
  })
}

export default postHogFromEnv

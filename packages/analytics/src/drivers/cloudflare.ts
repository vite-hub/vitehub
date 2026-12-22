import { aggregate, aggregateFunnel, compareGroups, intervalMs, weekOffset } from "../aggregate.ts"
import { analyticsErrors } from "../errors.ts"
import { request, requiredEnv, rowsOf } from "./http.ts"

import type { AnalyticsDriver, AnalyticsEvent, AnalyticsField, AnalyticsMetric, AnalyticsProperty, AnalyticsRange, AnalyticsRow, ResolvedAnalyticsQuery } from "../types.ts"

/** The part of a Workers Analytics Engine binding that ViteHub calls. */
export interface AnalyticsEngineBinding {
  writeDataPoint: (point: { indexes: string[], blobs: string[], doubles: number[] }) => void
}

export interface CloudflareAnalyticsOptions {
  binding: AnalyticsEngineBinding
  /** The dataset of the binding. */
  dataset: string
  accountId: string
  /** An API token with the permission Account Analytics: Read. */
  apiToken: string
  fetch?: typeof fetch
}

/** The name of the binding in the Worker. */
export const analyticsEngineBinding = "ANALYTICS"

const columns = ["name", "path", "referrer", "country", "device", "browser", "os", "source", "medium", "campaign", "user", "visitor", "props"] as const
const blob = (name: (typeof columns)[number]) => `blob${columns.indexOf(name) + 1}`

const maxPropsBytes = 12_000
const maxRows = 50_000
const between = "\x1F"
const equals = "\x1E"

const encodeForSqlString = (value: string) => value.replace(/[%'\\\p{Cc}]/gu, character => `%${character.charCodeAt(0).toString(16).padStart(2, "0")}`)
const decodeFromSqlString = (value: string) => value.replace(/%([0-9a-f]{2})/g, (_, code: string) => String.fromCharCode(Number.parseInt(code, 16)))

function toPoint(event: AnalyticsEvent) {
  const props = Object.entries(event.props).filter(([, value]) => value !== null).map(([key, value]) => `${key}${equals}${encodeForSqlString(String(value))}${between}`).join("")
  if (new TextEncoder().encode(props).length > maxPropsBytes) throw analyticsErrors.ANALYTICS_EVENT_INVALID({ issue: `its properties have more than ${maxPropsBytes} bytes, which Analytics Engine cannot store.` })
  return {
    indexes: [event.visitor ?? "server"],
    blobs: columns.map(name => name === "props" ? props && between + props : encodeForSqlString(event[name] ?? "")),
    doubles: [event.time],
  }
}

function field(name: AnalyticsField): string {
  if (!name.startsWith("props.")) return blob(columns.find(column => column === name) ?? "name")
  const marker = `${between}${name.slice(6)}${equals}`
  const rest = `substring(${blob("props")}, position('${marker}' IN ${blob("props")}) + ${marker.length})`
  return `if(position('${marker}' IN ${blob("props")}) = 0, '', substring(${rest}, 1, position('${between}' IN ${rest}) - 1))`
}

function inRange({ since, until }: AnalyticsRange): string {
  const second = (time: number) => Math.floor(time / 1000)
  return `timestamp >= toDateTime(${second(since) - 60}) AND timestamp <= toDateTime(${second(until) + 60}) AND double1 >= ${since} AND double1 < ${until}`
}

function step(every: NonNullable<ResolvedAnalyticsQuery["every"]>): string {
  if (every === "month") return "toUnixTimestamp(toStartOfMonth(timestamp)) * 1000"
  const offset = every === "week" ? weekOffset : 0
  return `intDiv(double1 - ${offset}, ${intervalMs[every]}) * ${intervalMs[every]} + ${offset}`
}

const quote = (value: AnalyticsProperty) => `'${encodeForSqlString(value === null ? "" : String(value))}'`

function fromRow(row: unknown): AnalyticsEvent {
  const text = (name: (typeof columns)[number]) => decodeFromSqlString(String(Reflect.get(Object(row), name) ?? "")) || null
  const props = String(Reflect.get(Object(row), "props") ?? "").split(between).filter(Boolean).map((pair) => {
    const [key = "", value = ""] = pair.split(equals)
    return [key, decodeFromSqlString(value)] as const
  })
  // SAFETY: toPoint() wrote `device` from an AnalyticsEvent.
  const device = text("device") as AnalyticsEvent["device"]
  const [path, referrer, country, browser, os, source, medium, campaign, user, visitor] = (["path", "referrer", "country", "browser", "os", "source", "medium", "campaign", "user", "visitor"] as const).map(text)
  return {
    id: crypto.randomUUID(),
    name: text("name") ?? "",
    time: Number(Reflect.get(Object(row), "time")),
    device,
    path: path ?? null,
    referrer: referrer ?? null,
    country: country ?? null,
    browser: browser ?? null,
    os: os ?? null,
    source: source ?? null,
    medium: medium ?? null,
    campaign: campaign ?? null,
    user: user ?? null,
    visitor: visitor ?? null,
    props: Object.fromEntries(props),
  }
}

const measures = {
  __proto__: null,
  events: { value: "sum(_sample_interval)", only: [] },
  visitors: { value: `count(DISTINCT ${blob("visitor")})`, only: [`${blob("visitor")} != ''`] },
  users: { value: `count(DISTINCT ${blob("user")})`, only: [`${blob("user")} != ''`] },
} as const

/** Writes events to Workers Analytics Engine, and reads them with its SQL API. */
export function createCloudflareAnalyticsDriver(options: CloudflareAnalyticsOptions): AnalyticsDriver {
  const { accountId, apiToken, binding, dataset } = options
  const provider = { label: "Cloudflare", fetch: options.fetch ?? fetch }

  const sql = async (statement: string): Promise<unknown[]> => await rowsOf(await request(provider, `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`, {
    method: "POST",
    headers: { authorization: `Bearer ${apiToken}` },
    body: statement,
  }), "data")

  const events = async (range: AnalyticsRange, conditions: readonly string[] = []): Promise<AnalyticsEvent[]> => {
    const fields = columns.map(name => `${blob(name)} AS ${name}`).join(", ")
    const rows = await sql(`SELECT double1 AS time, ${fields} FROM ${dataset} WHERE ${[inRange(range), `${blob("visitor")} != ''`, ...conditions].join(" AND ")} LIMIT ${maxRows + 1}`)
    if (rows.length > maxRows) throw analyticsErrors.ANALYTICS_RANGE_TOO_LARGE({ limit: maxRows, unit: "events of Analytics Engine" })
    return rows.map(fromRow)
  }

  const read = async (query: ResolvedAnalyticsQuery & { metric: Exclude<AnalyticsMetric, "sessions"> }, groups?: readonly string[]): Promise<Array<{ group: string, row: AnalyticsRow }>> => {
    const { by, event, every, limit, metric, where } = query
    const { only, value } = measures[metric]
    const conditions = [
      inRange(query),
      ...only,
      ...event === undefined ? [] : [`${blob("name")} = ${quote(event)}`],
      ...where.map(([name, expected]) => `${field(name)} = ${quote(expected)}`),
      ...by && groups ? [`${field(by)} IN (${groups.map(group => `'${group}'`).join(", ")})`] : [],
    ]
    const keys = [...by ? ["grouped"] : [], ...every ? ["step"] : []]
    const rows = await sql([
      `SELECT ${[...by ? [`${field(by)} AS grouped`] : [], ...every ? [`${step(every)} AS step`] : [], `${value} AS value`].join(", ")}`,
      `FROM ${dataset} WHERE ${conditions.join(" AND ")}`,
      ...keys.length ? [`GROUP BY ${keys.join(", ")}`] : [],
      by && !every ? `ORDER BY value DESC, grouped LIMIT ${limit + 1}` : `LIMIT ${maxRows + 1}`,
    ].join(" "))
    if (rows.length > maxRows) throw analyticsErrors.ANALYTICS_RANGE_TOO_LARGE({ limit: maxRows, unit: "rows of Analytics Engine" })
    return rows.map((row) => {
      const group = String(Reflect.get(Object(row), "grouped") ?? "")
      return {
        group,
        row: {
          ...every ? { time: new Date(Number(Reflect.get(Object(row), "step"))).toISOString() } : {},
          ...by ? { group: decodeFromSqlString(group) || null } : {},
          value: Number(Reflect.get(Object(row), "value") ?? 0),
        },
      }
    })
  }

  const reads: Pick<AnalyticsDriver, "funnel" | "names" | "query"> = {
    async query(query) {
      const { metric } = query
      if (metric === "sessions") return aggregate(await events(query), query)
      const plain = { ...query, metric }
      if (!query.by) return (await read(plain)).map(({ row }) => row)
      const ranking = (await read({ ...plain, every: undefined })).filter(({ row }) => row.value > 0).sort((left, right) => compareGroups(left.row, right.row)).slice(0, query.limit)
      if (!query.every || !ranking.length) return ranking.map(({ row }) => row)
      const rows = await read(plain, ranking.map(({ group }) => group))
      return ranking.flatMap(({ group }) => rows.filter(other => other.group === group).map(({ row }) => row))
    },
    async funnel(query) {
      return aggregateFunnel(await events(query, [`${blob("name")} IN (${query.steps.map(quote).join(", ")})`]), query)
    },
    async names(range) {
      const rows = await sql(`SELECT ${blob("name")} AS name, sum(_sample_interval) AS count, max(double1) AS seen FROM ${dataset} WHERE ${inRange(range)} GROUP BY name ORDER BY count DESC, name LIMIT 1000`)
      return rows.map(row => ({ name: decodeFromSqlString(String(Reflect.get(Object(row), "name"))), count: Number(Reflect.get(Object(row), "count")), lastSeen: Number(Reflect.get(Object(row), "seen")) }))
    },
  }

  return {
    name: "cloudflare",
    async write(list) {
      for (const event of list) binding.writeDataPoint(toPoint(event))
    },
    salt: async day => `${apiToken}:${day}`,
    ...reads,
  }
}

/** Makes the driver from the binding `ANALYTICS`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_API_TOKEN`. */
export function cloudflareFromEnv(env: Readonly<Record<string, unknown>>, options: { dataset: string }): AnalyticsDriver {
  const binding = env[analyticsEngineBinding]
  if (typeof Reflect.get(Object(binding), "writeDataPoint") !== "function") throw analyticsErrors.ANALYTICS_ENV_MISSING({ driver: "Cloudflare", name: analyticsEngineBinding })
  return createCloudflareAnalyticsDriver({
    // SAFETY: The check above finds the method that the driver calls.
    binding: binding as AnalyticsEngineBinding,
    dataset: options.dataset,
    accountId: requiredEnv(env, "Cloudflare", "CLOUDFLARE_ACCOUNT_ID"),
    apiToken: requiredEnv(env, "Cloudflare", "CLOUDFLARE_API_TOKEN"),
  })
}

export default cloudflareFromEnv

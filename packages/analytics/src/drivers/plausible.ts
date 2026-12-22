import { compareGroups, stepStart } from "../aggregate.ts"
import { analyticsErrors } from "../errors.ts"
import { optionalEnv, postJson, refused, requiredEnv, rowsOf, serverUserAgent, unsupported } from "./http.ts"

import type { AnalyticsClient, AnalyticsDriver, AnalyticsEvent, AnalyticsField, AnalyticsRange, AnalyticsRow } from "../types.ts"

export interface PlausibleAnalyticsOptions {
  /** The site in Plausible, such as `shop.example`. */
  domain: string
  /** A Stats API key. Without it, ViteHub only records events. */
  apiKey?: string | undefined
  /**
   * The Plausible host, for your own server.
   * @default "https://plausible.io"
   */
  endpoint?: string | undefined
  fetch?: typeof fetch
}

const dimensions = new Map<AnalyticsField, string>([
  ["name", "event:name"],
  ["path", "event:page"],
  ["referrer", "visit:referrer"],
  ["country", "visit:country"],
  ["device", "visit:device"],
  ["browser", "visit:browser"],
  ["os", "visit:os"],
  ["source", "visit:utm_source"],
  ["medium", "visit:utm_medium"],
  ["campaign", "visit:utm_campaign"],
])

const metrics = { __proto__: null, events: "events", visitors: "visitors", sessions: "visits" } as const
const devices = { desktop: "Desktop", mobile: "Mobile", tablet: "Tablet" } as const
const pageRows = 10_000
const maxRows = 50_000

function emptyLabel(field: AnalyticsField): string {
  if (field.startsWith("props.")) return "(none)"
  if (field === "referrer") return "Direct / None"
  return field === "country" ? "\0\0" : "(not set)"
}

function dimension(field: AnalyticsField): string {
  const name = field.startsWith("props.") ? `event:props:${field.slice(6)}` : dimensions.get(field)
  if (!name) throw unsupported("plausible", "read users")
  return name
}

function toLabel(field: AnalyticsField, value: unknown): string {
  if (value === null) return emptyLabel(field)
  return field === "device" && typeof value === "string" ? Reflect.get(devices, value) ?? value : String(value)
}

function fromLabel(field: AnalyticsField, label: string): string | null {
  if (label === emptyLabel(field)) return null
  return field === "device" ? label.toLowerCase() : label
}

const labelTime = (label: string) => Date.parse(label.length === 10 ? label : `${label.replace(" ", "T")}Z`)

const second = (time: number) => new Date(time).toISOString().replace(/\.\d+/, "")

function pageUrl(event: AnalyticsEvent, domain: string): string {
  const url = new URL(event.path ?? "/", `https://${domain}`)
  for (const name of ["source", "medium", "campaign"] as const) if (event[name]) url.searchParams.set(`utm_${name}`, event[name])
  return url.href
}

/** Sends events to Plausible, and reads them with its Stats API. */
export function createPlausibleAnalyticsDriver(options: PlausibleAnalyticsOptions): AnalyticsDriver {
  const { apiKey, domain } = options
  const host = (options.endpoint ?? "https://plausible.io").replace(/\/$/, "")
  const provider = { label: "Plausible", fetch: options.fetch ?? fetch }

  const send = async (event: AnalyticsEvent, client: AnalyticsClient | undefined) => {
    const props = Object.fromEntries(Object.entries(event.props).filter(([, value]) => value !== null))
    const response = await postJson(provider, `${host}/api/event`, {
      domain,
      name: event.name,
      url: pageUrl(event, domain),
      ...event.referrer ? { referrer: `https://${event.referrer}/` } : {},
      props,
    }, {
      "user-agent": client?.userAgent || serverUserAgent,
      ...client?.address ? { "x-forwarded-for": client.address } : {},
    })
    if (response.headers.has("x-plausible-dropped")) throw refused(provider, `it dropped the event. Check that the site ${domain} exists and that its shields allow this visitor.`)
  }

  const read = async (range: AnalyticsRange, body: { metric: string, dimensions: string[], filters?: unknown[], order?: [string, "asc" | "desc"][], limit?: number, offset?: number }) => {
    const { filters = [], limit = pageRows, metric, offset = 0, order } = body
    const response = await postJson(provider, `${host}/api/v2/query`, {
      site_id: domain,
      metrics: [metric],
      date_range: [second(range.since), second(range.until - 1)],
      dimensions: body.dimensions,
      filters,
      ...order ? { order_by: order } : {},
      pagination: { limit, offset },
    }, { authorization: `Bearer ${apiKey}` })
    return (await rowsOf(response, "results")).map((row) => {
      const labels: unknown = Reflect.get(Object(row), "dimensions")
      const values: unknown = Reflect.get(Object(row), "metrics")
      return { labels: Array.isArray(labels) ? labels.map(String) : [], value: Array.isArray(values) ? Number(values[0]) : 0 }
    })
  }

  const readPages = async (range: AnalyticsRange, body: Parameters<typeof read>[1], enough: (rows: Awaited<ReturnType<typeof read>>) => boolean = () => false) => {
    const rows: Awaited<ReturnType<typeof read>> = []
    for (let offset = 0; offset < maxRows; offset += pageRows) {
      const page = await read(range, { ...body, offset })
      rows.push(...page)
      if (page.length < pageRows || enough(rows)) return rows
    }
    throw analyticsErrors.ANALYTICS_RANGE_TOO_LARGE({ limit: maxRows, unit: "rows of Plausible" })
  }

  const reads: Pick<AnalyticsDriver, "names" | "query"> = {
    async query({ by, event, every, limit, metric, where, ...range }) {
      if (metric === "users") throw unsupported("plausible", "read users")
      const name = metrics[metric]
      const group = by && dimension(by)
      const filters = [
        ...event === undefined ? [] : [["is", "event:name", [event]]],
        ...where.map(([field, value]) => ["is", dimension(field), [toLabel(field, value)]]),
      ]
      const ranking = by && group ? await read(range, { metric: name, dimensions: [group], filters, order: [[name, "desc"], [group, "asc"]], limit: limit + 1 }) : []
      const groups = ranking
        .filter(row => row.value > 0)
        .map(({ labels: [label = ""], value }) => ({ label, group: by && fromLabel(by, label), value }))
        .sort(compareGroups)
        .slice(0, limit)
      if (!every) {
        if (by) return groups.map(({ group, value }) => ({ group, value }))
        return (await read(range, { metric: name, dimensions: [], filters })).map(({ value }) => ({ value }))
      }
      if (by && !groups.length) return []
      const time = `time:${every}`
      const order: [string, "asc"][] = group ? [[time, "asc"], [group, "asc"]] : [[time, "asc"]]
      const rows = await readPages(range, {
        metric: name,
        dimensions: [time, ...group ? [group] : []],
        order,
        filters: group ? [...filters, ["is", group, groups.map(({ label }) => label)]] : filters,
      })
      const series = ({ labels: [time = ""], value }: (typeof rows)[number], extra: Pick<AnalyticsRow, "group">): AnalyticsRow => ({ time: new Date(stepStart(labelTime(time), every)).toISOString(), ...extra, value })
      if (!by) return rows.map(row => series(row, {}))
      return groups.flatMap(({ group, label }) => rows.filter(row => row.labels[1] === label).map(row => series(row, { group })))
    },
    async names(range) {
      const step = range.until - range.since > 31 * 86_400_000 ? "time:day" : "time:hour"
      const totals = await read(range, { metric: "events", dimensions: ["event:name"], order: [["events", "desc"], ["event:name", "asc"]], limit: 1000 })
      const seen = await readPages(range, { metric: "events", dimensions: ["event:name", step], order: [[step, "desc"], ["event:name", "asc"]] }, (rows) => {
        const found = new Set(rows.map(row => row.labels[0]))
        return totals.every(({ labels: [name] }) => found.has(name))
      })
      return totals.map(({ labels: [name = ""], value }) => ({
        name,
        count: value,
        lastSeen: seen.reduce((latest, { labels: [other, time = ""] }) => other === name ? Math.max(latest, labelTime(time)) : latest, 0),
      }))
    },
  }

  return {
    name: "plausible",
    async write(events, client) {
      for (const event of events) await send(event, client)
    },
    salt: async day => `${domain}:${day}`,
    ...apiKey ? reads : {},
  }
}

/** Makes the driver from `PLAUSIBLE_DOMAIN`, `PLAUSIBLE_API_KEY`, and `PLAUSIBLE_HOST`. */
export function plausibleFromEnv(env: Readonly<Record<string, unknown>>): AnalyticsDriver {
  return createPlausibleAnalyticsDriver({
    domain: requiredEnv(env, "Plausible", "PLAUSIBLE_DOMAIN"),
    apiKey: optionalEnv(env, "PLAUSIBLE_API_KEY"),
    endpoint: optionalEnv(env, "PLAUSIBLE_HOST"),
  })
}

export default plausibleFromEnv

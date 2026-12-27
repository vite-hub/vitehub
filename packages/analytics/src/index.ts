import { parseDuration, toResultError } from "@vite-hub/runtime"
import { resolveWaitUntil } from "@vite-hub/internal/runtime/cloudflare-env"
import { installedAnalyticsKey } from "@vite-hub/internal/runtime/primitive-analytics"

import { fillSteps, steps } from "./aggregate.ts"
import { analyticsErrors } from "./errors.ts"
import { clientOf, requestFields, requestOf, visitorKey } from "./request.ts"
import { analyticsColumns } from "./types.ts"

import type { AnalyticsPage } from "./request.ts"
import type { Analytics, AnalyticsDriver, AnalyticsErrorCode, AnalyticsEvent, AnalyticsField, AnalyticsProperties, AnalyticsQuery, AnalyticsRange, AnalyticsTrackOptions, ResolvedAnalyticsQuery } from "./types.ts"
import type { Result } from "@vite-hub/runtime"

export type * from "./types.ts"

const metrics = ["events", "visitors", "sessions", "users"]
const intervals = ["hour", "day", "week", "month"]
const propertyKey = /^[\w.$-]{1,64}$/
const maxSteps = 1_000
const dayMs = 86_400_000
const encoder = new TextEncoder()
const hexByte = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"))

function invalidEvent(issue: string) {
  return analyticsErrors.ANALYTICS_EVENT_INVALID({ issue })
}

function invalidQuery(issue: string) {
  return analyticsErrors.ANALYTICS_QUERY_INVALID({ issue })
}

function checkEvent(name: unknown, props: AnalyticsProperties): void {
  if (typeof name !== "string" || !name.trim() || name.length > 100) throw invalidEvent("the name must have 1 to 100 characters.")
  const entries = Object.entries(props)
  if (entries.length > 30) throw invalidEvent(`it has ${entries.length} properties.`)
  for (const [key, value] of entries) {
    if (!propertyKey.test(key)) throw invalidEvent(`the property name ${JSON.stringify(key)} must have 1 to 64 letters, digits, \`_\`, \`.\`, \`$\`, or \`-\`.`)
    const flat = value === null || typeof value === "boolean" || Number.isFinite(value) || (typeof value === "string" && value.length <= 1000)
    if (!flat) throw invalidEvent(`the property \`${key}\` has a value that Analytics cannot store.`)
  }
}

function resolveRange({ since = "30d", until }: Pick<AnalyticsQuery, "since" | "until">): AnalyticsRange {
  const now = Date.now()
  const end = until?.getTime() ?? now + 1
  let start: number
  try {
    start = since instanceof Date ? since.getTime() : now - parseDuration(since, "since")
  }
  catch {
    throw invalidQuery(`\`since\` is ${JSON.stringify(since)}. It must be a duration such as \`7d\`, or a \`Date\`.`)
  }
  if (!(start < end)) throw invalidQuery("`since` must be before `until`.")
  return { since: start, until: end }
}

function checkField(field: string): AnalyticsField {
  const valid = field.startsWith("props.") ? propertyKey.test(field.slice(6)) : analyticsColumns.some(column => column === field)
  if (!valid) throw invalidQuery(`${JSON.stringify(field)} is not a field.`)
  // SAFETY: The check above accepts only the values of AnalyticsField.
  return field as AnalyticsField
}

function resolveQuery(query: AnalyticsQuery): ResolvedAnalyticsQuery {
  const { by, event, every, limit = 10, metric = "events", where = {} } = query
  const range = resolveRange(query)
  if (!metrics.includes(metric)) throw invalidQuery(`\`metric\` must be one of ${metrics.join(", ")}.`)
  if (every !== undefined && !intervals.includes(every)) throw invalidQuery(`\`every\` must be one of ${intervals.join(", ")}.`)
  if (every && steps(range, every, maxSteps + 1).length > maxSteps) throw invalidQuery(`the range has more than ${maxSteps} steps of one ${every}.`)
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw invalidQuery("`limit` must be a whole number from 1 to 1,000.")
  return {
    ...range,
    metric,
    limit,
    where: Object.entries(where).flatMap(([field, value]) => value === undefined ? [] : [[checkField(field), value] as const]),
    ...event === undefined ? {} : { event },
    ...every ? { every } : {},
    ...by ? { by: checkField(by) } : {},
  }
}

function importHmacKey(secret: string) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
}

type HmacKey = Awaited<ReturnType<typeof importHmacKey>>

async function hash(key: HmacKey, value: string): Promise<string> {
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value)))
  let hex = ""
  for (let index = 0; index < 16; index++) hex += hexByte[signature[index]!]!
  return hex
}

interface DailySalt {
  dayNumber: number
  secret: Promise<string>
  key?: Promise<HmacKey>
}

/** An event that the browser sent, with the request that carried it. */
export interface BrowserEvent {
  name: string
  props: AnalyticsProperties
  page: AnalyticsPage
  request: Request
  user?: string
}

/** Analytics over one driver. `collect` records what a browser sent. */
export interface AnalyticsInstance extends Analytics {
  collect: (event: BrowserEvent) => Promise<Result<void, AnalyticsErrorCode>>
}

/** Creates Analytics over a driver, for a script or a test. In an app, import `analytics`. */
export function createAnalytics(driver: AnalyticsDriver): AnalyticsInstance {
  let salt: DailySalt | undefined

  const run = async <T>(action: string, task: () => Promise<T>): Promise<Result<T, AnalyticsErrorCode>> => {
    try {
      return [undefined, await task()]
    }
    catch (cause) {
      if (analyticsErrors.is(cause)) return [toResultError(cause), undefined]
      return [analyticsErrors.ANALYTICS_OPERATION_FAILED({ action, driver: driver.name, cause }), undefined]
    }
  }

  const saltOf = (time: number): DailySalt => {
    const dayNumber = Math.floor(time / dayMs)
    if (salt?.dayNumber === dayNumber) return salt
    const secret = driver.salt(new Date(time).toISOString().slice(0, 10))
    const entry: DailySalt = { dayNumber, secret }
    salt = entry
    secret.catch(() => { if (salt === entry) salt = undefined })
    return entry
  }

  const keyOf = (entry: DailySalt): Promise<HmacKey> => {
    if (entry.key) return entry.key
    const key = entry.secret.then(importHmacKey)
    entry.key = key
    key.catch(() => { if (entry.key === key) entry.key = undefined })
    return key
  }

  const record = (name: string, props: AnalyticsProperties, request: Request | undefined, user: string | undefined, page?: AnalyticsPage) => run("record the event", async () => {
    checkEvent(name, props)
    const time = Date.now()
    const entry = saltOf(time)
    const client = request && clientOf(request)
    const visitor = client ? await hash(await keyOf(entry), visitorKey(client)) : null
    if (!client) await entry.secret
    const none = { path: null, referrer: null, country: null, device: null, browser: null, os: null, source: null, medium: null, campaign: null }
    const event: AnalyticsEvent = {
      ...request ? requestFields(request, page) : none,
      id: crypto.randomUUID(),
      name,
      time,
      visitor,
      user: user ?? null,
      props,
    }
    await driver.write([event], client)
  })

  const unsupported = (operation: string) => analyticsErrors.ANALYTICS_OPERATION_UNSUPPORTED({ driver: driver.name, operation })

  return {
    track(name, props = {}, { event, user }: AnalyticsTrackOptions = {}) {
      const recorded = record(name, props, event === undefined ? undefined : requestOf(event), user)
      if (event !== undefined) resolveWaitUntil(event)?.(recorded)
      return recorded
    },
    collect: ({ name, page, props, request, user }) => record(name, props, request, user, page),
    query: (query = {}) => run("run the query", async () => {
      if (!driver.query) throw unsupported("read counts")
      const resolved = resolveQuery(query)
      return fillSteps(await driver.query(resolved), resolved)
    }),
    funnel: query => run("run the funnel", async () => {
      if (!driver.funnel) throw unsupported("read funnels")
      const { steps: names } = query
      if (names.length < 2 || names.length > 10 || new Set(names).size !== names.length) throw invalidQuery("a funnel needs 2 to 10 different steps.")
      return await driver.funnel({ ...resolveRange(query), steps: names })
    }),
  }
}

/** Puts the Analytics of the app in place. The generated Nitro plugin calls it. */
export function installAnalytics(instance: AnalyticsInstance): void {
  Reflect.set(globalThis, installedAnalyticsKey, instance)
}

/** The Analytics that the generated Nitro plugin put in place. */
export function installedAnalytics(): AnalyticsInstance | undefined {
  // SAFETY: Only installAnalytics() writes this process slot.
  return Reflect.get(globalThis, installedAnalyticsKey) as AnalyticsInstance | undefined
}

function withInstalled<T>(call: (instance: AnalyticsInstance) => Promise<Result<T, AnalyticsErrorCode>>): Promise<Result<T, AnalyticsErrorCode>> {
  const instance = installedAnalytics()
  return instance ? call(instance) : Promise.resolve([analyticsErrors.ANALYTICS_NOT_INSTALLED(), undefined])
}

/**
 * Records events and reads them back, with the driver of `vitehub({ analytics })`.
 *
 * ```ts
 * await analytics.track("order_paid", { total: 42 }, { event })
 * const [error, days] = await analytics.query({ metric: "visitors", every: "day", since: "7d" })
 * ```
 */
export const analytics: Analytics = {
  track: (name, props, options) => withInstalled(instance => instance.track(name, props, options)),
  query: query => withInstalled(instance => instance.query(query)),
  funnel: query => withInstalled(instance => instance.funnel(query)),
}

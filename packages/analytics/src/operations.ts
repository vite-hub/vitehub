import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { analytics } from "./index.ts"
import { analyticsColumns } from "./types.ts"

import type { AnalyticsEventName, AnalyticsField, AnalyticsFunnelStep, AnalyticsRow } from "./types.ts"
import type { AnyOperation } from "@vite-hub/internal/operations"
import type { Duration, Result } from "@vite-hub/runtime"

async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const [error, data] = await result
  if (error) throw error
  return data
}

const date = v.pipe(v.string(), v.isoTimestamp(), v.transform(text => new Date(text)))
const since = v.optional(v.pipe(
  v.union([
    date,
    // SAFETY: The query checks the text and answers ANALYTICS_QUERY_INVALID when it is not a duration.
    v.pipe(v.string(), v.transform(text => text as Duration)),
  ]),
  v.description("The start: a time before now, such as 24h, 7d, or 30d, or an ISO time in UTC. Default 30d."),
))
const until = v.optional(v.pipe(date, v.description("The end, as an ISO time in UTC. Default now.")))
const value = v.union([v.string(), v.number(), v.boolean(), v.null()])
const fields = `${analyticsColumns.join(", ")}, or props.<key>`
// SAFETY: The query checks the name and answers ANALYTICS_QUERY_INVALID when it is not a field.
const field = v.pipe(v.string(), v.description(`Return one row for each value of this field: ${fields}.`), v.transform(name => name as AnalyticsField))

function formatRows(rows: AnalyticsRow[]): string {
  if (!rows.length) return "No events.\n"
  const [first] = rows
  const timed = first?.time !== undefined
  const grouped = first?.group !== undefined
  return `${table([
    [...timed ? ["TIME"] : [], ...grouped ? ["GROUP"] : [], "VALUE"],
    ...rows.map(row => [...timed ? [row.time ?? ""] : [], ...grouped ? [row.group ?? "(none)"] : [], String(row.value)]),
  ])}\n`
}

const query = defineOperation({
  cli: { default: true, format: formatRows },
  description: "Count events, visitors, sessions, or users: one number, a time series with `every`, or a ranking with `by`.",
  input: v.object({
    metric: v.optional(v.picklist(["events", "visitors", "sessions", "users"])),
    event: v.optional(v.pipe(v.string(), v.description("Only events with this name, such as pageview."))),
    since,
    until,
    every: v.optional(v.picklist(["hour", "day", "week", "month"])),
    by: v.optional(field),
    where: v.optional(v.pipe(v.record(v.string(), value), v.description(`Only events with these values, by field: ${fields}.`))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1000))),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "analytics.query",
  run: async input => await unwrap(analytics.query(input)),
  section: "analytics",
  user: false,
})

const names = defineOperation({
  cli: {
    format: (rows: AnalyticsEventName[]) => rows.length
      ? `${table([["EVENT", "COUNT", "LAST SEEN"], ...rows.map(row => [row.name, String(row.count), new Date(row.lastSeen).toISOString()])])}\n`
      : "No events.\n",
  },
  description: "List the event names that the app recorded, most frequent first.",
  input: v.object({ since, until }),
  kind: "read",
  mcp: { catalog: true },
  name: "analytics.names",
  run: async input => await unwrap(analytics.names(input)),
  section: "analytics",
  user: false,
})

const funnel = defineOperation({
  cli: { format: (rows: AnalyticsFunnelStep[]) => `${table([["STEP", "VISITORS"], ...rows.map(row => [row.event, String(row.visitors)])])}\n`, positional: ["steps"] },
  description: "Count the visitors who reached each event in order, on the same day.",
  input: v.object({ steps: v.pipe(v.array(v.string()), v.minLength(2), v.maxLength(10)), since, until }),
  kind: "read",
  mcp: { catalog: true },
  name: "analytics.funnel",
  run: async input => await unwrap(analytics.funnel(input)),
  section: "analytics",
  user: false,
})

/** The `analytics.*` operations: query, names, and funnel. The Console, `vitehub analytics`, and MCP run them. */
export const analyticsOperations: readonly AnyOperation[] = [query, names, funnel]

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"

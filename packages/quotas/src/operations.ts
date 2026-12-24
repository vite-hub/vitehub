import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { quotasDiagnostics } from "./errors.ts"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { Result } from "@vite-hub/runtime"
import type { Quotas, QuotaState, QuotaUsageRow } from "./types.ts"

async function engine(): Promise<Quotas> {
  const installed = (await import("./runtime.ts")).installedQuotas()
  if (!installed) throw quotasDiagnostics.QUOTAS_NOT_INSTALLED()
  return installed.quotas
}

async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const [error, value] = await result
  if (error !== undefined) throw error
  return value
}

function defineQuotasOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "quotas", user: false })
}

const subject = v.pipe(v.string(), v.minLength(1), v.description("The subject, such as a user id."))

function formatReset(value: Date | string | null): string {
  return typeof value === "string" ? value : value?.toISOString() ?? "-"
}

function formatState(state: QuotaState): string {
  return `Plan: ${state.plan}\n${table([
    ["METER", "USED", "LIMIT", "REMAINING", "RESETS AT"],
    ...Object.entries(state.meters).map(([name, meter]) => [name, String(meter.used), meter.limit === null ? "-" : String(meter.limit), meter.remaining === null ? "-" : String(meter.remaining), formatReset(meter.resetAt)]),
  ])}\n`
}

function formatList(rows: QuotaUsageRow[]): string {
  if (!rows.length) return "No usage in the current windows.\n"
  return `${table([["SUBJECT", "METER", "WINDOW", "USED"], ...rows.map(row => [row.subject, row.meter, row.window, String(row.used)])])}\n`
}

const read = defineQuotasOperation<{ subject: string }, QuotaState>({
  cli: { format: formatState, positional: ["subject"] },
  description: "Show the plan of a subject and the usage of each meter.",
  input: v.object({ subject }),
  kind: "read",
  mcp: { catalog: true },
  name: "quotas.read",
  run: async input => await unwrap((await engine()).read(input.subject)),
})

const list = defineQuotasOperation<{ meter?: string, limit?: number }, QuotaUsageRow[]>({
  cli: { default: true, format: formatList },
  description: "List the subjects that used the most of each `per` meter in its current window.",
  input: v.object({
    meter: v.optional(v.pipe(v.string(), v.description("Only this meter, such as publishes."))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500))),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "quotas.list",
  run: async input => await unwrap((await engine()).list(input)),
})

const reset = defineQuotasOperation<{ subject: string, meter: string }, void>({
  cli: { format: () => "Reset the meter.\n", positional: ["subject", "meter"] },
  description: "Set a `per` meter of a subject to 0 for the current window.",
  input: v.object({ subject, meter: v.pipe(v.string(), v.minLength(1)) }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "quotas.reset",
  run: async input => await unwrap((await engine()).reset(input.subject, input.meter)),
  report: (_output, input) => `Reset ${input.meter} of ${input.subject}.`,
})

/** The `quotas.*` operations: read, list, and reset. The Console, `vitehub quotas`, and MCP run them. */
export const quotasOperations: readonly AnyOperation[] = [read, list, reset]

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"

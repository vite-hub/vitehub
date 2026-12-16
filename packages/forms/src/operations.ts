import { defineOperation, table } from "@vite-hub/internal/operations"
import stripAnsi from "strip-ansi"
import * as v from "valibot"

import { formsDiagnostics } from "./errors.ts"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { FormReservation, FormReservationResolveAction, FormSubmission, ResolveFormReservationResult } from "./types.ts"

async function inbox() {
  const installed = (await import("./runtime.ts")).installedForms()
  if (!installed) throw formsDiagnostics.FORMS_NOT_INSTALLED()
  return installed.inbox
}

async function unwrap<T>(result: Promise<[Error, undefined] | [undefined, T]>): Promise<T> {
  const [error, value] = await result
  if (error) throw error
  return value as T
}

function defineFormsOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "forms", user: false })
}

const status = v.picklist(["open", "done", "spam"])

function preview(data: unknown): string {
  const values = Object.values(Object(data) as Record<string, unknown>)
  const text = values.find((value): value is string => typeof value === "string" && value.includes(" ")) ?? values.find(value => typeof value === "string") ?? ""
  const line = stripAnsi(text).replace(/\s+/g, " ").replace(/\p{Cc}/gu, "").trim()
  return line.length > 60 ? `${line.slice(0, 59)}…` : line || "-"
}

function formatList(rows: FormSubmission[]): string {
  if (!rows.length) return "No form submissions.\n"
  return `${table([
    ["ID", "FORM", "STATUS", "SENT AT", "TEXT"],
    ...rows.map(row => [row.id, row.form, row.status, new Date(row.createdAt).toISOString(), preview(row.data)]),
  ])}\n`
}

function formatOne(row: FormSubmission): string {
  return [
    `Submission: ${row.id}`,
    `Form: ${row.form}`,
    `Status: ${row.status}`,
    `Sent at: ${new Date(row.createdAt).toISOString()}`,
    ...(row.page ? [`Page: ${row.page}`] : []),
    ...(row.user ? [`User: ${row.user.email ?? row.user.name ?? row.user.id}`] : []),
    ...(row.anchor ? [`Anchor: ${row.anchor.selector} "${row.anchor.exact}"`] : []),
    "Data:",
    JSON.stringify(row.data, null, 2),
    "",
  ].join("\n")
}

const list = defineFormsOperation<{ form?: string, status?: "open" | "done" | "spam", limit?: number, before?: { createdAt: number, id: string } }, FormSubmission[]>({
  cli: { default: true, format: formatList },
  description: "List form submissions, newest first.",
  input: v.object({
    form: v.optional(v.pipe(v.string(), v.description("Only this form, such as contact."))),
    status: v.optional(status),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500))),
    before: v.optional(v.object({ createdAt: v.number(), id: v.string() })),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "forms.list",
  run: async input => await unwrap((await inbox()).list(input)),
})

const get = defineFormsOperation<{ id: string }, FormSubmission>({
  cli: { format: formatOne, positional: ["id"] },
  description: "Show one form submission.",
  input: v.object({ id: v.pipe(v.string(), v.minLength(1)) }),
  kind: "read",
  mcp: { catalog: true },
  name: "forms.get",
  run: async input => await unwrap((await inbox()).get(input.id)),
})

const mark = defineFormsOperation<{ id: string, status: "open" | "done" | "spam" }, FormSubmission>({
  cli: { format: (row: FormSubmission) => `Marked ${row.id} ${row.status}.\n`, positional: ["id", "status"] },
  description: "Mark a form submission open, done, or spam.",
  input: v.object({ id: v.pipe(v.string(), v.minLength(1)), status }),
  kind: "write",
  mcp: { catalog: true },
  name: "forms.mark",
  run: async input => await unwrap((await inbox()).setStatus(input.id, input.status)),
  report: row => `Marked ${row.id} ${row.status}.`,
})

const reservationAction = v.picklist(["release", "commit"])

function formatReservations(rows: FormReservation[]): string {
  if (!rows.length) return "No pending form reservations.\n"
  return `${table([
    ["ID", "FORM", "PHASE", "AGE (MS)", "REVISION", "CREATED AT"],
    ...rows.map(row => [row.id, row.form, row.phase, String(row.ageMs), row.revision, new Date(row.createdAt).toISOString()]),
  ])}\n`
}

function formatResolve(result: ResolveFormReservationResult): string {
  if (!result.resolved) return `Reservation not resolved: ${result.reason}.\n`
  return result.action === "commit"
    ? `Committed reservation ${result.id} as submission ${result.submission.id}.\n`
    : `Released reservation ${result.id}.\n`
}

const reservationsList = defineFormsOperation<{ form?: string, minAgeMs?: number, limit?: number }, FormReservation[]>({
  cli: { command: ["forms", "reservations", "list"], format: formatReservations },
  description: "List pending form submission reservations, oldest first, with phase, age, and revision.",
  input: v.object({
    form: v.optional(v.pipe(v.string(), v.description("Only this form, such as contact."))),
    minAgeMs: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0))),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500))),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "forms.reservations-list",
  run: async input => await unwrap((await inbox()).reservations.list(input)),
})

const reservationsResolve = defineFormsOperation<{ id: string, expectedRevision: string, action: FormReservationResolveAction }, ResolveFormReservationResult>({
  cli: { command: ["forms", "reservations", "resolve"], format: formatResolve, positional: ["id", "action"] },
  description: "Resolve one stuck pending reservation conditionally by expectedRevision: release to allow retry, or commit to publish without re-running onSubmit.",
  input: v.object({
    id: v.pipe(v.string(), v.minLength(1)),
    expectedRevision: v.pipe(v.string(), v.minLength(1)),
    action: reservationAction,
  }),
  kind: "destructive",
  mcp: { catalog: true },
  name: "forms.reservations-resolve",
  run: async input => await unwrap((await inbox()).reservations.resolve(input.id, { expectedRevision: input.expectedRevision, action: input.action })),
  report: (_output, input) => `Resolved the reservation ${input.id} with ${input.action}.`,
})

/** The `forms.*` operations: list, get, mark, reservations-list, and reservations-resolve. The Console, `vitehub forms`, and MCP run them. */
export const formsOperations: readonly AnyOperation[] = [list, get, mark, reservationsList, reservationsResolve]

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"

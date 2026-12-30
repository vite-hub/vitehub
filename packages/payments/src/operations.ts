import { defineOperation, table } from "@vite-hub/internal/operations"
import * as v from "valibot"

import { paymentsErrors } from "./errors.ts"
import { formatAmount } from "./money.ts"

import type { AnyOperation, OperationDefinition, OperationInit } from "@vite-hub/internal/operations"
import type { Result } from "@vite-hub/runtime"
import type { Payment } from "./types.ts"

async function runtime() {
  const installed = (await import("./runtime.ts")).installedPayments()
  if (!installed) throw paymentsErrors.PAYMENTS_NOT_INSTALLED()
  return installed
}

async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const [error, value] = await result
  if (error) throw error
  return value
}

function definePaymentsOperation<Input, Output>(definition: Omit<OperationInit<Input, Output> & { name: string }, "section" | "user">): OperationDefinition<Input, Output> {
  return defineOperation({ ...definition, section: "payments", user: false })
}

function money(amount: number | null, row: Payment, formats?: Map<string, Intl.NumberFormat>): string {
  return amount === null ? "-" : formatAmount(amount, row.currency, row.provider, formats)
}

function formatList(rows: Payment[]): string {
  if (!rows.length) return "No payments.\n"
  const formats = new Map<string, Intl.NumberFormat>()
  return `${table([
    ["ORDER", "STATUS", "AMOUNT", "PAID", "UPDATED AT"],
    ...rows.map(row => [row.order, row.status, money(row.amount, row, formats), money(row.paidAmount, row, formats), new Date(row.updatedAt).toISOString()]),
  ])}\n`
}

function formatOne(row: Payment): string {
  return [
    `Order: ${row.order}`,
    `Status: ${row.status}`,
    `Amount: ${money(row.amount, row)}`,
    `Paid: ${money(row.paidAmount, row)}`,
    ...(row.refundedAmount ? [`Refunded: ${money(row.refundedAmount, row)}`] : []),
    `onPaid runs: ${row.attempts}`,
    ...(row.lastError ? [`Last error: ${row.lastError}`] : []),
    "",
  ].join("\n")
}

const order = v.pipe(v.string(), v.minLength(1), v.description("The order id that `payments.checkout()` received."))

const list = definePaymentsOperation<{ status?: Payment["status"], limit?: number }, Payment[]>({
  cli: { default: true, format: formatList },
  description: "List payments, most recently changed first.",
  input: v.object({
    status: v.optional(v.picklist(["open", "paid", "fulfilled", "failed", "refunded"])),
    limit: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(500))),
  }),
  kind: "read",
  mcp: { catalog: true },
  name: "payments.list",
  run: async input => await (await runtime()).list(input),
})

const get = definePaymentsOperation<{ order: string }, Payment>({
  cli: { format: formatOne, positional: ["order"] },
  description: "Show the payment of one order.",
  input: v.object({ order }),
  kind: "read",
  mcp: { catalog: true },
  name: "payments.get",
  run: async input => await unwrap((await runtime()).get(input.order)),
})

const retry = definePaymentsOperation<{ order: string }, Payment>({
  cli: { format: formatOne, positional: ["order"] },
  description: "Run onPaid again now for a paid order that no other run holds.",
  input: v.object({ order }),
  kind: "write",
  mcp: { catalog: true },
  name: "payments.retry",
  run: async input => await unwrap((await runtime()).retry(input.order)),
  report: row => `Order ${row.order} is ${row.status}.`,
})

export const paymentsOperations: readonly AnyOperation[] = [list, get, retry]

export { createStandaloneOperationHandler } from "@vite-hub/internal/operations-dev"

import { toResultError } from "@vite-hub/runtime"
import { defineDiagnostics, Diagnostic } from "nostics"

import type { DiagnosticInit } from "nostics"
import type { ResultError } from "@vite-hub/runtime"
import type { QuotasExceededData } from "./types.ts"

const docs = "https://vitehub.dev/docs/quotas/limits-and-errors"

const dynamicError = {
  why: ({ message }: { message?: unknown }) => message === undefined ? "" : String(message),
}

export const quotasDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/quotas/diagnostics",
  codes: {
    QUOTAS_DATABASE_MISSING: {
      why: "[vitehub] Quotas has no Database.",
      fix: "Enable `vitehub({ database: true })`, or remove `server/quotas.ts`.",
    },
    QUOTAS_DEFINITION_INVALID: { ...dynamicError, fix: "Change the `defineQuotas()` option that the message names. Each plan needs a limit, or `null`, for each meter." },
    QUOTAS_FILE_INVALID: { ...dynamicError, fix: "Make `server/quotas.ts` default-export `defineQuotas({ meters, plans, plan })`." },
    QUOTAS_NOT_INSTALLED: {
      why: "[vitehub] The app has no quotas. Add server/quotas.ts with defineQuotas().",
      fix: "Add `server/quotas.ts` that default-exports `defineQuotas({ ... })`, then build or start the app again.",
    },
  },
})

function withStatus<T extends ResultError>(error: T, status: number, headers?: Record<string, string>): T {
  Object.defineProperty(error, "status", { configurable: true, enumerable: false, value: status })
  if (headers) Object.defineProperty(error, "headers", { configurable: true, enumerable: false, value: headers })
  return error
}

function resultError<TCode extends string, TData>(init: DiagnosticInit<TData, TCode>, status: number, headers?: Record<string, string>): ResultError<TCode, TData> {
  return withStatus(toResultError(new Diagnostic<TData, TCode>(init)), status, headers)
}

/** A meter would pass its limit. 429 with `Retry-After` for a `per` meter, 403 for a stock meter. */
export function quotasExceeded(data: QuotasExceededData): ResultError<"QUOTAS_EXCEEDED", QuotasExceededData> {
  const retry = data.retryAfter === undefined ? undefined : { "Retry-After": String(data.retryAfter) }
  return resultError({
    code: "QUOTAS_EXCEEDED",
    data,
    docs,
    fix: data.resetAt ? `Refuse the work, or wait until ${data.resetAt.toISOString()}, when the meter starts again.` : "Refuse the work, or ask the user to remove rows or change to a plan with a higher limit.",
    why: `The meter \`${data.meter}\` has used ${data.used} of ${data.limit}, so ${data.requested} more would pass the limit.`,
  }, data.resetAt ? 429 : 403, retry)
}

export function quotasBusy(key: string): ResultError<"QUOTAS_BUSY", { key: string }> {
  return resultError({ code: "QUOTAS_BUSY", data: { key }, docs, fix: "Wait until the other work finishes, then try again.", why: `Another pending hold of this subject has the key ${JSON.stringify(key)}.` }, 409)
}

export function quotasAborted(cause: unknown): ResultError<"QUOTAS_ABORTED", Record<string, never>> {
  return resultError({ cause, code: "QUOTAS_ABORTED", data: {}, docs, fix: "Read the latest rows and try the work again.", why: "The `when` condition of the hold was false, so the batch rolled back and nothing counted." }, 409)
}

export function quotasInvalid(why: string): ResultError<"QUOTAS_INPUT_INVALID", Record<string, never>> {
  return resultError({ code: "QUOTAS_INPUT_INVALID", data: {}, docs, fix: "Pass whole numbers of 0 or more, for meters that `server/quotas.ts` defines.", why }, 400)
}

export function quotasSettled(id: string): ResultError<"QUOTAS_HOLD_SETTLED", { id: string }> {
  return resultError({ code: "QUOTAS_HOLD_SETTLED", data: { id }, docs, fix: "Reserve again before the next piece of work.", why: "The hold is already committed or released." }, 409)
}

export function quotasFailed(action: string, cause: unknown): ResultError<"QUOTAS_DATABASE_FAILED", { action: string }> {
  return resultError({ cause, code: "QUOTAS_DATABASE_FAILED", data: { action }, docs, fix: "Read `error.cause` for the Database error. When it names a missing table, run `vitehub database generate` and `vitehub database migrate`.", why: `Quotas could not ${action}.` }, 503)
}

/** An error of the Quotas catalog, such as `QUOTAS_NOT_INSTALLED`. */
export function isQuotasDiagnostic(error: unknown): error is Diagnostic {
  return quotasDiagnostics.is(error)
}

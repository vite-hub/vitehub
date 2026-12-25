import { defineErrors } from "@vite-hub/runtime"

import type { ResultError } from "@vite-hub/runtime"
import type { QuotasExceededData } from "./types.ts"

const message = { why: ({ message }: { message: string }) => message }

export const quotasErrors = /*#__PURE__*/ defineErrors({
  docs: "https://vitehub.dev/docs/quotas/diagnostics",
  codes: {
    QUOTAS_ABORTED: {
      why: "The `when` condition of the hold was false, so the batch rolled back and nothing counted.",
      fix: "Read the latest rows and try the work again.",
      status: 409,
    },
    QUOTAS_BUSY: {
      why: ({ key }: { key: string }) => `Another pending hold of this subject has the key ${JSON.stringify(key)}.`,
      fix: "Wait until the other work finishes, then try again.",
      data: ({ key }: { key: string }) => ({ key }),
      status: 409,
    },
    QUOTAS_DATABASE_FAILED: {
      why: ({ action }: { action: string }) => `Quotas could not ${action}.`,
      fix: "Read `error.cause` for the Database error. When it names a missing table, run `vitehub database generate` and `vitehub database migrate`.",
      data: ({ action }: { action: string }) => ({ action }),
      status: 503,
    },
    QUOTAS_DATABASE_MISSING: {
      why: "[vitehub] Quotas has no Database.",
      fix: "Enable `vitehub({ database: true })`, or remove `server/quotas.ts`.",
    },
    QUOTAS_DEFINITION_INVALID: {
      ...message,
      fix: "Change the `defineQuotas()` option that the message names. Each plan needs a limit, or `null`, for each meter.",
    },
    QUOTAS_EXCEEDED: {
      why: (data: QuotasExceededData) => `The meter \`${data.meter}\` has used ${data.used} of ${data.limit}, so ${data.requested} more would pass the limit.`,
      fix: (data: QuotasExceededData) => data.resetAt ? `Refuse the work, or wait until ${data.resetAt.toISOString()}, when the meter starts again.` : "Refuse the work, or ask the user to remove rows or change to a plan with a higher limit.",
      data: (data: QuotasExceededData) => ({ ...data }),
      status: 429,
    },
    QUOTAS_FILE_INVALID: {
      ...message,
      fix: "Make `server/quotas.ts` default-export `defineQuotas({ meters, plans, plan })`.",
    },
    QUOTAS_HOLD_SETTLED: {
      why: "The hold is already committed or released.",
      fix: "Reserve again before the next piece of work.",
      data: ({ id }: { id: string }) => ({ id }),
      status: 409,
    },
    QUOTAS_INPUT_INVALID: {
      ...message,
      fix: "Pass a subject that is a string of one or more characters, and whole numbers of 0 or more for meters that `server/quotas.ts` defines.",
      status: 400,
    },
    QUOTAS_NOT_INSTALLED: {
      why: "[vitehub] The app has no quotas. Add server/quotas.ts with defineQuotas().",
      fix: "Add `server/quotas.ts` that default-exports `defineQuotas({ ... })`, then build or start the app again.",
    },
    QUOTAS_PLAN_FAILED: {
      why: "`plan()` in `server/quotas.ts` threw an error, so Quotas does not know the limits of the subject.",
      fix: "Read `error.cause` for the error of `plan()`, and fix the code or the service that it reads the plan from.",
      status: 503,
    },
    QUOTAS_PLAN_UNKNOWN: {
      why: ({ plan }: { plan: string }) => `\`plan()\` returned ${JSON.stringify(plan)}, but \`plans\` in \`server/quotas.ts\` has no plan with that name.`,
      fix: "Make `plan()` return a name of `plans`, or add the plan to `plans`.",
      data: ({ plan }: { plan: string }) => ({ plan }),
      status: 500,
    },
  },
})

/** A meter would pass its limit. 429 with `Retry-After` for a `per` meter, 403 for a stock meter. */
export function quotasExceeded(data: QuotasExceededData): ResultError<"QUOTAS_EXCEEDED", QuotasExceededData> {
  const error = quotasErrors.QUOTAS_EXCEEDED(data)
  if (!data.resetAt) Object.defineProperty(error, "status", { configurable: true, enumerable: false, value: 403 })
  if (data.retryAfter !== undefined) Object.defineProperty(error, "headers", { configurable: true, enumerable: false, value: { "Retry-After": String(data.retryAfter) } })
  return error
}

export function quotasInvalid(message: string): ResultError<"QUOTAS_INPUT_INVALID", undefined> {
  return quotasErrors.QUOTAS_INPUT_INVALID({ message })
}

export function quotasFailed(action: string, cause: unknown): ResultError<"QUOTAS_DATABASE_FAILED", { action: string }> {
  return quotasErrors.QUOTAS_DATABASE_FAILED({ action, cause })
}

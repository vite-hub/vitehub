import { paymentsErrors } from "./errors.ts"

import type { DefinePaymentsOptions, PaymentsDefinition } from "./types.ts"

const providerMethods = ["createSession", "readSession", "webhook"] as const

/** The payments of the app. Put it in `server/payments.ts` as the default export. */
export function definePayments(options: DefinePaymentsOptions): PaymentsDefinition {
  const provider = options?.provider
  if (!provider?.id || providerMethods.some(name => typeof provider[name] !== "function")) {
    throw paymentsErrors.PAYMENTS_DEFINITION_INVALID({ message: "`provider` must be `stripe()`, `polar()`, or an object with an `id`, `createSession`, `readSession`, and `webhook`." })
  }
  if (typeof options.onPaid !== "function") throw paymentsErrors.PAYMENTS_DEFINITION_INVALID({ message: "`onPaid` must be a function that delivers the order." })
  return { "~payments": true, options }
}

export function isPaymentsDefinition(value: unknown): value is PaymentsDefinition {
  return typeof value === "object" && value !== null && Reflect.get(value, "~payments") === true
}

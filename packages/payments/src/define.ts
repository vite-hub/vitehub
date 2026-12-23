import { paymentsErrors } from "./errors.ts"

import type { DefinePaymentsOptions, PaymentsDefinition, StripeProvider } from "./types.ts"

/**
 * Stripe Checkout over `fetch`, with no Stripe SDK. It reads `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` from the
 * server env when a request needs them, so a build needs neither.
 */
export function stripe(): StripeProvider {
  return { kind: "stripe" }
}

/** The payments of the app. Put it in `server/payments.ts` as the default export. */
export function definePayments(options: DefinePaymentsOptions): PaymentsDefinition {
  if (options?.provider?.kind !== "stripe") throw paymentsErrors.PAYMENTS_DEFINITION_INVALID({ message: "`provider` must be `stripe()`." })
  if (typeof options.onPaid !== "function") throw paymentsErrors.PAYMENTS_DEFINITION_INVALID({ message: "`onPaid` must be a function that delivers the order." })
  return { "~payments": true, options }
}

export function isPaymentsDefinition(value: unknown): value is PaymentsDefinition {
  return typeof value === "object" && value !== null && Reflect.get(value, "~payments") === true
}

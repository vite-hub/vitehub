import { paymentsErrors } from "./errors.ts"
import { installedPayments } from "./runtime.ts"

import type { Result } from "@vite-hub/runtime"

import type { Checkout, CheckoutInput, Payment } from "./types.ts"

function runtime() {
  const installed = installedPayments()
  if (!installed) throw paymentsErrors.PAYMENTS_NOT_INSTALLED()
  return installed
}

/**
 * The payments of the app. Each call returns `[error, value]`. `checkout()` opens or reuses the payment session of
 * an order, and a paid order returns `PAYMENTS_ALREADY_PAID`. `get()` reads the stored state of an order.
 */
export const payments = {
  checkout: (input: CheckoutInput): Promise<Result<Checkout>> => runtime().checkout(input),
  /** Refresh the stored session after checkout. Authorize the order before calling this. */
  sync: (order: string): Promise<Result<Payment>> => runtime().sync(order),
  get: (order: string): Promise<Result<Payment>> => runtime().get(order),
}

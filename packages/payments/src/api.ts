import { paymentsDiagnostics } from "./errors.ts"
import { installedPayments } from "./runtime.ts"

import type { Checkout, CheckoutInput, Payment, PaymentsResult } from "./types.ts"

function runtime() {
  const installed = installedPayments()
  if (!installed) throw paymentsDiagnostics.PAYMENTS_NOT_INSTALLED()
  return installed
}

/**
 * The payments of the app. Each call returns `[error, value]`. `checkout()` opens or reuses the Checkout Session of
 * an order, and a paid order returns `PAYMENTS_ALREADY_PAID`. `get()` reads the stored state of an order.
 */
export const payments = {
  checkout: (input: CheckoutInput): Promise<PaymentsResult<Checkout>> => runtime().checkout(input),
  get: (order: string): Promise<PaymentsResult<Payment>> => runtime().get(order),
}

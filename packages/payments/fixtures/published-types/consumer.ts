import { definePayments, payments, paymentsErrors, stripe } from "@vite-hub/payments"
import { createPaymentsStore, paymentsClaimMs, paymentsPostgresSchema, paymentsSchema, paymentsTableNames } from "@vite-hub/payments/database"
import { paymentsOperations } from "@vite-hub/payments/operations"
import { createPaymentsRuntime, installedPayments } from "@vite-hub/payments/runtime"
import { hubPayments, paymentsRoute, usesPayments } from "@vite-hub/payments/vite"

import type { Checkout, CheckoutInput, Payment, PaymentEvent, PaymentProvider, PaymentsDefinition, PaymentSession, PaymentSessionRequest, PaymentSessionState, PaymentStatus } from "@vite-hub/payments"
import type { PaymentsStore } from "@vite-hub/payments/database"
import type { PaymentsRuntime } from "@vite-hub/payments/runtime"

export const definition: PaymentsDefinition = definePayments({
  provider: stripe(),
  async onPaid(payment: Payment & { paidAmount: number }) {
    const paid: number = payment.paidAmount
    return paid + payment.attempts
  },
})

const bank: PaymentProvider = {
  id: "qr-bank",
  createSession: async ({ order, attempt, amount }: PaymentSessionRequest): Promise<PaymentSession> => ({ id: `${order}-${attempt}`, url: null, qr: `PAY:${amount}`, expiresAt: null }),
  readSession: async (session: string): Promise<PaymentSessionState> => session ? "open" : "expired",
  webhook: async (request: Request): Promise<PaymentEvent | undefined> => request.headers.has("x-signature") ? { kind: "ignored", type: "ping" } : undefined,
}
export const bankDefinition: PaymentsDefinition = definePayments({ provider: bank, onPaid: () => {} })

const input: CheckoutInput = { order: "order_1", amount: 1990, currency: "eur", name: "Book", successUrl: "https://example.com/thanks", cancelUrl: "https://example.com/cart" }
export async function buy(): Promise<string | undefined> {
  const [error, checkout] = await payments.checkout(input)
  if (error) return `${error.code} ${error.status ?? 500}`
  const result: Checkout = checkout
  const target: string = result.url === null ? result.qr : result.url
  return target
}
export async function read(order: string): Promise<PaymentStatus | undefined> {
  const [, payment] = await payments.get(order)
  return payment?.status
}

export const store: (database: Parameters<typeof createPaymentsStore>[0], provider: string) => PaymentsStore = createPaymentsStore
export const runtime: PaymentsRuntime | undefined = installedPayments()
export const create = createPaymentsRuntime
export const tables = [paymentsSchema, paymentsPostgresSchema, paymentsTableNames, paymentsClaimMs] as const
export const operations = paymentsOperations.length
export const alreadyPaid: number | undefined = paymentsErrors.PAYMENTS_ALREADY_PAID({ order: "order_1" }).status
export const plugin = hubPayments({ database: true })
export const route: string = paymentsRoute
export const used: boolean = usesPayments({ projectRoot: "." })

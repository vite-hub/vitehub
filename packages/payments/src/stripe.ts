/**
 * The Stripe calls of Payments, over `fetch` with no SDK: one Checkout Session per order attempt, and the parse of a
 * signed webhook body. The Idempotency-Key names the order and the attempt, so two concurrent calls for one attempt get
 * the same session from Stripe. This module stores nothing.
 */
import * as v from "valibot"

import { paymentsDiagnostics } from "./errors.ts"

import type { StripeCheckoutParams, StripeParam } from "./types.ts"

export const stripeApi = "https://api.stripe.com/v1"

function appendParam(form: URLSearchParams, key: string, value: StripeParam): void {
  if (value === undefined || value === null) return
  if (Array.isArray(value)) {
    value.forEach((item: StripeParam, index) => appendParam(form, `${key}[${index}]`, item))
    return
  }
  if (typeof value === "object") {
    for (const [name, item] of Object.entries(value)) appendParam(form, `${key}[${name}]`, item)
    return
  }
  form.set(key, String(value))
}

export interface StripeSessionRequest {
  order: string
  attempt: number
  amount: number
  currency: string
  name: string
  email: string | null
  successUrl: string
  cancelUrl: string
  params?: StripeCheckoutParams
}

/** The form body of `POST /v1/checkout/sessions`. App parameters come first, so the order fields always win. */
export function checkoutSessionForm(input: StripeSessionRequest): URLSearchParams {
  const form = new URLSearchParams()
  for (const [key, value] of Object.entries(input.params ?? {})) appendParam(form, key, value)
  form.set("mode", "payment")
  form.set("line_items[0][quantity]", "1")
  form.set("line_items[0][price_data][currency]", input.currency)
  form.set("line_items[0][price_data][unit_amount]", String(input.amount))
  form.set("line_items[0][price_data][product_data][name]", input.name)
  form.set("client_reference_id", input.order)
  form.set("metadata[vitehub_order]", input.order)
  form.set("success_url", input.successUrl)
  form.set("cancel_url", input.cancelUrl)
  if (input.email) form.set("customer_email", input.email)
  return form
}

const sessionResponse = v.object({ id: v.string(), url: v.string(), expires_at: v.optional(v.nullable(v.number())) })
const errorResponse = v.object({ error: v.object({ message: v.optional(v.string()) }) })

export async function createStripeSession(secretKey: string, input: StripeSessionRequest, fetcher: typeof fetch = fetch): Promise<{ id: string, url: string, expiresAt: number | null }> {
  const response = await fetcher(`${stripeApi}/checkout/sessions`, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${secretKey}`,
      "content-type": "application/x-www-form-urlencoded",
      "idempotency-key": `vitehub-payments:${input.order}:${input.attempt}`,
    },
    body: checkoutSessionForm(input),
  })
  const body: unknown = await response.json().catch(() => undefined)
  const session = v.safeParse(sessionResponse, body)
  if (!response.ok || !session.success) {
    const error = v.safeParse(errorResponse, body)
    throw paymentsDiagnostics.PAYMENTS_CHECKOUT_FAILED({ status: response.status, message: (error.success && error.output.error.message) || "no message" })
  }
  const { id, url, expires_at } = session.output
  return { id, url, expiresAt: typeof expires_at === "number" ? expires_at * 1000 : null }
}

const checkoutSession = v.object({
  id: v.string(),
  payment_status: v.optional(v.string()),
  amount_total: v.optional(v.nullable(v.number())),
  currency: v.optional(v.nullable(v.string())),
  payment_intent: v.optional(v.nullable(v.union([v.string(), v.object({ id: v.string() })]))),
  customer_email: v.optional(v.nullable(v.string())),
  customer_details: v.optional(v.nullable(v.object({ email: v.optional(v.nullable(v.string())) }))),
})

const charge = v.object({
  payment_intent: v.optional(v.nullable(v.union([v.string(), v.object({ id: v.string() })]))),
  amount_refunded: v.number(),
})

const event = v.object({ type: v.string(), data: v.object({ object: v.unknown() }) })

export type StripeCheckoutSession = v.InferOutput<typeof checkoutSession>

/** The events that Payments reads. Every other event is `ignored`. */
export type StripeEvent =
  | { kind: "completed", session: StripeCheckoutSession }
  | { kind: "succeeded", session: StripeCheckoutSession }
  | { kind: "failed", session: StripeCheckoutSession }
  | { kind: "refunded", paymentIntent: string, refundedAmount: number }
  | { kind: "ignored", type: string }

const idOf = (value: string | { id: string } | null | undefined) => typeof value === "string" ? value : value?.id ?? null

/** Parses a verified webhook body. Returns `undefined` when the body is not a Stripe event. */
export function parseStripeEvent(body: string): StripeEvent | undefined {
  let json: unknown
  try {
    json = JSON.parse(body)
  }
  catch {
    return undefined
  }
  const parsed = v.safeParse(event, json)
  if (!parsed.success) return undefined
  const { type, data } = parsed.output
  const kinds: Record<string, "completed" | "failed" | "succeeded"> = {
    "checkout.session.completed": "completed",
    "checkout.session.async_payment_succeeded": "succeeded",
    "checkout.session.async_payment_failed": "failed",
    "checkout.session.expired": "failed",
  }
  const kind = kinds[type]
  if (kind) {
    const session = v.safeParse(checkoutSession, data.object)
    return session.success ? { kind, session: session.output } : undefined
  }
  if (type === "charge.refunded") {
    const refunded = v.safeParse(charge, data.object)
    const paymentIntent = refunded.success ? idOf(refunded.output.payment_intent) : null
    return refunded.success && paymentIntent ? { kind: "refunded", paymentIntent, refundedAmount: refunded.output.amount_refunded } : { kind: "ignored", type }
  }
  return { kind: "ignored", type }
}

export function sessionPaymentIntent(session: StripeCheckoutSession): string | null {
  return idOf(session.payment_intent)
}

export function sessionEmail(session: StripeCheckoutSession): string | null {
  return session.customer_details?.email ?? session.customer_email ?? null
}

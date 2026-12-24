/**
 * The Stripe calls of Payments, over `fetch` with no SDK: one Checkout Session per order attempt, the state of a
 * session, and the parse of a signed webhook body. The Idempotency-Key has a digest of the order, the attempt, and a
 * digest of the body, so two concurrent calls with one body get the same session from Stripe, and a call with another
 * body never gets the 400 that Stripe answers for a reused key. While the first call still runs, Stripe can answer the
 * second with 409 `idempotency_key_in_use`, so the second call waits and sends the same request again, at most three
 * times, and then gets the session of the first. The order id is a digest because a header holds only
 * Latin-1. The order id and the creation time of its row go into the metadata of the session and of its PaymentIntent.
 * Stripe copies PaymentIntent metadata to the charge, so a `charge.refunded` event that comes before the paid event
 * still names its row. This module stores nothing.
 */
import * as v from "valibot"

import { paymentsErrors } from "./errors.ts"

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
  createdAt: number
  successUrl: string
  cancelUrl: string
  params?: StripeCheckoutParams
}

const orderParams = new Set(["after_expiration", "cancel_url", "client_reference_id", "customer_email", "line_items", "mode", "success_url"])
const metadataParams = ["metadata", "payment_intent_data[metadata]"]

function reserved(key: string): boolean {
  return orderParams.has(key.split("[", 1)[0]!) || metadataParams.some(prefix => key === prefix || key.startsWith(`${prefix}[vitehub_`))
}

/**
 * The form body of `POST /v1/checkout/sessions`. The app parameters cannot set the fields of the order, in any form, so
 * Stripe charges `amount` once. They also cannot change or clear the `vitehub_` metadata keys.
 */
export function checkoutSessionForm(input: StripeSessionRequest): URLSearchParams {
  const app = new URLSearchParams()
  for (const [key, value] of Object.entries(input.params ?? {})) appendParam(app, key, value)
  const form = new URLSearchParams(Array.from(app).filter(([key]) => !reserved(key)))
  form.set("mode", "payment")
  form.set("line_items[0][quantity]", "1")
  form.set("line_items[0][price_data][currency]", input.currency)
  form.set("line_items[0][price_data][unit_amount]", String(input.amount))
  form.set("line_items[0][price_data][product_data][name]", input.name)
  form.set("client_reference_id", input.order)
  for (const prefix of metadataParams) {
    form.set(`${prefix}[vitehub_order]`, input.order)
    form.set(`${prefix}[vitehub_created_at]`, String(input.createdAt))
  }
  form.set("success_url", input.successUrl)
  form.set("cancel_url", input.cancelUrl)
  if (input.email) form.set("customer_email", input.email)
  return form
}

const sessionResponse = v.object({ id: v.string(), url: v.string(), expires_at: v.optional(v.nullable(v.number())) })
const errorResponse = v.object({ error: v.object({ message: v.optional(v.string()), code: v.optional(v.string()) }) })

async function digest(value: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))
  return Array.from(bytes.slice(0, 12), byte => byte.toString(16).padStart(2, "0")).join("")
}

async function callStripe(fetcher: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetcher(url, init)
  }
  catch (cause) {
    throw paymentsErrors.PAYMENTS_STRIPE_UNREACHABLE({ cause })
  }
}

function errorCode(body: unknown): string | undefined {
  const error = v.safeParse(errorResponse, body)
  return error.success ? error.output.error.code : undefined
}

async function readBody(response: Response): Promise<unknown> {
  return await response.json().catch(() => undefined)
}

function parseStripe<T>(response: Response, body: unknown, schema: v.GenericSchema<unknown, T>): T {
  const parsed = v.safeParse(schema, body)
  if (response.ok && parsed.success) return parsed.output
  const error = v.safeParse(errorResponse, body)
  throw paymentsErrors.PAYMENTS_CHECKOUT_FAILED({ status: response.status, message: (error.success && error.output.error.message) || "no message" })
}

async function readStripe<T>(response: Response, schema: v.GenericSchema<unknown, T>): Promise<T> {
  return parseStripe(response, await readBody(response), schema)
}

const keyInUseRetries = 3
const keyInUseDelayMs = 250

export async function createStripeSession(secretKey: string, input: StripeSessionRequest, fetcher: typeof fetch = fetch): Promise<{ id: string, url: string, expiresAt: number | null }> {
  const body = checkoutSessionForm(input).toString()
  const init: RequestInit = {
    method: "POST",
    headers: {
      "authorization": `Bearer ${secretKey}`,
      "content-type": "application/x-www-form-urlencoded",
      "idempotency-key": `vitehub-payments:${await digest(input.order)}:${input.attempt}:${await digest(body)}`,
    },
    body,
  }
  let response = await callStripe(fetcher, `${stripeApi}/checkout/sessions`, init)
  let answer = await readBody(response)
  for (let retry = 0; retry < keyInUseRetries && response.status === 409 && errorCode(answer) === "idempotency_key_in_use"; retry++) {
    await new Promise(resolve => setTimeout(resolve, keyInUseDelayMs))
    response = await callStripe(fetcher, `${stripeApi}/checkout/sessions`, init)
    answer = await readBody(response)
  }
  const { id, url, expires_at } = parseStripe(response, answer, sessionResponse)
  return { id, url, expiresAt: typeof expires_at === "number" ? expires_at * 1000 : null }
}

const sessionState = v.object({ status: v.picklist(["open", "complete", "expired"]) })

/** The state of a Checkout Session in Stripe: `open`, `complete`, or `expired`. */
export async function readStripeSessionState(secretKey: string, session: string, fetcher: typeof fetch = fetch): Promise<"complete" | "expired" | "open"> {
  const response = await callStripe(fetcher, `${stripeApi}/checkout/sessions/${encodeURIComponent(session)}`, { headers: { authorization: `Bearer ${secretKey}` } })
  return (await readStripe(response, sessionState)).status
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
  amount: v.optional(v.number()),
  amount_refunded: v.number(),
  refunded: v.optional(v.boolean()),
  metadata: v.optional(v.nullable(v.record(v.string(), v.string()))),
})

const event = v.object({ type: v.string(), data: v.object({ object: v.unknown() }) })

export type StripeCheckoutSession = v.InferOutput<typeof checkoutSession>

/** The events that Payments reads. Every other event is `ignored`. */
export type StripeEvent =
  | { kind: "completed", session: StripeCheckoutSession }
  | { kind: "succeeded", session: StripeCheckoutSession }
  | { kind: "failed", session: StripeCheckoutSession }
  | { kind: "refunded", paymentIntent: string, order: { id: string, createdAt: number } | null, refundedAmount: number, full: boolean | undefined }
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
  const kind = Object.hasOwn(kinds, type) ? kinds[type] : undefined
  if (kind) {
    const session = v.safeParse(checkoutSession, data.object)
    return session.success ? { kind, session: session.output } : undefined
  }
  if (type === "charge.refunded") {
    const refunded = v.safeParse(charge, data.object)
    const paymentIntent = refunded.success ? idOf(refunded.output.payment_intent) : null
    if (!refunded.success || !paymentIntent) return { kind: "ignored", type }
    const { amount, amount_refunded, metadata, refunded: full } = refunded.output
    const createdAt = Number(metadata?.vitehub_created_at)
    const order = metadata?.vitehub_order && Number.isSafeInteger(createdAt) ? { id: metadata.vitehub_order, createdAt } : null
    return { kind: "refunded", paymentIntent, order, refundedAmount: amount_refunded, full: full ?? (amount === undefined ? undefined : amount_refunded >= amount) }
  }
  return { kind: "ignored", type }
}

export function sessionPaymentIntent(session: StripeCheckoutSession): string | null {
  return idOf(session.payment_intent)
}

export function sessionEmail(session: StripeCheckoutSession): string | null {
  return session.customer_details?.email ?? session.customer_email ?? null
}

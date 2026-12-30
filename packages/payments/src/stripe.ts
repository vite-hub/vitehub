/**
 * The provider `stripe()`, over `fetch` with no SDK: one Checkout Session per order attempt, the state of a
 * session, and the parse of a signed webhook body. The Idempotency-Key has a digest of the order, the attempt, and a
 * digest of the body, so two concurrent calls with one body get the same session from Stripe, and a call with another
 * body never gets the 400 that Stripe answers for a reused key. While the first call still runs, Stripe can answer the
 * second with 409 `idempotency_key_in_use`, so the second call waits and sends the same request again, at most three
 * times, and then gets the session of the first. The order id is a digest because a header holds only
 * Latin-1. The order id and the creation time of its row go into the metadata of the session and of its PaymentIntent.
 * Stripe copies PaymentIntent metadata to the charge, so a `charge.refunded` event that comes before the paid event
 * still names its row. This module stores nothing.
 */
import { verifyViteHubStripeSignature } from "@vite-hub/internal/secret"
import * as v from "valibot"

import { paymentsErrors } from "./errors.ts"
import { requiredEnv } from "./server-env.ts"

import type { PaymentEvent, PaymentProvider, PaymentSessionRequest, PaymentSessionState, StripeParam } from "./types.ts"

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

const orderParams = new Set(["after_expiration", "cancel_url", "client_reference_id", "customer_email", "line_items", "mode", "success_url"])
const metadataParams = ["metadata", "payment_intent_data[metadata]"]

function reserved(key: string): boolean {
  return orderParams.has(key.split("[", 1)[0]!) || metadataParams.some(prefix => key === prefix || key.startsWith(`${prefix}[vitehub_`))
}

/**
 * The form body of `POST /v1/checkout/sessions`. The app parameters cannot set the fields of the order, in any form, so
 * Stripe charges `amount` once. They also cannot change or clear the `vitehub_` metadata keys.
 */
export function checkoutSessionForm(input: PaymentSessionRequest): URLSearchParams {
  const app = new URLSearchParams()
  for (const [key, value] of Object.entries(input.stripe ?? {})) appendParam(app, key, value)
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

const keyInUseRetries = 3
const keyInUseDelayMs = 250

async function createStripeSession(secretKey: string, input: PaymentSessionRequest, fetcher: typeof fetch = fetch) {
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
  return { id, url, qr: null, expiresAt: typeof expires_at === "number" ? expires_at * 1000 : null }
}

const sessionState = v.object({
  id: v.string(),
  status: v.picklist(["open", "complete", "expired"]),
  payment_status: v.string(),
  payment_intent: v.nullish(v.object({
    id: v.string(),
    latest_charge: v.nullish(v.object({ amount_refunded: v.number(), refunded: v.boolean() })),
  })),
})

async function readStripeSessionState(secretKey: string, session: string, fetcher: typeof fetch = fetch): Promise<PaymentSessionState> {
  const response = await callStripe(fetcher, `${stripeApi}/checkout/sessions/${encodeURIComponent(session)}?expand[]=payment_intent.latest_charge`, { headers: { authorization: `Bearer ${secretKey}` } })
  const body = await readBody(response)
  const current = parseStripe(response, body, sessionState)
  if (current.id !== session) throw paymentsErrors.PAYMENTS_PROVIDER_FAILED({ provider: "stripe" })
  if (current.status !== "complete" || current.payment_status === "unpaid") return current.status
  const paid = sessionEvent("completed", body)
  if (paid?.kind !== "paid" || paid.amount === null || !paid.currency) throw paymentsErrors.PAYMENTS_PROVIDER_FAILED({ provider: "stripe" })
  const latest = current.payment_intent?.latest_charge
  return { ...paid, refundedAmount: latest?.amount_refunded, fullyRefunded: latest?.refunded }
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

const idOf = (value: string | { id: string } | null | undefined) => typeof value === "string" ? value : value?.id ?? null

function sessionEvent(kind: "completed" | "failed" | "succeeded", object: unknown): PaymentEvent | undefined {
  const session = v.safeParse(checkoutSession, object)
  if (!session.success) return undefined
  const { id, payment_status, amount_total, currency, payment_intent, customer_details, customer_email } = session.output
  if (kind === "failed") return { kind, session: id }
  if (kind === "completed" && payment_status !== "paid" && payment_status !== "no_payment_required") return { kind: "processing", session: id }
  return { kind: "paid", session: id, amount: amount_total ?? null, currency: currency ?? null, email: customer_details?.email ?? customer_email ?? null, paymentIntent: idOf(payment_intent) }
}

/** Parses a verified webhook body. Returns `undefined` when the body is not a Stripe event. */
export function parseStripeEvent(body: string): PaymentEvent | undefined {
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
  if (kind) return sessionEvent(kind, data.object)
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

/** `stripe()` with another `fetch`, for tests. */
export function createStripeProvider(fetcher?: typeof fetch): PaymentProvider {
  return {
    id: "stripe",
    allowAmountDifference: true,
    createSession: async request => await createStripeSession(requiredEnv("STRIPE_SECRET_KEY"), request, fetcher),
    readSession: async session => await readStripeSessionState(requiredEnv("STRIPE_SECRET_KEY"), session, fetcher),
    async webhook(request) {
      const secret = requiredEnv("STRIPE_WEBHOOK_SECRET")
      const body = new Uint8Array(await request.arrayBuffer())
      if (!await verifyViteHubStripeSignature(secret, request.headers.get("stripe-signature"), body)) return undefined
      const parsed = parseStripeEvent(new TextDecoder().decode(body))
      if (parsed?.kind !== "paid" || parsed.session.startsWith("cs_local_")) return parsed
      return { kind: "sync", session: parsed.session }
    },
  }
}

/**
 * Stripe Checkout over `fetch`, with no Stripe SDK. It reads `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` from the
 * server env when a request needs them, so a build needs neither.
 */
export function stripe(): PaymentProvider {
  return createStripeProvider()
}

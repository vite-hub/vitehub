import { decodeViteHubBase64Key, isViteHubSecretEqual, viteHubHmacSha256 } from "@vite-hub/internal/secret"
import * as v from "valibot"

import { paymentsErrors } from "./errors.ts"
import { requiredEnv } from "./server-env.ts"

import type { PaymentEvent, PaymentProvider } from "./types.ts"

const checkout = v.object({
  id: v.string(),
  url: v.pipe(v.string(), v.url()),
  expires_at: v.pipe(v.string(), v.isoTimestamp()),
  product: v.object({ id: v.string(), is_recurring: v.literal(false) }),
  currency: v.string(),
  amount: v.number(),
})
const state = v.object({ id: v.string(), status: v.picklist(["open", "expired", "confirmed", "succeeded", "failed"]) })
const order = v.object({
  id: v.string(),
  checkout_id: v.string(),
  subscription_id: v.null(),
  status: v.picklist(["paid", "partially_refunded", "refunded"]),
  subtotal_amount: v.number(),
  total_amount: v.number(),
  currency: v.string(),
  refunded_amount: v.number(),
  refunded_tax_amount: v.number(),
  customer: v.object({ email: v.string() }),
})
const notification = v.object({ type: v.string(), data: v.object({ id: v.string(), status: v.optional(v.string()), checkout_id: v.nullish(v.string()), subscription_id: v.nullish(v.string()) }) })
const notificationJson = v.pipe(v.string(), v.parseJson(), notification)
const orders = v.object({ items: v.array(order) })
const maxSignatureTokens = 32

async function verified(request: Request) {
  const id = request.headers.get("webhook-id")
  const time = request.headers.get("webhook-timestamp")
  const signatures = request.headers.get("webhook-signature")
  if (!id || !time || !signatures || !/^\d+$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > 300) return
  const parts = signatures.split(" ", maxSignatureTokens + 1)
  if (parts.length > maxSignatureTokens) return
  const candidates: string[] = []
  for (const part of parts) {
    if (part.startsWith("v1,") && part.length > 3) candidates.push(part.slice(3))
  }
  if (!candidates.length) return
  const body = await request.text()
  const secret = requiredEnv("POLAR_WEBHOOK_SECRET")
  const key = secret.startsWith("whsec_") ? decodeViteHubBase64Key(secret.slice(6)) : secret
  if (!key) return
  // Legacy Polar endpoints sign with the entire prefixed secret.
  const message = `${id}.${time}.${body}`
  let matched = false
  for (const signingKey of typeof key === "string" ? [key] : [key, secret]) {
    const expected = btoa(String.fromCharCode(...await viteHubHmacSha256(signingKey, message)))
    for (const candidate of candidates) matched = isViteHubSecretEqual(candidate, expected) || matched
  }
  if (!matched) return
  const parsed = v.safeParse(notificationJson, body)
  return parsed.success ? parsed.output : undefined
}

function payment(item: v.InferOutput<typeof order>, session: string): Extract<PaymentEvent, { kind: "paid" }> {
  if (item.checkout_id !== session) throw paymentsErrors.PAYMENTS_PROVIDER_FAILED({ provider: "polar" })
  return {
    kind: "paid",
    session,
    paymentIntent: item.id,
    amount: item.total_amount,
    subtotal: item.subtotal_amount,
    currency: item.currency,
    email: item.customer.email,
    refundedAmount: item.refunded_amount + item.refunded_tax_amount,
    fullyRefunded: item.status === "refunded",
  }
}

/** Polar Checkout for one-time purchases. Use a separate product and organization token in the sandbox. */
export function polar({ sandbox = false } = {}): PaymentProvider {
  const api = sandbox ? "https://sandbox-api.polar.sh/v1" : "https://api.polar.sh/v1"
  async function call<T>(path: string, schema: v.GenericSchema<unknown, T>, body?: string): Promise<T> {
    const response = await fetch(api + path, {
      method: body ? "POST" : "GET",
      headers: { "authorization": `Bearer ${requiredEnv("POLAR_ACCESS_TOKEN")}`, "content-type": "application/json" },
      body,
    })
    if (!response.ok) throw paymentsErrors.PAYMENTS_PROVIDER_FAILED({ provider: "polar", cause: new Error(`Polar HTTP ${response.status}`) })
    return v.parse(schema, await response.json())
  }

  return {
    id: "polar",
    async createSession(input) {
      const product = requiredEnv("POLAR_PRODUCT_ID")
      const result = await call("/checkouts/", checkout, JSON.stringify({
        products: [product],
        prices: { [product]: [{ amount_type: "fixed", tax_behavior: "exclusive", price_amount: input.amount, price_currency: input.currency }] },
        currency: input.currency,
        allow_discount_codes: false,
        customer_email: input.email,
        success_url: input.successUrl.replaceAll("{CHECKOUT_SESSION_ID}", "{CHECKOUT_ID}"),
        return_url: input.cancelUrl,
        metadata: { vitehub_order: input.order, vitehub_attempt: input.attempt },
      }))
      if (result.product.id !== product || result.amount !== input.amount || result.currency !== input.currency) throw paymentsErrors.PAYMENTS_PROVIDER_FAILED({ provider: "polar" })
      return { id: result.id, url: result.url, qr: null, expiresAt: Date.parse(result.expires_at) }
    },
    async readSession(session) {
      const id = encodeURIComponent(session)
      const current = await call(`/checkouts/${id}`, state)
      if (current.id !== session) throw paymentsErrors.PAYMENTS_PROVIDER_FAILED({ provider: "polar" })
      if (current.status === "expired" || current.status === "failed") return "expired"
      if (current.status === "open") return "open"
      if (current.status !== "succeeded") return "complete"
      const { items } = await call(`/orders/?checkout_id=${id}`, orders)
      if (items.length !== 1) throw paymentsErrors.PAYMENTS_PROVIDER_FAILED({ provider: "polar" })
      return payment(items[0]!, session)
    },
    async webhook(request) {
      const event = await verified(request)
      if (!event) return
      const { type, data } = event
      if (type === "checkout.updated" && (data.status === "expired" || data.status === "failed")) return { kind: "failed", session: data.id }
      if ((type === "order.paid" || type === "order.refunded") && data.checkout_id && !data.subscription_id) {
        return { kind: "sync", session: data.checkout_id }
      }
      return { kind: "ignored", type }
    },
  }
}

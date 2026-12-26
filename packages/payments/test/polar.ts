import { createHmac } from "node:crypto"

export const checkout = {
  id: "session", url: "https://sandbox.polar.sh/checkout/example", expires_at: "2027-01-15T12:00:00Z",
  product: { id: "book", is_recurring: false }, amount: 1990, currency: "eur", status: "succeeded",
}
export const paid = {
  id: "payment", checkout_id: checkout.id, subscription_id: null, status: "paid", customer: { email: "buyer@example.com" },
  subtotal_amount: 1990, total_amount: 2300, currency: "eur", refunded_amount: 0, refunded_tax_amount: 0,
}

export function notification(type = "order.paid", age = 0, secret = "polar_secret", data: typeof paid | { id: string, status: string } = paid) {
  const time = String(Math.floor(Date.now() / 1000) - age)
  const body = JSON.stringify({ type, data })
  const signature = createHmac("sha256", secret).update(`msg.${time}.${body}`).digest("base64")
  return new Request("https://shop.test/_vitehub/payments/webhook", {
    method: "POST", body, headers: { "webhook-id": "msg", "webhook-timestamp": time, "webhook-signature": `v1,old v1,${signature}` },
  })
}

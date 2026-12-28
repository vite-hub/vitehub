import { createHmac } from "node:crypto"

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { polar } from "../src/index.ts"
import { createStripeProvider } from "../src/stripe.ts"
import { checkout, notification, paid } from "./polar.ts"
import { completed, dialects, makeRuntime, order, signedRequest, stripeServer, webhookSecret } from "./setup.ts"

beforeEach(() => {
  vi.stubEnv("POLAR_ACCESS_TOKEN", "polar_test")
  vi.stubEnv("POLAR_PRODUCT_ID", "book")
  vi.stubEnv("POLAR_WEBHOOK_SECRET", "polar_secret")
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function shop() {
  const onPaid = vi.fn()
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(checkout))
  vi.stubGlobal("fetch", fetcher)
  const { runtime } = makeRuntime(await dialects.sqlite(), onPaid, { provider: polar({ sandbox: true }), local: false })
  expect((await runtime.checkout(order()))[1]).toMatchObject({ session: checkout.id, url: checkout.url })
  function current(item: typeof paid) {
    fetcher.mockResolvedValueOnce(Response.json(checkout)).mockResolvedValueOnce(Response.json({ items: [item] }))
  }
  return { runtime, fetcher, onPaid, current }
}

it("checks Polar on return, delivers once with tax and reads cumulative refunds from the order", async () => {
  const { runtime, fetcher, onPaid, current } = await shop()
  expect(fetcher.mock.calls[0]![0]).toBe("https://sandbox-api.polar.sh/v1/checkouts/")
  expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toMatchObject({
    prices: { book: [{ amount_type: "fixed", tax_behavior: "exclusive", price_amount: 1990, price_currency: "eur" }] },
    success_url: "https://shop.test/done?s={CHECKOUT_ID}", return_url: order().cancelUrl, allow_discount_codes: false,
  })
  current(paid)
  expect((await runtime.sync("order-1"))[1]).toMatchObject({ status: "fulfilled", paidAmount: 2300 })
  expect(fetcher.mock.calls[2]![0]).toBe("https://sandbox-api.polar.sh/v1/orders/?checkout_id=session")
  current(paid)
  expect((await runtime.fetch(notification())).status).toBe(200)
  expect(onPaid).toHaveBeenCalledOnce()
  current({ ...paid, status: "partially_refunded", refunded_amount: 100, refunded_tax_amount: 15 })
  expect((await runtime.fetch(notification("order.refunded"))).status).toBe(200)
  expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", refundedAmount: 115 })
})

it("waits for confirmation and only releases the order after a terminal failure", async () => {
  const { runtime, fetcher, onPaid } = await shop()
  fetcher.mockResolvedValueOnce(Response.json({ id: checkout.id, status: "confirmed" }))
  expect((await runtime.fetch(notification())).status).toBe(409)
  fetcher.mockResolvedValueOnce(Response.json({ id: checkout.id, status: "failed" }))
  expect((await runtime.sync("order-1"))[1]?.status).toBe("failed")
  expect(onPaid).not.toHaveBeenCalled()
})

it.each(["standard", "legacy"])("verifies %s Polar webhooks with a prefixed secret", async (format) => {
  const { runtime, current, onPaid } = await shop()
  const secret = `whsec_${btoa("polar_secret")}`
  vi.stubEnv("POLAR_WEBHOOK_SECRET", secret)
  expect((await runtime.fetch(notification("order.paid", 0, "wrong"))).status).toBe(400)
  current(paid)
  expect((await runtime.fetch(notification("order.paid", 0, format === "legacy" ? secret : "polar_secret"))).status).toBe(200)
  expect(onPaid).toHaveBeenCalledOnce()
})

it("rejects malformed prefixed Polar secrets", async () => {
  const { runtime } = await shop()
  vi.stubEnv("POLAR_WEBHOOK_SECRET", "whsec_invalid!")
  expect((await runtime.fetch(notification("order.paid", 0, "whsec_invalid!"))).status).toBe(400)
})

it("rejects stale and forged notifications before fetching the Polar order", async () => {
  const { runtime, fetcher } = await shop()
  expect((await runtime.fetch(notification("order.paid", 301))).status).toBe(400)
  expect((await runtime.fetch(notification("order.paid", 0, "wrong"))).status).toBe(400)
  expect(fetcher).toHaveBeenCalledOnce()
})

it("accepts up to 32 Polar signature tokens and rejects tampered headers or >32 tokens", async () => {
  const { runtime, fetcher, current } = await shop()
  const time = String(Math.floor(Date.now() / 1000))
  const body = JSON.stringify({ type: "order.paid", data: paid })
  const valid = createHmac("sha256", "polar_secret").update(`msg.${time}.${body}`).digest("base64")
  const makeRequest = (signatureHeader: string, requestBody = body) => new Request("https://shop.test/_vitehub/payments/webhook", {
    method: "POST",
    body: requestBody,
    headers: { "webhook-id": "msg", "webhook-timestamp": time, "webhook-signature": signatureHeader },
  })

  expect((await runtime.fetch(makeRequest("v1,bad1 v1,bad2"))).status).toBe(400)
  expect((await runtime.fetch(makeRequest(`v1,${valid}`, `${body} `))).status).toBe(400)
  expect((await runtime.fetch(makeRequest("v2,notv1 v1,"))).status).toBe(400)

  const overCap = [...Array.from({ length: 32 }, (_, index) => `v1,bad${index}`), `v1,${valid}`].join(" ")
  expect((await runtime.fetch(makeRequest(overCap))).status).toBe(400)
  expect(fetcher).toHaveBeenCalledOnce()

  current(paid)
  const atCap = [...Array.from({ length: 31 }, (_, index) => `v1,bad${index}`), `v1,${valid}`].join(" ")
  expect((await runtime.fetch(makeRequest(atCap))).status).toBe(200)
})

it("does not deliver a stale paid event after Polar refunded the payment", async () => {
  const { runtime, onPaid, current } = await shop()
  current({ ...paid, status: "refunded", refunded_amount: 1990, refunded_tax_amount: 310 })
  expect((await runtime.fetch(notification())).status).toBe(200)
  expect(onPaid).not.toHaveBeenCalled()
  expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "refunded", refundedAmount: 2300 })
})

it("checks Stripe on return and reads the current charge again on a late paid event", async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret)
  const stripe = stripeServer()
  const onPaid = vi.fn()
  const { runtime } = makeRuntime(await dialects.sqlite(), onPaid, { provider: createStripeProvider(stripe.fetcher) })
  const [, session] = await runtime.checkout(order())
  const id = session!.session
  const payment = { kind: "paid" as const, session: id, amount: 1990, currency: "eur", paymentIntent: "pi_one", email: null }
  stripe.states.set(id, payment)
  expect((await runtime.sync("order-1"))[1]).toMatchObject({ status: "fulfilled" })
  stripe.states.set(id, { ...payment, refundedAmount: 1990, fullyRefunded: true })
  expect((await runtime.fetch(await signedRequest(completed(id)))).status).toBe(200)
  expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "refunded", refundedAmount: 1990 })
  expect(onPaid).toHaveBeenCalledOnce()
})

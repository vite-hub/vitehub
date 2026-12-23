import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { checkoutSessionForm } from "../src/stripe.ts"
import { completed, dialects, makeRuntime, order, signedRequest, webhookSecret } from "./setup.ts"

beforeEach(() => vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret))
afterEach(() => vi.unstubAllEnvs())

function fakeStripe(seen: { keys: string[], bodies: URLSearchParams[], rowsAtCall: number[] }, runtime: () => { get: (order: string) => Promise<unknown[]> }) {
  const sessions = new Map<string, string>()
  return vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const key = new Headers(init?.headers).get("idempotency-key") ?? ""
    seen.keys.push(key)
    seen.bodies.push(new URLSearchParams(String(init?.body)))
    const [, row] = await runtime().get("order-1")
    seen.rowsAtCall.push(row ? 1 : 0)
    await new Promise(resolve => setTimeout(resolve, 5))
    if (!sessions.has(key)) sessions.set(key, `cs_test_${sessions.size + 1}`)
    const id = sessions.get(key)!
    return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: 1_900_000_000 })
  })
}

describe.each(Object.entries(dialects))("checkout on %s", (_, open) => {
  it("stores the row before the Stripe call and gives two concurrent calls one session", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
    const db = await open()
    const seen = { keys: [] as string[], bodies: [] as URLSearchParams[], rowsAtCall: [] as number[] }
    const holder: { runtime?: ReturnType<typeof makeRuntime>["runtime"] } = {}
    const fetcher = fakeStripe(seen, () => holder.runtime!)
    holder.runtime = makeRuntime(db, () => {}, { fetch: fetcher }).runtime
    const [a, b] = await Promise.all([holder.runtime.checkout(order()), holder.runtime.checkout(order())])
    expect(a[1]!.session).toBe(b[1]!.session)
    expect(new Set(seen.keys)).toEqual(new Set(["vitehub-payments:order-1:1"]))
    expect(seen.rowsAtCall.every(Boolean)).toBe(true)
    const [, third] = await holder.runtime.checkout(order())
    expect(third).toEqual(a[1])
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(2)
    expect((await holder.runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: a[1]!.session })
  })

  it("refuses a paid order and an order with another price", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const { runtime } = makeRuntime(await open(), () => {})
    const [, first] = await runtime.checkout(order())
    expect((await runtime.checkout({ ...order(), amount: 2990 }))[0]).toMatchObject({ code: "PAYMENTS_ORDER_CHANGED" })
    await runtime.fetch(await signedRequest(completed(first!.session)))
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_ALREADY_PAID" })
  })

  it("needs the secret key outside a development server", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const { runtime } = makeRuntime(await open(), () => {}, { local: false })
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_NOT_CONFIGURED" })
    expect((await runtime.checkout({ ...order(), amount: 1.5 }))[0]).toMatchObject({ code: "PAYMENTS_INPUT_INVALID" })
  })

  it("pays on the local page and sends the payer to the success URL", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(await open(), onPaid)
    const [, checkout] = await runtime.checkout(order())
    expect(checkout!.url).toBe(`/_vitehub/payments/local/${checkout!.session}`)
    const page = await runtime.fetch(new Request(`https://shop.test${checkout!.url}`))
    expect(await page.text()).toContain("Printed book")
    const paid = await runtime.fetch(new Request(`https://shop.test${checkout!.url}`, { method: "POST", body: new URLSearchParams({ action: "pay" }) }))
    expect(paid.status).toBe(303)
    expect(paid.headers.get("location")).toBe(`https://shop.test/done?s=${checkout!.session}`)
    expect(onPaid).toHaveBeenCalledOnce()
  })
})

it("passes Stripe options through and keeps the order fields", () => {
  const form = checkoutSessionForm({
    order: "o1", attempt: 1, amount: 1990, currency: "eur", name: "Book", email: null, successUrl: "https://a.test/ok", cancelUrl: "https://a.test/no",
    params: { "locale": "es", "allow_promotion_codes": true, "custom_text": { submit: { message: "Sold by Shop" } }, "discounts": [{ promotion_code: "promo_1" }], "mode": "subscription" },
  })
  expect(Object.fromEntries(form)).toMatchObject({
    "locale": "es",
    "allow_promotion_codes": "true",
    "custom_text[submit][message]": "Sold by Shop",
    "discounts[0][promotion_code]": "promo_1",
    "mode": "payment",
    "line_items[0][price_data][unit_amount]": "1990",
    "client_reference_id": "o1",
  })
})

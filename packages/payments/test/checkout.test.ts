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

function stripeServer(options: { rejectEmail?: string } = {}) {
  const keys = new Map<string, { body: string, id: string }>()
  const sessionBodies = new Map<string, URLSearchParams>()
  const states = new Map<string, string>()
  const posts: string[] = []
  const gets: string[] = []
  let dropNextResponse = false
  let failGets = false
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname
    if (init?.method !== "POST") {
      const id = path.split("/").at(-1)!
      gets.push(id)
      if (failGets) return Response.json({ error: { message: "Stripe is down" } }, { status: 500 })
      return Response.json({ id, status: states.get(id) ?? "open", payment_status: states.get(id) === "complete" ? "paid" : "unpaid" })
    }
    const key = new Headers(init.headers).get("idempotency-key") ?? ""
    const body = String(init.body)
    posts.push(key)
    const known = keys.get(key)
    if (known && known.body !== body) return Response.json({ error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters they were first used with." } }, { status: 400 })
    const id = known?.id ?? `cs_test_${keys.size + 1}`
    keys.set(key, { body, id })
    if (options.rejectEmail && new URLSearchParams(body).get("customer_email") === options.rejectEmail) return Response.json({ error: { message: "Invalid email address" } }, { status: 400 })
    sessionBodies.set(id, new URLSearchParams(body))
    if (dropNextResponse) {
      dropNextResponse = false
      throw new TypeError("fetch failed")
    }
    return Response.json({ id, url: `https://checkout.stripe.com/c/pay/${id}`, expires_at: 1_800_086_400 })
  })
  return {
    fetcher,
    posts,
    gets,
    states,
    sessionBodies,
    dropNextResponse: () => { dropNextResponse = true },
    failGets: (value: boolean) => { failGets = value },
  }
}

const afterExpiry = 1_800_086_401_000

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
    expect(a[1]!.url).toBe(`https://checkout.stripe.com/c/pay/${a[1]!.session}`)
    expect(b[1]!.url).toBe(a[1]!.url)
    expect(new Set(seen.keys).size).toBe(1)
    expect(seen.keys[0]).toMatch(/^vitehub-payments:[0-9a-f]{24}:1:[0-9a-f]{24}$/)
    expect(seen.rowsAtCall.every(Boolean)).toBe(true)
    const [, third] = await holder.runtime.checkout(order())
    expect(third).toEqual(a[1])
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(2)
    expect((await holder.runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: a[1]!.session })
  })

  it("a late checkout response preserves processing", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    const fetcher = vi.fn(async () => {
      if (calls++ === 0) await held
      return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1", expires_at: 1_800_086_400 })
    })
    const { runtime } = makeRuntime(await open(), () => {}, { fetch: fetcher })
    const late = runtime.checkout(order())
    await vi.waitFor(() => expect(calls).toBe(1), { timeout: 5000 })
    const [, first] = await runtime.checkout(order())
    expect(first?.url).toBe("https://checkout.stripe.com/c/pay/cs_test_1")
    await runtime.fetch(await signedRequest(completed("cs_test_1", { payment_status: "unpaid" })))
    release()
    expect((await late)[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
  })

  it("refuses a paid order and an order with another price", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const { runtime } = makeRuntime(await open(), () => {})
    const [, first] = await runtime.checkout(order())
    const [changed] = await runtime.checkout({ ...order(), amount: 2990 })
    expect(changed).toMatchObject({ code: "PAYMENTS_ORDER_CHANGED" })
    expect(changed?.status).toBe(409)
    await runtime.fetch(await signedRequest(completed(first!.session)))
    const [paid] = await runtime.checkout(order())
    expect(paid).toMatchObject({ code: "PAYMENTS_ALREADY_PAID" })
    expect(paid?.status).toBe(409)
    const [missing] = await runtime.get("order-2")
    expect(missing?.status).toBe(404)
  })

  it("needs the secret key outside a development server", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const { runtime } = makeRuntime(await open(), () => {}, { local: false })
    const [configured] = await runtime.checkout(order())
    expect(configured).toMatchObject({ code: "PAYMENTS_NOT_CONFIGURED" })
    expect(configured?.status).toBe(503)
    const [invalid] = await runtime.checkout({ ...order(), amount: 1.5 })
    expect(invalid).toMatchObject({ code: "PAYMENTS_INPUT_INVALID" })
    expect(invalid?.status).toBe(400)
  })

  it("rejects edited local return URLs before payment or cancellation", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(await open(), onPaid)
    const [, checkout] = await runtime.checkout(order())
    for (const action of ["cancel", "pay"]) {
      const url = new URL(checkout!.url)
      url.searchParams.set(action === "pay" ? "success" : "cancel", "mailto:a@b.com")
      const response = await runtime.fetch(new Request(url, { method: "POST", body: new URLSearchParams({ action }) }))
      expect(response.status).toBe(400)
    }
    expect(onPaid).not.toHaveBeenCalled()
  })

  it("pays on the local page and sends the payer to the success URL", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(await open(), onPaid)
    const [, checkout] = await runtime.checkout(order())
    expect(checkout!.url.startsWith(`https://shop.test/_vitehub/payments/local/${checkout!.session}?`)).toBe(true)
    const page = await runtime.fetch(new Request(checkout!.url))
    const html = await page.text()
    expect(html).toContain("Printed book")
    const { pathname, search } = new URL(checkout!.url)
    expect(html).toContain(`action="${`${pathname}${search}`.replaceAll("&", "&#38;")}"`)
    const paid = await runtime.fetch(new Request(checkout!.url, { method: "POST", body: new URLSearchParams({ action: "pay" }) }))
    expect(paid.status).toBe(303)
    expect(paid.headers.get("location")).toBe(`https://shop.test/done?s=${checkout!.session}`)
    expect(onPaid).toHaveBeenCalledOnce()
  })

  it("keeps a processing bank payment after its session expires, and completes it later", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const onPaid = vi.fn()
    const { runtime, clock } = makeRuntime(await open(), onPaid)
    const [, first] = await runtime.checkout(order())
    await runtime.fetch(await signedRequest(completed(first!.session, { payment_status: "unpaid" })))
    clock.now += 25 * 3_600_000
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: first!.session })
    const late = await runtime.fetch(await signedRequest({ ...completed(first!.session), type: "checkout.session.async_payment_succeeded" }))
    expect(late.status).toBe(200)
    expect(onPaid).toHaveBeenCalledOnce()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled" })
  })

  it("asks Stripe before it replaces a session that the clock says expired", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
    const stripe = stripeServer()
    const onPaid = vi.fn()
    const { runtime, clock } = makeRuntime(await open(), onPaid, { fetch: stripe.fetcher })
    const [, first] = await runtime.checkout(order())
    clock.now = afterExpiry

    stripe.states.set(first!.session, "open")
    expect((await runtime.checkout(order()))[1]).toEqual(first)

    stripe.failGets(true)
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_CHECKOUT_FAILED" })
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: first!.session })
    stripe.failGets(false)

    stripe.states.set(first!.session, "complete")
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
    expect(stripe.gets).toEqual([first!.session, first!.session, first!.session])
    expect(stripe.posts).toHaveLength(1)
    const late = await runtime.fetch(await signedRequest(completed(first!.session)))
    expect(late.status).toBe(200)
    expect(onPaid).toHaveBeenCalledOnce()
  })

  it("opens a new session when Stripe says the old one expired", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
    const stripe = stripeServer()
    const { runtime, clock } = makeRuntime(await open(), () => {}, { fetch: stripe.fetcher })
    const [, first] = await runtime.checkout(order())
    clock.now = afterExpiry
    stripe.states.set(first!.session, "expired")
    const [error, second] = await runtime.checkout(order())
    expect(error).toBeUndefined()
    expect(second!.session).not.toBe(first!.session)
    expect(stripe.gets).toEqual([first!.session])
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: second!.session })
  })

  it("recovers when the process stopped after Stripe made the session, and the next call has other parameters", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
    const stripe = stripeServer()
    const { runtime } = makeRuntime(await open(), () => {}, { fetch: stripe.fetcher })
    stripe.dropNextResponse()
    const [unreachable] = await runtime.checkout(order())
    expect(unreachable).toMatchObject({ code: "PAYMENTS_STRIPE_UNREACHABLE" })
    expect(unreachable?.status).toBe(502)
    const [error, checkout] = await runtime.checkout({ ...order(), successUrl: "https://shop.test/thanks", stripe: { locale: "es" } })
    expect(error).toBeUndefined()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: checkout!.session })
    expect((await runtime.checkout(order()))[1]).toEqual(checkout)
  })

  it("sends the new email and name of a retry while the order has no session", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
    const stripe = stripeServer({ rejectEmail: "buyer@example" })
    const { runtime } = makeRuntime(await open(), () => {}, { fetch: stripe.fetcher })
    const [refused] = await runtime.checkout({ ...order(), email: "buyer@example" })
    expect(refused).toMatchObject({ code: "PAYMENTS_CHECKOUT_FAILED" })
    const [error, checkout] = await runtime.checkout({ ...order(), name: "Signed book" })
    expect(error).toBeUndefined()
    expect(stripe.sessionBodies.get(checkout!.session)?.get("customer_email")).toBe("buyer@example.com")
    expect(stripe.sessionBodies.get(checkout!.session)?.get("line_items[0][price_data][product_data][name]")).toBe("Signed book")
    expect((await runtime.get("order-1"))[1]).toMatchObject({ email: "buyer@example.com", name: "Signed book", session: checkout!.session })
    expect((await runtime.checkout({ ...order(), email: "other@example.com" }))[1]).toEqual(checkout)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ email: "buyer@example.com" })
  })

  it("gives two concurrent calls with different emails one session, and stores the email of that session", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
    const stripe = stripeServer()
    const { runtime } = makeRuntime(await open(), () => {}, { fetch: stripe.fetcher })
    const [a, b] = await Promise.all([runtime.checkout({ ...order(), email: "a@example.com" }), runtime.checkout({ ...order(), email: "b@example.com" })])
    expect(a[1]!.session).toBe(b[1]!.session)
    const [, row] = await runtime.get("order-1")
    expect(row).toMatchObject({ session: a[1]!.session })
    expect(stripe.sessionBodies.get(a[1]!.session)?.get("customer_email")).toBe(row!.email)
  })

  it("keeps the return URLs of a local session when the dev server reloads before Pay", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const db = await open()
    const [, checkout] = await makeRuntime(db, () => {}).runtime.checkout(order())
    const { runtime: reloaded } = makeRuntime(db, () => {})
    const paid = await reloaded.fetch(new Request(new URL(checkout!.url, "https://shop.test"), { method: "POST", body: new URLSearchParams({ action: "pay" }) }))
    expect(paid.headers.get("location")).toBe(`https://shop.test/done?s=${checkout!.session}`)
    const [, other] = await reloaded.checkout(order("order-2"))
    const cancelled = await makeRuntime(db, () => {}).runtime.fetch(new Request(new URL(other!.url, "https://shop.test"), { method: "POST", body: new URLSearchParams({ action: "cancel" }) }))
    expect(cancelled.headers.get("location")).toBe("https://shop.test/cart")
  })

  it("shows the price on the local page in the digits of the currency", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const { runtime } = makeRuntime(await open(), () => {})
    const [, yen] = await runtime.checkout({ ...order("order-jpy"), currency: "JPY", amount: 1990 })
    expect(await (await runtime.fetch(new Request(`https://shop.test${yen!.url}`))).text()).toContain("¥1,990")
    const [, dinar] = await runtime.checkout({ ...order("order-kwd"), currency: "KWD", amount: 1990 })
    expect(await (await runtime.fetch(new Request(`https://shop.test${dinar!.url}`))).text()).toContain("KWD\u00A01.990")
  })

  it("names the missing table when the migration did not run", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "")
    const { runtime } = makeRuntime(await open(false), () => {})
    const [error] = await runtime.checkout(order())
    expect(error?.message).toContain("the table vitehub_payments is missing")
  })
})

it("passes Stripe options through and keeps the order fields", () => {
  const form = checkoutSessionForm({
    order: "o1", attempt: 1, amount: 1990, currency: "eur", name: "Book", email: null, createdAt: 1700, successUrl: "https://a.test/ok", cancelUrl: "https://a.test/no",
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

it("drops the Stripe options that would change the charge or the order fields", () => {
  const form = checkoutSessionForm({
    order: "o1", attempt: 1, amount: 1990, currency: "eur", name: "Book", email: null, createdAt: 1700, successUrl: "https://a.test/ok", cancelUrl: "https://a.test/no",
    params: {
      "line_items": [{ quantity: 1 }, { price: "price_extra", quantity: 3 }],
      "line_items[0][adjustable_quantity][enabled]": true,
      "client_reference_id": "other",
      "success_url": "https://evil.test",
      "cancel_url[x]": "y",
      "customer_email": "other@example.com",
      "metadata": { vitehub_order: "other", campaign: "spring" },
      "metadata[vitehub_order]": "other",
      "payment_intent_data": { description: "Book order", metadata: { vitehub_created_at: "1", campaign: "spring" } },
      "payment_intent_data[metadata][vitehub_order]": "other",
      "after_expiration": { recovery: { enabled: true, allow_promotion_codes: true } },
    },
  })
  expect([...form.keys()].filter(key => key.startsWith("after_expiration"))).toEqual([])
  expect([...form.keys()].filter(key => key.startsWith("line_items")).sort()).toEqual([
    "line_items[0][price_data][currency]",
    "line_items[0][price_data][product_data][name]",
    "line_items[0][price_data][unit_amount]",
    "line_items[0][quantity]",
  ])
  expect(Object.fromEntries(form)).toMatchObject({
    "client_reference_id": "o1",
    "success_url": "https://a.test/ok",
    "metadata[vitehub_order]": "o1",
    "metadata[campaign]": "spring",
    "payment_intent_data[description]": "Book order",
    "payment_intent_data[metadata][vitehub_order]": "o1",
    "payment_intent_data[metadata][vitehub_created_at]": "1700",
    "payment_intent_data[metadata][campaign]": "spring",
  })
  expect(form.has("cancel_url[x]")).toBe(false)
  expect(form.has("customer_email")).toBe(false)
})

it("keeps the vitehub metadata when the Stripe options try to clear it", () => {
  const form = checkoutSessionForm({
    order: "o1", attempt: 1, amount: 1990, currency: "eur", name: "Book", email: null, createdAt: 1700, successUrl: "https://a.test/ok", cancelUrl: "https://a.test/no",
    params: { "metadata": "", "payment_intent_data[metadata]": "" },
  })
  expect(form.has("metadata")).toBe(false)
  expect(form.has("payment_intent_data[metadata]")).toBe(false)
  expect(form.get("payment_intent_data[metadata][vitehub_order]")).toBe("o1")
})

it("sends an idempotency key that fetch accepts for a non-Latin order id", async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
  const keys: string[] = []
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    keys.push(new Headers(init?.headers).get("idempotency-key") ?? "")
    return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1", expires_at: 1_900_000_000 })
  })
  const { runtime } = makeRuntime(await dialects.sqlite(), () => {}, { fetch: fetcher })
  const [error] = await runtime.checkout(order("заказ-1"))
  expect(error).toBeUndefined()
  expect(keys[0]).toMatch(/^vitehub-payments:[0-9a-f]{24}:1:[0-9a-f]{24}$/)
})

it("sends the same request again while Stripe still runs the first request with its key", async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
  const keys: string[] = []
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    keys.push(new Headers(init?.headers).get("idempotency-key") ?? "")
    if (keys.length === 1) return Response.json({ error: { code: "idempotency_key_in_use", message: "Another request with this key is in progress." } }, { status: 409 })
    return Response.json({ id: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1", expires_at: 1_900_000_000 })
  })
  const { runtime } = makeRuntime(await dialects.sqlite(), () => {}, { fetch: fetcher })
  const [error, checkout] = await runtime.checkout(order())
  expect(error).toBeUndefined()
  expect(checkout!.session).toBe("cs_test_1")
  expect(keys).toHaveLength(2)
  expect(keys[1]).toBe(keys[0])
})

it("does not send the request again for another 409", async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
  const fetcher = vi.fn(async () => Response.json({ error: { code: "lock_timeout", message: "Could not lock the object." } }, { status: 409 }))
  const { runtime } = makeRuntime(await dialects.sqlite(), () => {}, { fetch: fetcher })
  const [error] = await runtime.checkout(order())
  expect(error).toMatchObject({ code: "PAYMENTS_CHECKOUT_FAILED" })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it("refuses local return URLs that are not http or https", async () => {
  vi.stubEnv("STRIPE_SECRET_KEY", "")
  const { runtime } = makeRuntime(await dialects.sqlite(), () => {})
  const [success] = await runtime.checkout({ ...order(), successUrl: "mailto:a@b.com" })
  expect(success).toMatchObject({ code: "PAYMENTS_INPUT_INVALID" })
  const [cancel] = await runtime.checkout({ ...order(), cancelUrl: "data:text/plain,x" })
  expect(cancel).toMatchObject({ code: "PAYMENTS_INPUT_INVALID" })
})

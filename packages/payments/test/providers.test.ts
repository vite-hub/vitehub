import { sql } from "drizzle-orm"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createPaymentsStore } from "../src/database.ts"
import { definePayments, paymentsErrors, polar } from "../src/index.ts"
import { createStripeProvider } from "../src/stripe.ts"
import { checkout as polarCheckout, notification, paid as polarPaid } from "./polar.ts"
import { completed, dialects, makeRuntime, order, signedRequest, stripeServer, webhookSecret } from "./setup.ts"

import type { PaymentsDatabase } from "../src/database.ts"
import type { PaymentEvent, PaymentProvider, PaymentSessionRequest, PaymentSessionState } from "../src/index.ts"

beforeEach(() => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_fake")
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret)
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type PaymentFields = { amount?: number, currency?: string, secret?: string }

interface Vendor {
  provider: PaymentProvider
  states: Map<string, PaymentSessionState>
  paid: (session: string, fields?: PaymentFields) => Promise<Request>
  failed: (session: string) => Promise<Request>
}

function stripeVendor(): Vendor {
  const { fetcher, states } = stripeServer()
  return {
    provider: createStripeProvider(fetcher),
    states,
    paid: (session: string, { amount = 1990, currency = "eur", secret }: PaymentFields = {}) => {
      states.set(session, { kind: "paid", session, amount, currency, email: null, paymentIntent: `pi_${session}` })
      return signedRequest(completed(session), secret)
    },
    failed: session => signedRequest({ type: "checkout.session.expired", object: { id: session } }),
  }
}

function polarVendor(): Vendor {
  vi.stubEnv("POLAR_ACCESS_TOKEN", "polar_test")
  vi.stubEnv("POLAR_PRODUCT_ID", "book")
  vi.stubEnv("POLAR_WEBHOOK_SECRET", "polar_secret")
  const states = new Map<string, PaymentSessionState>()
  const orders = new Map<string, typeof polarPaid>()
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (init.method === "POST") {
      const id = `polar_${states.size}`
      states.set(id, "open")
      return Response.json({ ...polarCheckout, id, expires_at: new Date(1_800_086_400_000).toISOString() })
    }
    const { pathname, searchParams } = new URL(url)
    const session = searchParams.get("checkout_id")
    if (session) return Response.json({ items: [orders.get(session)] })
    const id = pathname.split("/").at(-1)!
    return Response.json({ id, status: orders.has(id) ? "succeeded" : states.get(id) })
  })
  return {
    provider: polar({ sandbox: true }),
    states,
    async paid(session, { amount = 1990, currency = "eur", secret }: PaymentFields = {}) {
      const item = { ...polarPaid, id: `pi_${session}`, checkout_id: session, subtotal_amount: amount, total_amount: amount, currency }
      orders.set(session, item)
      return notification("order.paid", 0, secret, item)
    },
    async failed(session) {
      states.set(session, "expired")
      return notification("checkout.updated", 0, undefined, { id: session, status: "expired" })
    },
  }
}

function qrVendor() {
  const states = new Map<string, PaymentSessionState>()
  const requests: PaymentSessionRequest[] = []
  const send = async (event: PaymentEvent, secret = "bank_secret") => new Request("https://shop.test/_vitehub/payments/webhook", { method: "POST", headers: { "x-bank-secret": secret }, body: JSON.stringify(event) })
  const provider: PaymentProvider = {
    id: "qr-bank",
    async createSession(request) {
      requests.push(request)
      const id = `qr_${request.order}_${request.attempt}`
      states.set(id, "open")
      return { id, url: null, qr: `PAY:${id}:${request.amount}`, expiresAt: 1_800_086_400_000 }
    },
    async readSession(session) {
      const state = states.get(session)
      if (!state) throw new Error("the bank answers with a timeout")
      return state
    },
    async webhook(request) {
      return request.headers.get("x-bank-secret") === "bank_secret" ? await request.json() as PaymentEvent : undefined
    },
  }
  return {
    provider,
    states,
    requests,
    send,
    paid: (session: string, { amount = 1990, currency = "eur", secret }: PaymentFields = {}) => send({ kind: "paid", session, amount, currency, email: null, paymentIntent: `pi_${session}` }, secret),
    failed: (session: string) => send({ kind: "failed", session }),
  }
}

const vendors: Record<string, () => Vendor> = { stripe: stripeVendor, polar: polarVendor, "qr-bank": qrVendor }
const cases = Object.entries(vendors).flatMap(([name, vendor]) => Object.entries(dialects).map(([dialect, open]) => ({ name, vendor, dialect, open })))

describe.each(cases)("the provider $name on $dialect", ({ name, vendor: createVendor, open }) => {
  async function opened(onPaid: () => unknown = () => {}) {
    const vendor = createVendor()
    const db = await open()
    const made = makeRuntime(db, onPaid, { provider: vendor.provider, local: false })
    const [error, checkout] = await made.runtime.checkout(order())
    expect(error).toBeUndefined()
    return { ...made, db, vendor, session: checkout!.session }
  }

  it("opens one session for an order, and delivers it once for a repeated event", async () => {
    const onPaid = vi.fn()
    const { runtime, vendor, session } = await opened(onPaid)
    expect((await runtime.checkout(order()))[1]).toMatchObject({ session })
    for (let delivery = 0; delivery < 2; delivery++) expect((await runtime.fetch(await vendor.paid(session))).status).toBe(200)
    expect(onPaid).toHaveBeenCalledOnce()
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ order: "order-1", provider: name, paidAmount: 1990, session }))
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_ALREADY_PAID" })
  })

  it("refuses an event with a wrong signature", async () => {
    const onPaid = vi.fn()
    const { runtime, vendor, session } = await opened(onPaid)
    expect((await runtime.fetch(await vendor.paid(session, { secret: "wrong" }))).status).toBe(400)
    expect(onPaid).not.toHaveBeenCalled()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open" })
  })

  it("keeps the reason of a held payment after the correct payment, also when onPaid fails once", async () => {
    const { runtime, vendor, session } = await opened(vi.fn().mockRejectedValueOnce(new Error("mail server down")))
    await runtime.fetch(await vendor.paid(session, { currency: "usd" }))
    expect((await runtime.fetch(await vendor.paid(session))).status).toBe(500)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "paid", lastError: expect.stringMatching(/in usd, not eur.*mail server down/) })
    expect((await runtime.fetch(await vendor.paid(session))).status).toBe(200)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", lastError: expect.stringContaining("in usd, not eur") })
  })

  it("does not deliver a payment in another currency", async () => {
    const onPaid = vi.fn()
    const { runtime, vendor, session } = await opened(onPaid)
    expect((await runtime.fetch(await vendor.paid(session, { currency: "usd" }))).status).toBe(200)
    expect(onPaid).not.toHaveBeenCalled()
    await runtime.fetch(await vendor.failed(session))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", lastError: expect.stringContaining("in usd, not eur") })
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
  })

  it("keeps a held order closed after its user is deleted", async () => {
    const vendor = createVendor()
    const db = await open()
    const { runtime, clock } = makeRuntime(db, () => {}, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout({ ...order(), user: "user-1" })
    await runtime.fetch(await vendor.paid(checkout!.session, { currency: "usd" }))
    await createPaymentsStore(db, name).forgetUser("user-1", clock.now)
    await runtime.fetch(await vendor.failed(checkout!.session))
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
  })

  it("delivers a payment of another amount only when the provider allows it", async () => {
    const onPaid = vi.fn()
    const { runtime, vendor, session } = await opened(onPaid)
    expect((await runtime.fetch(await vendor.paid(session, { amount: 990 }))).status).toBe(200)
    if (vendor.provider.allowAmountDifference) {
      expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ amount: 1990, paidAmount: 990 }))
      return
    }
    expect(onPaid).not.toHaveBeenCalled()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", lastError: expect.stringContaining("of 990, not 1990") })
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
  })

  it("delivers the order when the payer pays a replaced session, and notes a second payment", async () => {
    const onPaid = vi.fn()
    const { runtime, vendor, session } = await opened(onPaid)
    await runtime.fetch(await vendor.failed(session))
    const [, next] = await runtime.checkout(order())
    expect(next!.session).not.toBe(session)

    expect((await runtime.fetch(await vendor.paid(session))).status).toBe(200)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", session })
    for (let delivery = 0; delivery < 2; delivery++) {
      const second = await runtime.fetch(await vendor.paid(next!.session))
      expect(second.status).toBe(200)
      expect(await second.json()).toMatchObject({ held: "second payment" })
    }
    expect(onPaid).toHaveBeenCalledOnce()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", session, lastError: expect.stringContaining(`pi_${next!.session}`) })
    expect(await (await runtime.fetch(await vendor.paid(session))).json()).toMatchObject({ duplicate: true })
  })

  it("opens no new session when a payment lands while the provider answers that the session expired", async () => {
    const { runtime, vendor, clock, session } = await opened()
    clock.now = 1_800_086_401_000
    const read = vi.spyOn(vendor.provider, "readSession").mockImplementationOnce(async () => {
      await runtime.fetch(await vendor.paid(session, { currency: "usd" }))
      return "expired"
    })
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
    expect(read).toHaveBeenCalledTimes(name === "qr-bank" ? 1 : 2)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session, lastError: expect.stringContaining("in usd") })
  })

  it("offers no session when a replaced one gets paid while the provider answers that the current one is open", async () => {
    const { runtime, vendor, clock, session } = await opened()
    await runtime.fetch(await vendor.failed(session))
    await runtime.checkout(order())
    clock.now = 1_800_086_401_000
    vi.spyOn(vendor.provider, "readSession").mockImplementationOnce(async () => {
      await runtime.fetch(await vendor.paid(session))
      return "open"
    })
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_ALREADY_PAID" })
  })

  it("names a wrong payment that arrives at the same moment as the correct one", async () => {
    const onPaid = vi.fn()
    const { runtime, vendor, session } = await opened(onPaid)
    await runtime.fetch(await vendor.failed(session))
    const [, next] = await runtime.checkout(order())
    const answers = await Promise.all([vendor.paid(session), vendor.paid(next!.session, { currency: "usd" })].map(async request => await runtime.fetch(await request)))
    expect(answers.map(answer => answer.status)).toEqual([200, 200])
    expect(onPaid).toHaveBeenCalledOnce()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", session, lastError: expect.stringContaining(`pi_${next!.session}`) })
  })

  it("notes a second payment in another currency", async () => {
    const { runtime, vendor, session } = await opened()
    await runtime.fetch(await vendor.failed(session))
    const [, next] = await runtime.checkout(order())
    await runtime.fetch(await vendor.paid(session))
    expect(await (await runtime.fetch(await vendor.paid(next!.session, { currency: "usd" }))).json()).toMatchObject({ held: "second payment" })
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", lastError: expect.stringContaining(`pi_${next!.session}`) })
  })

  it("delivers once when two sessions of an order are paid at the same moment", async () => {
    const onPaid = vi.fn(() => new Promise(resolve => setTimeout(resolve, 50)))
    const { runtime, vendor, session } = await opened(onPaid)
    await runtime.fetch(await vendor.failed(session))
    const [, next] = await runtime.checkout(order())
    const both = [session, next!.session]
    const answers = await Promise.all(both.map(async paid => await runtime.fetch(await vendor.paid(paid))))
    expect(answers.map(answer => answer.status)).toEqual([200, 200])
    expect(onPaid).toHaveBeenCalledOnce()
    const [, row] = await runtime.get("order-1")
    expect(row).toMatchObject({ status: "fulfilled", lastError: expect.stringContaining("two times") })
    expect(both).toContain(row!.session)
  })

  it("ignores a late failed event of a replaced session", async () => {
    const { runtime, vendor, session } = await opened()
    await runtime.fetch(await vendor.failed(session))
    const [, next] = await runtime.checkout(order())
    await runtime.fetch(await vendor.failed(session))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: next!.session })
  })

  it("asks the provider about an expired session, and opens a new one only for the state expired", async () => {
    const { runtime, vendor, clock, session } = await opened()
    clock.now = 1_800_086_401_000
    vendor.states.set(session, "open")
    expect((await runtime.checkout(order()))[1]).toMatchObject({ session })
    vendor.states.set(session, "expired")
    expect((await runtime.checkout(order()))[1]!.session).not.toBe(session)
  })

  it("delivers a session of an order from before the table of sessions", async () => {
    const onPaid = vi.fn()
    const { runtime, db, vendor, session } = await opened(onPaid)
    await run(db, "DELETE FROM vitehub_payment_sessions")
    await runtime.fetch(await vendor.failed(session))
    await runtime.checkout(order())
    expect((await runtime.fetch(await vendor.paid(session))).status).toBe(200)
    expect(onPaid).toHaveBeenCalledOnce()
  })
})

async function run(db: PaymentsDatabase, statement: string): Promise<void> {
  if ("run" in db) await db.run(sql.raw(statement))
  else await db.execute(sql.raw(statement))
}

describe.each(Object.entries(dialects))("a provider of the app on %s", (_, open) => {
  it("gives the QR code, its end, and the same answer on a second call", async () => {
    const { provider, requests } = qrVendor()
    const { runtime } = makeRuntime(await open(), () => {}, { provider })
    const expected = { session: "qr_order-1_1", url: null, qr: "PAY:qr_order-1_1:1990", expiresAt: 1_800_086_400_000 }
    expect((await runtime.checkout(order()))[1]).toEqual(expected)
    expect((await runtime.checkout(order()))[1]).toEqual(expected)
    expect(requests).toEqual([{ order: "order-1", attempt: 1, amount: 1990, currency: "eur", name: "Printed book", email: "buyer@example.com", createdAt: 1_800_000_000_000, successUrl: order().successUrl, cancelUrl: order().cancelUrl, stripe: undefined }])
  })

  it("delivers a verified payment from a session lookup once and accepts a refund by session", async () => {
    const vendor = qrVendor()
    const onPaid = vi.fn()
    const { runtime, clock } = makeRuntime(await open(), onPaid, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout(order())
    const session = checkout!.session
    clock.now = 1_800_086_401_000
    vendor.states.set(session, { kind: "paid", session, amount: 1990, currency: "eur", email: null, paymentIntent: `pi_${session}` })
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_ALREADY_PAID" })
    await runtime.fetch(await vendor.paid(session))
    expect(onPaid).toHaveBeenCalledOnce()
    await runtime.fetch(await vendor.send({ kind: "refunded", session, refundedAmount: 1990, full: true }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "refunded", paymentIntent: `pi_${session}` })
  })

  it("stops offering a replacement while the first payment clears", async () => {
    const vendor = qrVendor()
    const { runtime, clock } = makeRuntime(await open(), () => {}, { provider: vendor.provider })
    const [, first] = await runtime.checkout(order())
    const session = first!.session
    clock.now = 1_800_086_401_000
    vendor.states.set(session, "expired")
    const [, next] = await runtime.checkout(order())
    await runtime.fetch(await vendor.send({ kind: "processing", session }))
    await runtime.fetch(await vendor.failed(next!.session))
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
    await runtime.fetch(await vendor.paid(session))
    await runtime.fetch(await vendor.send({ kind: "refunded", session: next!.session, refundedAmount: 1990, full: true }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", session, refundedAmount: 0 })
  })

  it("stops the offer of the QR code while the money is on its way", async () => {
    const vendor = qrVendor()
    const { runtime } = makeRuntime(await open(), () => {}, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout(order())
    await runtime.fetch(await vendor.send({ kind: "processing", session: checkout!.session }))
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
    expect((await runtime.fetch(await vendor.paid(checkout!.session))).status).toBe(200)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled" })
  })

  it("keeps the order and its session when the provider throws", async () => {
    const vendor = qrVendor()
    const { runtime, clock } = makeRuntime(await open(), () => {}, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout(order())
    vendor.states.clear()
    clock.now = 1_800_086_401_000
    const [error] = await runtime.checkout(order())
    expect(error).toMatchObject({ code: "PAYMENTS_PROVIDER_FAILED", status: 502, cause: { message: "the bank answers with a timeout" } })
    expect(vendor.requests).toHaveLength(1)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: checkout!.session })
  })

  it("does not deliver a second payment of one QR code after onPaid failed", async () => {
    const vendor = qrVendor()
    const onPaid = vi.fn().mockRejectedValueOnce(new Error("mail server down"))
    const { runtime } = makeRuntime(await open(), onPaid, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout(order())
    const pay = async (paymentIntent: string) => await runtime.fetch(await vendor.send({ kind: "paid", session: checkout!.session, amount: 1990, currency: "eur", email: null, paymentIntent }))
    expect((await pay("first")).status).toBe(500)
    expect(await (await pay("second")).json()).toMatchObject({ held: "second payment" })
    expect(onPaid).toHaveBeenCalledOnce()
    expect((await pay("first")).status).toBe(200)
    expect(onPaid).toHaveBeenCalledTimes(2)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", paymentIntent: "first", lastError: expect.stringContaining("second") })
  })

  it("holds a payment without a currency or an amount", async () => {
    for (const facts of [{ amount: 1990, currency: null }, { amount: null, currency: "eur" }, { amount: null, currency: "eur", subtotal: 1990 }]) {
      const vendor = qrVendor()
      const onPaid = vi.fn()
      const { runtime } = makeRuntime(await open(), onPaid, { provider: vendor.provider })
      const [, checkout] = await runtime.checkout(order())
      await runtime.fetch(await vendor.send({ kind: "paid", session: checkout!.session, ...facts, email: null, paymentIntent: null }))
      expect(onPaid).not.toHaveBeenCalled()
      expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", lastError: expect.stringContaining("unknown") })
    }
  })

  it("skips delivery when a replaced session reports a full refund by amount alone", async () => {
    const vendor = qrVendor()
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(await open(), onPaid, { provider: vendor.provider })
    const [, first] = await runtime.checkout(order())
    await runtime.fetch(await vendor.failed(first!.session))
    const [, next] = await runtime.checkout(order())
    expect(next!.session).not.toBe(first!.session)
    await runtime.fetch(await vendor.send({ kind: "paid", session: first!.session, amount: 1990, currency: "eur", email: null, paymentIntent: "first", refundedAmount: 1990 }))
    expect(onPaid).not.toHaveBeenCalled()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: next!.session, refundedAmount: 0 })
  })

  it("keeps a partial refund when a replaced session pays the order", async () => {
    const vendor = qrVendor()
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(await open(), onPaid, { provider: vendor.provider })
    const [, first] = await runtime.checkout(order())
    await runtime.fetch(await vendor.failed(first!.session))
    const [, next] = await runtime.checkout(order())
    expect(next!.session).not.toBe(first!.session)
    await runtime.fetch(await vendor.send({ kind: "paid", session: first!.session, amount: 1990, currency: "eur", email: null, paymentIntent: "first", refundedAmount: 500, fullyRefunded: false }))
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ session: first!.session, refundedAmount: 500 }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", refundedAmount: 500 })
  })

  it("does not deliver a payment whose full refund came first", async () => {
    const vendor = qrVendor()
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(await open(), onPaid, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout(order())
    await runtime.fetch(await vendor.send({ kind: "refunded", paymentIntent: `pi_${checkout!.session}`, order: { id: "order-1", createdAt: 1_800_000_000_000 }, refundedAmount: 1990, full: undefined }))
    expect((await runtime.fetch(await vendor.paid(checkout!.session))).status).toBe(200)
    expect(onPaid).not.toHaveBeenCalled()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "refunded", paidAmount: 1990 })
  })

  it("keeps an order paid when the second payment is refunded and the first one has no payment id", async () => {
    const vendor = qrVendor()
    const { runtime } = makeRuntime(await open(), () => {}, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout(order())
    await runtime.fetch(await vendor.failed(checkout!.session))
    const [, next] = await runtime.checkout(order())
    await runtime.fetch(await vendor.send({ kind: "paid", session: checkout!.session, amount: 1990, currency: "eur", email: null, paymentIntent: null }))
    await runtime.fetch(await vendor.paid(next!.session))
    await runtime.fetch(await vendor.send({ kind: "refunded", paymentIntent: `pi_${next!.session}`, order: { id: "order-1", createdAt: 1_800_000_000_000 }, refundedAmount: 1990, full: true }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", refundedAmount: 0 })
  })

  it("does not count the early refund of one payment for another payment", async () => {
    const vendor = qrVendor()
    const onPaid = vi.fn().mockRejectedValueOnce(new Error("mail server down"))
    const { runtime } = makeRuntime(await open(), onPaid, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout(order())
    await runtime.fetch(await vendor.send({ kind: "refunded", paymentIntent: "first", order: { id: "order-1", createdAt: 1_800_000_000_000 }, refundedAmount: 500, full: false }))
    const second = async () => await runtime.fetch(await vendor.send({ kind: "paid", session: checkout!.session, amount: 1990, currency: "eur", email: null, paymentIntent: "second" }))
    expect((await second()).status).toBe(500)
    expect((await second()).status).toBe(200)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", paymentIntent: "second", refundedAmount: 0 })
  })

  it("refuses a session that another order had", async () => {
    const vendor = qrVendor()
    const { runtime } = makeRuntime(await open(), () => {}, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout(order())
    await runtime.fetch(await vendor.failed(checkout!.session))
    await runtime.checkout(order())
    vi.spyOn(vendor.provider, "createSession").mockResolvedValueOnce({ id: checkout!.session, url: null, qr: "PAY", expiresAt: null })
    expect((await runtime.checkout({ ...order(), order: "order-2" }))[0]).toMatchObject({ code: "PAYMENTS_STORE_FAILED" })
    expect((await runtime.get("order-2"))[1]).toMatchObject({ status: "open", session: null })
  })

  it("keeps the provider of an order whose session expired before the next one opened", async () => {
    const db = await open()
    const vendor = qrVendor()
    const { runtime } = makeRuntime(db, () => {}, { provider: vendor.provider })
    const [, checkout] = await runtime.checkout(order())
    await runtime.fetch(await vendor.failed(checkout!.session))
    vi.spyOn(vendor.provider, "createSession").mockRejectedValueOnce(new Error("the bank is down"))
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROVIDER_FAILED" })
    expect((await makeRuntime(db, () => {}).runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROVIDER_CHANGED" })
    expect(await (await runtime.fetch(await vendor.paid(checkout!.session))).json()).toEqual({ received: true })
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled" })
  })

  it("does not move an order to another provider", async () => {
    const db = await open()
    const vendor = qrVendor()
    await makeRuntime(db, () => {}, { provider: vendor.provider }).runtime.checkout(order())
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(db, onPaid)
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROVIDER_CHANGED", status: 409 })
    expect(await (await runtime.fetch(await signedRequest(completed("qr_order-1_1")))).json()).toMatchObject({ ignored: "unknown session" })
    expect(onPaid).not.toHaveBeenCalled()
  })

  it("names the migration when the table has no column of this version", async () => {
    const db = await open()
    await run(db, "ALTER TABLE vitehub_payments DROP COLUMN session_qr")
    const { runtime } = makeRuntime(db, () => {}, { provider: qrVendor().provider })
    expect((await runtime.checkout(order()))[0]?.message).toContain("is missing or out of date")
  })
})

it("uses the local pay page only on a development server when a provider has no key", async () => {
  const provider: PaymentProvider = {
    ...qrVendor().provider,
    async createSession() {
      throw paymentsErrors.PAYMENTS_NOT_CONFIGURED({ variable: "BANK_KEY" })
    },
  }
  const onPaid = vi.fn()
  const { runtime } = makeRuntime(await dialects.sqlite(), onPaid, { provider })
  const [, checkout] = await runtime.checkout(order())
  expect(checkout).toMatchObject({ session: expect.stringMatching(/^cs_local_/), qr: null })
  const paid = await runtime.fetch(new Request(checkout!.url!, { method: "POST", body: new URLSearchParams({ action: "pay" }) }))
  expect(paid.status).toBe(303)
  expect(onPaid).toHaveBeenCalledOnce()

  const { runtime: production } = makeRuntime(await dialects.sqlite(), onPaid, { provider, local: false })
  const [error] = await production.checkout(order())
  expect(error).toMatchObject({ code: "PAYMENTS_NOT_CONFIGURED", status: 503 })
  expect(error?.message).toContain("BANK_KEY")
})

it("refuses the Stripe options with another provider", async () => {
  const { runtime } = makeRuntime(await dialects.sqlite(), () => {}, { provider: qrVendor().provider })
  expect((await runtime.checkout({ ...order(), stripe: { locale: "de" } }))[0]).toMatchObject({ code: "PAYMENTS_INPUT_INVALID" })
})

it("refuses a definition whose provider misses a method", () => {
  const { webhook: _webhook, ...provider } = qrVendor().provider
  expect(() => definePayments({ provider: provider as PaymentProvider, onPaid: () => {} })).toThrow(expect.objectContaining({ code: "PAYMENTS_DEFINITION_INVALID" }))
})

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { parseStripeEvent } from "../src/stripe.ts"
import { completed, dialects, makeRuntime, order, signedRequest, webhookSecret } from "./setup.ts"

import type { Payment } from "../src/index.ts"

beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret)
  vi.stubEnv("STRIPE_SECRET_KEY", "")
})
afterEach(() => vi.unstubAllEnvs())

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

describe.each(Object.entries(dialects))("the webhook on %s", (_, open) => {
  async function opened(onPaid: (payment: Payment & { paidAmount: number }) => unknown = () => {}) {
    const db = await open()
    const made = makeRuntime(db, onPaid)
    const [error, checkout] = await made.runtime.checkout(order())
    expect(error).toBeUndefined()
    return { ...made, db, session: checkout!.session }
  }

  function refund(session: string, amount: number, fields: Record<string, unknown> = {}) {
    return { type: "charge.refunded", object: { id: "ch_1", payment_intent: `pi_${session}`, amount_refunded: amount, refunded: amount >= 1990, metadata: { vitehub_order: "order-1", vitehub_created_at: "1800000000000" }, ...fields } }
  }

  async function deleteUser(runtime: ReturnType<typeof makeRuntime>["runtime"], user: string) {
    const app = {}
    runtime.registerUserData(app)
    const { viteHubUserData } = await import("@vite-hub/internal/runtime/user-data")
    await viteHubUserData(app)[0]!.delete(user)
  }

  it("runs onPaid once when Stripe sends the same event again", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    const first = await runtime.fetch(await signedRequest(completed(session)))
    const second = await runtime.fetch(await signedRequest(completed(session)))
    expect([first.status, second.status]).toEqual([200, 200])
    expect(await second.json()).toMatchObject({ duplicate: true })
    expect(onPaid).toHaveBeenCalledOnce()
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ order: "order-1", status: "paid", amount: 1990, paidAmount: 1990, currency: "eur", email: "buyer@example.com", name: "Printed book", session, attempts: 1 }))
    expect(onPaid.mock.calls[0]![0]).not.toHaveProperty("claimToken")
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", paidAmount: 1990, paymentIntent: `pi_${session}` })
  })

  it("never runs onPaid two times at once for two events at the same moment", async () => {
    const gate = deferred()
    const onPaid = vi.fn(() => gate.promise)
    const { runtime, session } = await opened(onPaid)
    const first = runtime.fetch(await signedRequest(completed(session)))
    const second = runtime.fetch(await signedRequest({ type: "checkout.session.async_payment_succeeded", object: completed(session).object }))
    await vi.waitFor(() => expect(onPaid).toHaveBeenCalledOnce(), { timeout: 20_000 })
    const busy = await Promise.race([first, second])
    expect(busy.status).toBe(409)
    gate.resolve()
    expect((await Promise.all([first, second])).map(response => response.status).sort()).toEqual([200, 409])
    expect(onPaid).toHaveBeenCalledOnce()
  })

  it("completes a session with no_payment_required and a total of 0", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    const response = await runtime.fetch(await signedRequest(completed(session, { payment_status: "no_payment_required", amount_total: 0, payment_intent: null })))
    expect(response.status).toBe(200)
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ amount: 1990, paidAmount: 0 }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", amount: 1990, paidAmount: 0 })
  })

  it("stores a discounted total as the paid amount", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    expect((await runtime.fetch(await signedRequest(completed(session, { amount_total: 990 })))).status).toBe(200)
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ amount: 1990, paidAmount: 990 }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ amount: 1990, paidAmount: 990 })
  })

  it("answers 200 and changes nothing for a session of another app", async () => {
    const onPaid = vi.fn()
    const { runtime } = await opened(onPaid)
    const response = await runtime.fetch(await signedRequest(completed("cs_other_app", { client_reference_id: "order-1", metadata: { vitehub_order: "order-1" } })))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ignored: "unknown session" })
    expect(onPaid).not.toHaveBeenCalled()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", paidAmount: null })
  })

  it("keeps a paid order when the expired event comes late", async () => {
    const { runtime, session } = await opened()
    await runtime.fetch(await signedRequest(completed(session)))
    const late = await runtime.fetch(await signedRequest({ type: "checkout.session.expired", object: { id: session, payment_status: "unpaid" } }))
    expect(late.status).toBe(200)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled" })
  })

  it("fails an open order on expiry, and the next checkout opens a new session", async () => {
    const { runtime, session } = await opened()
    await runtime.fetch(await signedRequest({ type: "checkout.session.expired", object: { id: session, payment_status: "unpaid" } }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "failed" })
    const [, again] = await runtime.checkout(order())
    expect(again!.session).not.toBe(session)
    const stale = await runtime.fetch(await signedRequest({ type: "checkout.session.async_payment_failed", object: { id: session } }))
    expect(stale.status).toBe(200)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: again!.session })
  })

  it("runs onPaid when the paid event of a session comes after its failed event", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    await runtime.fetch(await signedRequest({ type: "checkout.session.async_payment_failed", object: { id: session } }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "failed" })
    const paid = await runtime.fetch(await signedRequest(completed(session)))
    expect(paid.status).toBe(200)
    expect(await paid.json()).not.toMatchObject({ duplicate: true })
    expect(onPaid).toHaveBeenCalledOnce()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", session })
  })

  it("does not pay a new attempt with the paid event of the session before it", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    await runtime.fetch(await signedRequest({ type: "checkout.session.expired", object: { id: session, payment_status: "unpaid" } }))
    const [, again] = await runtime.checkout(order())
    const stale = await runtime.fetch(await signedRequest(completed(session)))
    expect(await stale.json()).toMatchObject({ ignored: "unknown session" })
    expect(onPaid).not.toHaveBeenCalled()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "open", session: again!.session })
    expect((await runtime.fetch(await signedRequest(completed(again!.session)))).status).toBe(200)
    expect(onPaid).toHaveBeenCalledOnce()
  })

  it("answers 500 when onPaid throws, and runs it again on the next delivery", async () => {
    const onPaid = vi.fn().mockRejectedValueOnce(new Error("mail server down")).mockResolvedValueOnce(undefined)
    const { runtime, session } = await opened(onPaid)
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await runtime.fetch(await signedRequest(completed(session)))).status).toBe(500)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "paid", lastError: "mail server down" })
    expect((await runtime.fetch(await signedRequest(completed(session)))).status).toBe(200)
    expect(onPaid.mock.calls.map(([call]) => call.attempts)).toEqual([1, 2])
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", lastError: null })
  })

  it("returns the error of onPaid from retry with status 500", async () => {
    const onPaid = vi.fn().mockRejectedValue(new Error("mail server down"))
    const { runtime, session } = await opened(onPaid)
    vi.spyOn(console, "error").mockImplementation(() => {})
    await runtime.fetch(await signedRequest(completed(session)))
    const [error] = await runtime.retry("order-1")
    expect(error).toMatchObject({ code: "PAYMENTS_ON_PAID_FAILED", cause: { message: "mail server down" } })
    expect(error?.status).toBe(500)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "paid", attempts: 2 })
  })

  it("fulfils later when the process stops inside onPaid", async () => {
    const { runtime: dead, db, session, clock } = await opened(() => new Promise(() => {}))
    void dead.fetch(await signedRequest(completed(session)))
    await vi.waitFor(async () => expect((await dead.get("order-1"))[1]).toMatchObject({ status: "paid", attempts: 1 }), { timeout: 20_000 })
    const onPaid = vi.fn()
    const { runtime: next } = makeRuntime(db, onPaid, { clock })
    expect((await next.fetch(await signedRequest(completed(session)))).status).toBe(409)
    clock.now += 5 * 60_000
    expect((await next.fetch(await signedRequest(completed(session)))).status).toBe(200)
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ attempts: 2 }))
    expect((await next.get("order-1"))[1]).toMatchObject({ status: "fulfilled" })
  })

  it("records a refund by payment intent", async () => {
    const { runtime, session } = await opened()
    await runtime.fetch(await signedRequest(completed(session)))
    await runtime.fetch(await signedRequest({ type: "charge.refunded", object: { id: "ch_1", payment_intent: `pi_${session}`, amount_refunded: 500 } }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", refundedAmount: 500 })
    await runtime.fetch(await signedRequest({ type: "charge.refunded", object: { id: "ch_1", payment_intent: `pi_${session}`, amount_refunded: 1990 } }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "refunded", refundedAmount: 1990 })
  })

  it("ends refunded and skips onPaid when a full refund comes before the paid event", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    for (let delivery = 0; delivery < 2; delivery++) expect((await runtime.fetch(await signedRequest(refund(session, 1990)))).status).toBe(200)
    expect((await runtime.fetch(await signedRequest(completed(session)))).status).toBe(200)
    expect(onPaid).not.toHaveBeenCalled()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "refunded", refundedAmount: 1990, paymentIntent: `pi_${session}` })
  })

  it("runs onPaid and keeps the refunded amount when a partial refund comes before the paid event", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    for (let delivery = 0; delivery < 2; delivery++) expect((await runtime.fetch(await signedRequest(refund(session, 500)))).status).toBe(200)
    expect((await runtime.fetch(await signedRequest(completed(session)))).status).toBe(200)
    expect(onPaid).toHaveBeenCalledTimes(1)
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ refundedAmount: 500, paidAmount: 1990 }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", refundedAmount: 500 })
    await runtime.fetch(await signedRequest(refund(session, 1990, { metadata: null })))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "refunded", refundedAmount: 1990 })
  })

  it("answers 200 and changes nothing for a refund of a charge that ViteHub did not open", async () => {
    const { runtime } = await opened()
    const [, before] = await runtime.get("order-1")
    for (const fields of [{ metadata: { vitehub_order: "order-1", vitehub_created_at: "1700000000000" } }, { metadata: { vitehub_order: "order-1" } }, { metadata: null }]) {
      expect((await runtime.fetch(await signedRequest(refund("cs_other_app", 1990, fields)))).status).toBe(200)
    }
    expect((await runtime.get("order-1"))[1]).toEqual(before)
  })

  it("refuses a body with a wrong signature or another currency", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await runtime.fetch(await signedRequest(completed(session), "whsec_wrong"))).status).toBe(400)
    expect((await runtime.fetch(await signedRequest(completed(session, { currency: "usd" })))).status).toBe(400)
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "")
    expect((await runtime.fetch(await signedRequest(completed(session)))).status).toBe(503)
    expect(onPaid).not.toHaveBeenCalled()
  })

  it("keeps an order open while a bank payment clears", async () => {
    const { runtime, session } = await opened()
    await runtime.fetch(await signedRequest(completed(session, { payment_status: "unpaid" })))
    const [error] = await runtime.checkout(order())
    expect(error).toMatchObject({ code: "PAYMENTS_PROCESSING" })
    expect((await runtime.fetch(await signedRequest({ type: "checkout.session.async_payment_succeeded", object: completed(session).object }))).status).toBe(200)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled" })
  })

  it("clears the user and the email when the user is deleted", async () => {
    const db = await open()
    const { runtime } = makeRuntime(db, () => {})
    await runtime.checkout({ ...order(), user: "user-1" })
    const app = {}
    runtime.registerUserData(app)
    const { viteHubUserData } = await import("@vite-hub/internal/runtime/user-data")
    await viteHubUserData(app)[0]!.delete("user-1")
    expect((await runtime.get("order-1"))[1]).toMatchObject({ email: null, amount: 1990 })
  })

  it("stores no email again after the user is deleted, also on a repeated paid event", async () => {
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(await open(), onPaid)
    const [, checkout] = await runtime.checkout({ ...order(), user: "user-1" })
    await deleteUser(runtime, "user-1")
    for (let delivery = 0; delivery < 2; delivery++) expect((await runtime.fetch(await signedRequest(completed(checkout!.session)))).status).toBe(200)
    expect(onPaid).toHaveBeenCalledTimes(1)
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ email: null }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", email: null })
  })

  it("stores the email of the payer on a guest order", async () => {
    const db = await open()
    const { runtime } = makeRuntime(db, () => {})
    const [, checkout] = await runtime.checkout({ ...order(), email: undefined })
    await runtime.fetch(await signedRequest(completed(checkout!.session)))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", email: "payer@example.com" })
  })
})

it("ignores event names inherited from Object.prototype", () => {
  const type = "constructor"
  const body = JSON.stringify({ type, data: { object: { id: "cs_test" } } })
  expect(parseStripeEvent(body)).toEqual({ kind: "ignored", type })
})

import { ViteHubError } from "@vite-hub/runtime"
import { onRunFailed } from "@vite-hub/runtime/internal/run-failed"
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { parseStripeEvent } from "../src/stripe.ts"
import { completed, dialects, makeRuntime, order, signedRequest, webhookSecret } from "./setup.ts"

import type { RunFailedEvent } from "@vite-hub/runtime/internal/run-failed"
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
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ order: "order-1", status: "paid", amount: 1990, paidAmount: 1990, currency: "eur", email: "buyer@example.com", user: null, name: "Printed book", session, attempts: 1 }))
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

  it("answers with an error when its claim ended before onPaid returned and the next run failed", async () => {
    const gate = deferred()
    const { runtime: slow, db, session, clock } = await opened(() => gate.promise)
    const first = slow.fetch(await signedRequest(completed(session)))
    await vi.waitFor(async () => expect((await slow.get("order-1"))[1]).toMatchObject({ status: "paid", attempts: 1 }), { timeout: 20_000 })
    clock.now += 5 * 60_000
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { runtime: next } = makeRuntime(db, () => { throw new Error("mail server down") }, { clock })
    expect((await next.fetch(await signedRequest(completed(session)))).status).toBe(500)
    gate.resolve()
    expect((await first).status).toBe(409)
    expect((await slow.get("order-1"))[1]).toMatchObject({ status: "paid", lastError: "mail server down" })
  })

  it("answers 200 when its claim ended before onPaid returned and the next run fulfilled the order", async () => {
    const gate = deferred()
    const { runtime: slow, db, session, clock } = await opened(() => gate.promise)
    const first = slow.fetch(await signedRequest(completed(session)))
    await vi.waitFor(async () => expect((await slow.get("order-1"))[1]).toMatchObject({ status: "paid", attempts: 1 }), { timeout: 20_000 })
    clock.now += 5 * 60_000
    expect((await makeRuntime(db, () => {}, { clock }).runtime.fetch(await signedRequest(completed(session)))).status).toBe(200)
    gate.resolve()
    expect((await first).status).toBe(200)
  })

  it("runs onPaid from retry only for a paid order that no run holds, and says why for the others", async () => {
    const onPaid = vi.fn().mockRejectedValueOnce(new Error("mail server down")).mockResolvedValue(undefined)
    const { runtime, session, db, clock } = await opened(onPaid)
    vi.spyOn(console, "error").mockImplementation(() => {})
    const reason = async (order: string) => {
      const [error] = await runtime.retry(order)
      expect(error).toMatchObject({ code: "PAYMENTS_RETRY_REFUSED", status: 409 })
      return error!.message
    }
    expect(await reason("order-1")).toContain("not paid")
    await runtime.fetch(await signedRequest({ type: "checkout.session.expired", object: { id: session, payment_status: "unpaid" } }))
    expect(await reason("order-1")).toContain("not paid")

    const [, again] = await runtime.checkout(order())
    await runtime.fetch(await signedRequest(completed(again!.session)))
    const gate = deferred()
    const held = makeRuntime(db, () => gate.promise, { clock }).runtime.retry("order-1")
    await vi.waitFor(async () => expect((await runtime.get("order-1"))[1]).toMatchObject({ attempts: 2 }), { timeout: 20_000 })
    expect(await reason("order-1")).toContain("another run holds it")
    gate.resolve()
    expect((await held)[1]).toMatchObject({ status: "fulfilled" })
    expect((await runtime.retry("order-1"))[1]).toMatchObject({ status: "fulfilled", attempts: 2 })

    await runtime.fetch(await signedRequest(refund(again!.session, 1990)))
    expect(await reason("order-1")).toContain("refunded")
    expect(onPaid).toHaveBeenCalledOnce()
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

  it("stores the payment facts and stays refunded when a full refund of a discounted total comes before the paid event", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    expect((await runtime.fetch(await signedRequest(refund(session, 990, { refunded: true })))).status).toBe(200)
    for (let delivery = 0; delivery < 2; delivery++) expect((await runtime.fetch(await signedRequest(completed(session, { amount_total: 990 })))).status).toBe(200)
    expect(onPaid).not.toHaveBeenCalled()
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "refunded", paidAmount: 990, refundedAmount: 990, paidAt: 1_800_000_000_000, paymentIntent: `pi_${session}`, attempts: 0 })
  })

  it("fulfils a taxed order when an early partial refund equals the pre-tax price", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    await runtime.fetch(await signedRequest(refund(session, 1990, { refunded: false, amount: 2190 })))
    await runtime.fetch(await signedRequest(completed(session, { amount_total: 2190 })))
    expect(onPaid).toHaveBeenCalledTimes(1)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", paidAmount: 2190, refundedAmount: 1990 })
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

  it("keeps a paid session in another currency open with its reason, offers no URL, and answers 200", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await runtime.fetch(await signedRequest(completed(session, { currency: "usd", amount_total: 2190 })))).status).toBe(200)
    expect(logged).toHaveBeenCalled()
    expect(onPaid).not.toHaveBeenCalled()
    const [, row] = await runtime.get("order-1")
    expect(row).toMatchObject({ status: "open", session, paidAmount: null })
    expect(row!.lastError).toContain("usd")
    expect((await runtime.checkout(order()))[0]).toMatchObject({ code: "PAYMENTS_PROCESSING" })
  })

  it("refuses a body with a wrong signature", async () => {
    const onPaid = vi.fn()
    const { runtime, session } = await opened(onPaid)
    expect((await runtime.fetch(await signedRequest(completed(session), "whsec_wrong"))).status).toBe(400)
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
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(db, onPaid)
    const [, checkout] = await runtime.checkout({ ...order(), user: "user-1" })
    await runtime.fetch(await signedRequest(completed(checkout!.session)))
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ user: "user-1" }))
    await deleteUser(runtime, "user-1")
    expect((await runtime.get("order-1"))[1]).toMatchObject({ email: null, user: null, amount: 1990 })
  })

  it("stores no email again after the user is deleted, also on a repeated paid event", async () => {
    const onPaid = vi.fn()
    const { runtime } = makeRuntime(await open(), onPaid)
    const [, checkout] = await runtime.checkout({ ...order(), user: "user-1" })
    await deleteUser(runtime, "user-1")
    for (let delivery = 0; delivery < 2; delivery++) expect((await runtime.fetch(await signedRequest(completed(checkout!.session)))).status).toBe(200)
    expect(onPaid).toHaveBeenCalledTimes(1)
    expect(onPaid).toHaveBeenCalledWith(expect.objectContaining({ email: null, user: null }))
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "fulfilled", email: null })
  })

  it("clears the last error, which can hold the email, when the user is deleted", async () => {
    const onPaid = vi.fn().mockRejectedValue(new Error("no mailbox for buyer@example.com"))
    const { runtime } = makeRuntime(await open(), onPaid)
    vi.spyOn(console, "error").mockImplementation(() => {})
    const [, checkout] = await runtime.checkout({ ...order(), user: "user-1" })
    expect((await runtime.fetch(await signedRequest(completed(checkout!.session)))).status).toBe(500)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ lastError: "no mailbox for buyer@example.com" })
    await deleteUser(runtime, "user-1")
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "paid", email: null, user: null, lastError: null })
  })

  it("stores no last error from an onPaid run that fails after the user is deleted", async () => {
    const gate = deferred()
    const onPaid = vi.fn(async () => {
      await gate.promise
      throw new Error("no mailbox for buyer@example.com")
    })
    const { runtime } = makeRuntime(await open(), onPaid)
    vi.spyOn(console, "error").mockImplementation(() => {})
    const [, checkout] = await runtime.checkout({ ...order(), user: "user-1" })
    const running = runtime.fetch(await signedRequest(completed(checkout!.session)))
    await vi.waitFor(() => expect(onPaid).toHaveBeenCalledOnce(), { timeout: 20_000 })
    await deleteUser(runtime, "user-1")
    gate.resolve()
    expect((await running).status).toBe(500)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "paid", email: null, lastError: null })
  })

  function failureEvents() {
    const events: RunFailedEvent[] = []
    const stop = onRunFailed(event => { events.push(event) })
    onTestFinished(stop)
    return events
  }

  const alertMessage = "The lastError of the order has the reason."

  it("sends payment.failed for the first onPaid run of an order that throws, and not for later runs", async () => {
    const events = failureEvents()
    const onPaid = vi.fn().mockRejectedValue(new ViteHubError("MAIL_DOWN", "mail server down"))
    const { runtime, session } = await opened(onPaid)
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await runtime.fetch(await signedRequest(completed(session)))).status).toBe(500)
    expect(events).toEqual([{ error: { code: "MAIL_DOWN", message: alertMessage }, event: "payment.failed", failedAt: new Date(1_800_000_000_000).toISOString(), order: "order-1" }])
    expect((await runtime.fetch(await signedRequest(completed(session)))).status).toBe(500)
    await runtime.retry("order-1")
    expect(onPaid).toHaveBeenCalledTimes(3)
    expect(events).toHaveLength(1)
  })

  it.each([true, false])("ignores an expired claim that throws after its replacement (failed: %s)", async (failed) => {
    const events = failureEvents()
    const gate = deferred()
    const { runtime, db, session, clock } = await opened(async () => {
      await gate.promise
      throw new Error("late failure")
    })
    vi.spyOn(console, "error").mockImplementation(() => {})
    const first = runtime.fetch(await signedRequest(completed(session)))
    await vi.waitFor(async () => expect((await runtime.get("order-1"))[1]).toMatchObject({ attempts: 1 }), { timeout: 20_000 })
    clock.now += 5 * 60_000
    const next = makeRuntime(db, () => {
      if (failed) throw new Error("replacement failed")
    }, { clock })
    await next.runtime.retry("order-1")
    gate.resolve()
    await first
    expect(events).toHaveLength(failed ? 1 : 0)
  })

  it.each([true, false])("sends payment.failed after a crash (user deleted: %s)", async (deleted) => {
    const events = failureEvents()
    const db = await open()
    const { runtime: dead, clock } = makeRuntime(db, () => new Promise(() => {}))
    const [, checkout] = await dead.checkout({ ...order(), user: "user-1" })
    vi.spyOn(console, "error").mockImplementation(() => {})
    await dead.fetch(await signedRequest(completed(checkout!.session, { currency: "usd", amount_total: 2190 })))
    expect((await dead.get("order-1"))[1]?.lastError).toContain("usd")
    void dead.fetch(await signedRequest(completed(checkout!.session)))
    await vi.waitFor(async () => expect((await dead.get("order-1"))[1]).toMatchObject({ attempts: 1, status: "paid" }), { timeout: 20_000 })
    if (deleted) await deleteUser(dead, "user-1")
    clock.now += 5 * 60_000
    const { runtime: next } = makeRuntime(db, () => { throw new Error("mail server down") }, { clock })
    await next.retry("order-1")
    await next.retry("order-1")
    expect(events).toMatchObject([{ error: { message: alertMessage }, order: "order-1" }])
  })

  it.each([
    Object.assign(new Error("no mailbox for buyer@example.com"), { code: "buyer@example.com" }),
    new ViteHubError("buyer@example.com", "no mailbox for buyer@example.com"),
  ])("keeps the email out of payment.failed for $name", async (error) => {
    const events = failureEvents()
    const { runtime, session } = await opened(() => { throw error })
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await runtime.fetch(await signedRequest(completed(session)))).status).toBe(500)
    expect(events).toMatchObject([{ error: { message: alertMessage }, order: "order-1" }])
    expect(JSON.stringify(events)).not.toContain("buyer@example.com")
    expect((await runtime.get("order-1"))[1]).toMatchObject({ lastError: "no mailbox for buyer@example.com" })
  })

  it("answers 500 when a payment.failed listener throws", async () => {
    onTestFinished(onRunFailed(() => { throw new Error("alert down") }))
    const { runtime, session } = await opened(vi.fn().mockRejectedValue(new Error("mail server down")))
    vi.spyOn(console, "error").mockImplementation(() => {})
    expect((await runtime.fetch(await signedRequest(completed(session)))).status).toBe(500)
    expect((await runtime.get("order-1"))[1]).toMatchObject({ status: "paid", lastError: "mail server down" })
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

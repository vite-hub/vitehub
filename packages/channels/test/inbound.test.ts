import { createHmac } from "node:crypto"

import { afterEach, describe, expect, it, vi } from "vitest"

import { stripe, webhook } from "../src/adapters.ts"
import { defineChannel } from "../src/index.ts"
import { handleChannelWebhook, setChannelRuntimeRegistry } from "../src/server.ts"

import type { ChannelHandler } from "../src/index.ts"

const secret = "whsec_test"

function stripeRequest(body: string, key = secret, at = Math.floor(Date.now() / 1000)): Request {
  const signature = createHmac("sha256", key).update(`${at}.${body}`).digest("hex")
  return new Request("https://app.test/_vitehub/channels/payments", { method: "POST", body, headers: { "content-type": "application/json", "stripe-signature": `t=${at},v1=${signature}` } })
}

function useStripeChannel(paid: ChannelHandler) {
  setChannelRuntimeRegistry({ payments: () => Promise.resolve(defineChannel({ adapter: stripe(), on: { "invoice.paid": paid } })) })
}

afterEach(() => {
  setChannelRuntimeRegistry(undefined)
  vi.unstubAllEnvs()
})

describe("handleChannelWebhook()", () => {
  it("receives a signed Stripe event once, without an Agent", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret)
    const paid = vi.fn<ChannelHandler>()
    useStripeChannel(paid)
    const body = JSON.stringify({ id: "evt_1", type: "invoice.paid", data: { object: { id: "in_1" } } })

    const first = await handleChannelWebhook("payments", stripeRequest(body))
    const second = await handleChannelWebhook("payments", stripeRequest(body))

    expect(first.status).toBe(200)
    await expect(first.json()).resolves.toMatchObject({ accepted: true, id: "evt_1", name: "invoice.paid", status: "handled" })
    await expect(second.json()).resolves.toMatchObject({ status: "duplicate" })
    expect(paid).toHaveBeenCalledOnce()
    expect(paid.mock.calls[0]![0]).toMatchObject({ id: "evt_1", name: "invoice.paid", data: { data: { object: { id: "in_1" } } } })
  })

  it("answers 401 for a bad signature and runs nothing", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret)
    const paid = vi.fn<ChannelHandler>()
    useStripeChannel(paid)

    const response = await handleChannelWebhook("payments", stripeRequest(JSON.stringify({ id: "evt_2", type: "invoice.paid" }), "whsec_other"))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "CHANNEL_WEBHOOK_UNVERIFIED" } })
    expect(paid).not.toHaveBeenCalled()
  })

  it("accepts any secret of a rotation list", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", `whsec_old, ${secret}`)
    const paid = vi.fn<ChannelHandler>()
    useStripeChannel(paid)

    const response = await handleChannelWebhook("payments", stripeRequest(JSON.stringify({ id: "evt_3", type: "invoice.paid" })))

    expect(response.status).toBe(200)
    expect(paid).toHaveBeenCalledOnce()
  })

  it("gives each custom verification attempt a readable request during rotation", async () => {
    const resolveSecret = vi.fn(() => "old, current")
    const handler = vi.fn<ChannelHandler>()
    const verify = vi.fn(async ({ request, secret }: { request: Request, secret: string }) => {
      return await request.text() === "{}" && secret === "current"
    })
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ secret: resolveSecret, signature: { verify } }), on: { webhook: handler } })) })
    const request = new Request("https://app.test/_vitehub/channels/builds", { method: "POST", body: "{}" })

    const response = await handleChannelWebhook("builds", request, { requireSignature: true })

    expect(response.status).toBe(200)
    expect(resolveSecret).toHaveBeenCalledOnce()
    expect(verify).toHaveBeenCalledTimes(2)
    expect(handler).toHaveBeenCalledOnce()
  })

  it("rejects disabled verification on a signed-only route", async () => {
    const resolveSecret = vi.fn(() => false as const)
    const handler = vi.fn<ChannelHandler>()
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ secret: resolveSecret, signature: "bearer" }), on: { webhook: handler } })) })

    const response = await handleChannelWebhook("builds", new Request("https://app.test/", { method: "POST", body: "{}" }), { requireSignature: true })

    expect(response.status).toBe(401)
    expect(resolveSecret).toHaveBeenCalledOnce()
    expect(handler).not.toHaveBeenCalled()
  })

  it("answers 401 without calling a custom verifier when its header is missing", async () => {
    vi.stubEnv("WEBHOOK_SECRET", "current")
    const handler = vi.fn<ChannelHandler>()
    const verify = vi.fn(() => true)
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ header: "x-signature", secret: "WEBHOOK_SECRET", signature: { verify } }), on: { webhook: handler } })) })

    const response = await handleChannelWebhook("builds", new Request("https://app.test/_vitehub/channels/builds", { method: "POST", body: "{}" }))

    expect(response.status).toBe(401)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "CHANNEL_WEBHOOK_UNVERIFIED" } })
    expect(verify).not.toHaveBeenCalled()
    expect(handler).not.toHaveBeenCalled()
  })

  it("answers 500 when the secret variable is unset", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "")
    useStripeChannel(vi.fn<ChannelHandler>())

    const response = await handleChannelWebhook("payments", stripeRequest("{}"))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "CHANNEL_WEBHOOK_SECRET_UNSET" } })
  })

  it.each([{ stateScope: "previous" }, { durableState: true }, { ackTimeout: false }] as const)("rejects Agent-only options at runtime: %o", async (options) => {
    const handler = vi.fn<ChannelHandler>()
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ secret: false, ...options }), on: { webhook: handler } })) })

    const response = await handleChannelWebhook("builds", new Request("https://app.test/", { method: "POST", body: "{}" }))

    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toMatchObject({ error: { code: "CHANNELS_WEBHOOK_NEEDS_AGENT", message: expect.stringContaining(Object.keys(options)[0]!) } })
    expect(handler).not.toHaveBeenCalled()
  })

  it("answers 503 when the handler throws, so the provider sends the delivery again", async () => {
    const handler = vi.fn<ChannelHandler>().mockRejectedValueOnce(new Error("down")).mockResolvedValue(undefined)
    setChannelRuntimeRegistry({ builds: () => Promise.resolve(defineChannel({ adapter: webhook({ secret: false, id: payload => (payload as { id: string }).id }), on: { webhook: handler } })) })
    const request = () => new Request("https://app.test/_vitehub/channels/builds", { method: "POST", body: JSON.stringify({ id: "b1" }) })

    const failed = await handleChannelWebhook("builds", request())
    const retried = await handleChannelWebhook("builds", request())

    expect(failed.status).toBe(503)
    await expect(failed.json()).resolves.toMatchObject({ error: { code: "CHANNEL_RECEIVE_FAILED" } })
    expect(retried.status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it("answers 404 for a Channel that does not receive webhooks", async () => {
    setChannelRuntimeRegistry({ alerts: () => Promise.resolve(defineChannel({ adapter: { kind: "log", send: () => ({ id: "1" }) } })) })

    const response = await handleChannelWebhook("alerts", new Request("https://app.test/", { method: "POST", body: "{}" }))

    expect(response.status).toBe(404)
  })
})

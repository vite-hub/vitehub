import { describe, expect, it } from "vitest"

import { createEmail } from "../src/client.ts"

import type { EmailDriver, EmailMessage } from "../src/types.ts"

const message: EmailMessage = { from: "team@example.com", subject: "Welcome", text: "Hello", to: "ada@example.com" }

function slowDriver(): EmailDriver & { signals: Array<AbortSignal | undefined> } {
  const signals: Array<AbortSignal | undefined> = []
  return {
    name: "slow",
    send: async (_message, context) => {
      signals.push(context.signal)
      await new Promise(resolve => setTimeout(resolve, 200))
      return [undefined, { at: new Date(), driver: "slow", id: "slow-1" }]
    },
    signals,
  }
}

describe("send options", () => {
  it("returns EMAIL_TIMEOUT when the timeout passes", async () => {
    const driver = slowDriver()
    const [error, sent] = await createEmail({ driver }).send(message, { timeout: "20ms" })

    expect(sent).toBeUndefined()
    expect(error?.code).toBe("EMAIL_TIMEOUT")
    expect(error?.retryable).toBe(false)
    expect(driver.signals[0]?.aborted).toBe(true)
  })

  it("marks a timeout as retryable when the message has an idempotency key", async () => {
    const [error] = await createEmail({ driver: slowDriver() }).send({ ...message, idempotencyKey: "welcome-1" }, { timeout: "20ms" })

    expect(error?.code).toBe("EMAIL_TIMEOUT")
    expect(error?.retryable).toBe(true)
  })

  it("stops waiting when the signal aborts", async () => {
    const controller = new AbortController()
    const pending = createEmail({ driver: slowDriver() }).send(message, { signal: controller.signal })
    setTimeout(() => controller.abort(), 20)
    const [error] = await pending

    expect(error?.code).toBe("EMAIL_PROVIDER_FAILED")
    expect(error?.retryable).toBe(false)
  })

  it("does not call the driver when the signal is already aborted", async () => {
    const driver = slowDriver()
    const [error] = await createEmail({ driver }).send(message, { signal: AbortSignal.abort() })

    expect(error?.code).toBe("EMAIL_PROVIDER_FAILED")
    expect(driver.signals).toEqual([])
  })

  it("passes a signal to the driver only when an option is set", async () => {
    const driver = slowDriver()
    await createEmail({ driver }).send(message)
    await createEmail({ driver }).send(message, { timeout: "5s" })

    expect(driver.signals[0]).toBeUndefined()
    expect(driver.signals[1]).toBeInstanceOf(AbortSignal)
  })

  it("throws for a timeout that is not a duration", async () => {
    const client = createEmail({ driver: slowDriver() })

    await expect(client.send(message, { timeout: 5000 as never })).rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
  })
})

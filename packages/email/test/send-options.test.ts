import { describe, expect, it, vi } from "vitest"

import { createEmail } from "../src/client.ts"
import { createMemoryEmailDriver } from "../src/test.ts"
import { resendCapabilities, smtpCapabilities } from "../src/capabilities.ts"

import type { EmailCapabilities } from "../src/capabilities.ts"
import type { EmailDriver, EmailMessage } from "../src/types.ts"

const message: EmailMessage = { from: "team@example.com", subject: "Welcome", text: "Hello", to: "ada@example.com" }

function slowDriver(capabilities?: EmailCapabilities): EmailDriver & { signals: Array<AbortSignal | undefined> } {
  const signals: Array<AbortSignal | undefined> = []
  return {
    capabilities,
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

  it("does not infer retry safety from capability flags and a key after delivery starts", async () => {
    const [error] = await createEmail({ capabilities: resendCapabilities, driver: slowDriver() }).send({ ...message, idempotencyKey: "welcome-1" }, { timeout: "20ms" })

    expect(error?.code).toBe("EMAIL_TIMEOUT")
    expect(error?.retryable).toBe(false)
  })

  it("does not mark a timeout as retryable when the driver does not declare deduplication", async () => {
    const [custom] = await createEmail({ driver: slowDriver() }).send({ ...message, idempotencyKey: "welcome-1" }, { timeout: "20ms" })
    const [keyless] = await createEmail({ driver: slowDriver(resendCapabilities) }).send(message, { timeout: "20ms" })

    expect(custom?.retryable).toBe(false)
    expect(keyless?.retryable).toBe(false)
  })

  it("applies the timeout to a slow driver factory and does not send afterwards", async () => {
    const driver = slowDriver()
    const [error] = await createEmail({
      driver: async () => {
        await new Promise(resolve => setTimeout(resolve, 80))
        return driver
      },
    }).send(message, { timeout: "10ms" })
    await new Promise(resolve => setTimeout(resolve, 120))

    expect(error?.code).toBe("EMAIL_TIMEOUT")
    expect(error?.retryable).toBe(true)
    expect(driver.signals).toEqual([])
  })

  it.each([
    ["send", "factory"],
    ["send", "initializer"],
    ["sendBatch", "factory"],
    ["sendBatch", "initializer"],
  ])("stops %s when the synchronous %s reaches the deadline before the timer fires", async (method, stage) => {
    vi.useFakeTimers({ toFake: ["performance"] })
    try {
      const driver = createMemoryEmailDriver()
      const initialize = vi.fn(() => {
        if (stage === "initializer") vi.advanceTimersByTime(10)
      })
      const client = createEmail({
        driver: () => {
          if (stage === "factory") vi.advanceTimersByTime(10)
          return { ...driver, initialize }
        },
      })
      const timeout = { code: "EMAIL_TIMEOUT", retryable: true }
      if (method === "send") {
        await expect(client.send(message, { timeout: "10ms" })).resolves.toMatchObject([timeout, undefined])
      }
      else {
        await expect(client.sendBatch([message], { timeout: "10ms" })).resolves.toMatchObject({
          created: [],
          errors: [{ index: 0, error: timeout }],
        })
      }
      expect(initialize).toHaveBeenCalledTimes(stage === "factory" ? 0 : 1)
      expect(driver.messages).toEqual([])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("does not run the driver factory when the signal is already aborted", async () => {
    let created = 0
    const [error] = await createEmail({ driver: () => { created++; return slowDriver() } }).send(message, { signal: AbortSignal.abort() })

    expect(error?.code).toBe("EMAIL_PROVIDER_FAILED")
    expect(created).toBe(0)
  })

  it("enforces the capabilities of the resolved driver the way the client reports them", async () => {
    const client = createEmail({ driver: () => slowDriver(smtpCapabilities) })
    expect(client.capabilities.tags).toBe(false)
    const [error] = await client.send({ ...message, tags: [{ name: "a", value: "b" }] })

    expect(error?.code).toBe("EMAIL_OPERATION_UNSUPPORTED")
    expect(client.capabilities.tags).toBe(false)
  })

  it("lets a declared capability win over the capability of the driver", async () => {
    const [error] = await createEmail({ capabilities: smtpCapabilities, driver: slowDriver(resendCapabilities) }).send({ ...message, tags: [{ name: "a", value: "b" }] })

    expect(error?.code).toBe("EMAIL_OPERATION_UNSUPPORTED")
  })

  it("accepts a timeout above the timer limit without firing at once", async () => {
    const [error, sent] = await createEmail({ driver: slowDriver() }).send(message, { timeout: "4w" })

    expect(error).toBeUndefined()
    expect(sent?.id).toBe("slow-1")
  })

  it("stops waiting when the signal aborts", async () => {
    const controller = new AbortController()
    const pending = createEmail({ driver: slowDriver() }).send(message, { signal: controller.signal })
    setTimeout(() => controller.abort(), 20)
    const [error] = await pending

    expect(error?.code).toBe("EMAIL_PROVIDER_FAILED")
    expect(error?.retryable).toBe(false)
  })

  it("still enforces a deadline above the timer limit", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] })
    try {
      const driver: EmailDriver = { name: "stalled", send: () => new Promise(() => {}) }
      const pending = createEmail({ driver }).send(message, { timeout: "4w" })
      const settled = vi.fn()
      void pending.then(settled)
      await vi.advanceTimersByTimeAsync(2_419_199_999)
      expect(settled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toHaveBeenCalledWith([expect.objectContaining({ code: "EMAIL_TIMEOUT", retryable: false }), undefined])
    }
    finally {
      vi.useRealTimers()
    }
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

import { afterEach, describe, expect, it, vi } from "vitest"

import type { EmailMessage } from "../src/types.ts"

const sendMail = vi.fn()
const close = vi.fn()
const createTransport = vi.fn((): { close: typeof close, sendMail: typeof sendMail, transporter?: unknown } => ({ close, sendMail }))

vi.mock("nodemailer", () => ({ createTransport }))

const { createEmail } = await import("../src/client.ts")
const { default: smtp } = await import("../src/drivers/smtp.ts")

const poolDefaults = {
  maxConnections: 5,
  maxMessages: 100,
  maxRequeues: 0,
  pool: true,
}

const message: EmailMessage = {
  attachments: [{ content: new Uint8Array([1, 2, 3]), filename: "report.bin" }],
  bcc: "audit@example.com",
  from: { email: "hello@example.com", name: "ViteHub" },
  headers: { "X-Trace-Id": "trace-1" },
  html: "<p>Hello</p>",
  replyTo: "support@example.com",
  subject: "Welcome",
  text: "Hello",
  to: ["ada@example.com", { email: "grace@example.com", name: "Grace" }],
}

const context = { attempt: 1, driver: "smtp", meta: {} }

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe("SMTP Email driver", () => {
  it("sends the portable message through a pooled nodemailer transporter and returns its message id", async () => {
    sendMail.mockResolvedValueOnce({ messageId: "<1@example.com>" })
    const driver = smtp({ host: "smtp.example.com", pass: "secret", port: "2525", user: "mailer" })

    const [error, sent] = await driver.send(message, context)

    expect(error).toBeUndefined()
    expect(sent).toMatchObject({ driver: "smtp", id: "<1@example.com>" })
    expect(createTransport).toHaveBeenCalledWith({
      ...poolDefaults,
      auth: { pass: "secret", user: "mailer" },
      host: "smtp.example.com",
      port: 2525,
      requireTLS: true,
      secure: false,
    })
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
      bcc: ["audit@example.com"],
      from: "\"ViteHub\" <hello@example.com>",
      headers: { "X-Trace-Id": "trace-1" },
      html: "<p>Hello</p>",
      replyTo: ["support@example.com"],
      subject: "Welcome",
      text: "Hello",
      to: ["ada@example.com", "\"Grace\" <grace@example.com>"],
    }))
    expect(sendMail.mock.calls[0]?.[0].attachments[0].content).toEqual(Buffer.from([1, 2, 3]))
    expect(close).not.toHaveBeenCalled()

    await driver.close?.()
    expect(close).toHaveBeenCalledOnce()
  })

  it("reuses one pooled transporter across sequential and concurrent sends", async () => {
    sendMail.mockResolvedValue({ messageId: "<pooled@example.com>" })
    const driver = smtp({ host: "smtp.example.com" })

    await Promise.all([
      driver.send(message, context),
      driver.send(message, context),
      driver.send(message, context),
    ])
    await driver.send(message, context)
    await driver.send(message, context)

    expect(createTransport).toHaveBeenCalledOnce()
    expect(sendMail).toHaveBeenCalledTimes(5)
    expect(close).not.toHaveBeenCalled()

    await driver.close?.()
    expect(close).toHaveBeenCalledOnce()
  })

  it("drops cancelled waiters and drains the remaining queue on close", async () => {
    let finish: (() => void) | undefined
    const gate = new Promise((resolve) => { finish = () => resolve({ messageId: "<sent@example.com>" }) })
    sendMail.mockReturnValue(gate)
    const driver = smtp({ host: "smtp.example.com" })
    const busy = Array.from({ length: 5 }, () => driver.send(message, context))
    const controller = new AbortController()
    const cancelled = driver.send(message, { ...context, signal: controller.signal })
    const queued = driver.send(message, context)

    await vi.waitFor(() => expect(sendMail).toHaveBeenCalledTimes(5))
    controller.abort()
    await expect(cancelled).resolves.toMatchObject([{ code: "CANCELLED" }, undefined])
    await driver.close?.()
    expect(close).not.toHaveBeenCalled()

    finish?.()
    await Promise.all(busy)
    await expect(queued).resolves.toMatchObject([undefined, { id: "<sent@example.com>" }])
    expect(sendMail).toHaveBeenCalledTimes(6)
    expect(close).toHaveBeenCalledOnce()
  })

  it("forwards cancellation while Nodemailer queues a message", async () => {
    const driver = smtp({ host: "smtp.example.com" })
    const controller = new AbortController()
    sendMail.mockImplementationOnce(({ signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(Object.assign(new Error("Aborted"), { code: "EABORT" })))
    }))
    const pending = driver.send(message, { ...context, signal: controller.signal })
    await vi.waitFor(() => expect(sendMail).toHaveBeenCalledOnce())
    controller.abort()
    await expect(pending).resolves.toMatchObject([{ code: "CANCELLED", retryable: false }, undefined])
    await driver.close?.()
  })

  it("checks cancellation again after loading the transport", async () => {
    const driver = smtp({ host: "smtp.example.com" })
    const controller = new AbortController()
    const pending = driver.send(message, { ...context, signal: controller.signal })
    controller.abort()
    await expect(pending).resolves.toMatchObject([{ code: "CANCELLED" }, undefined])
    expect(sendMail).not.toHaveBeenCalled()
    await driver.close?.()
  })

  it("leaves omitted recipient fields undefined and escapes quoted display names", async () => {
    sendMail.mockResolvedValueOnce({ messageId: "<3@example.com>" })
    const driver = smtp({ host: "smtp.example.com" })

    await driver.send({
      from: "hello@example.com",
      subject: "Hi",
      text: "Hi",
      to: { email: "ada@example.com", name: "Ada \"the\" Lovelace" },
    }, context)

    const mail = sendMail.mock.calls[0]?.[0]
    expect(mail.to).toEqual(["\"Ada \\\"the\\\" Lovelace\" <ada@example.com>"])
    expect(mail.cc).toBeUndefined()
    expect(mail.bcc).toBeUndefined()
    expect(mail.replyTo).toBeUndefined()
    await driver.close?.()
  })

  it("reads secure and the default port from string options", async () => {
    sendMail.mockResolvedValue({ messageId: "<2@example.com>" })
    const first = smtp({ host: "smtp.example.com", secure: "true" })
    const second = smtp({ host: "smtp.example.com", port: 465 })
    const third = smtp({ host: "smtp.example.com" })

    await first.send(message, context)
    await second.send(message, context)
    await third.send(message, context)

    expect(createTransport.mock.calls).toEqual([
      [{ ...poolDefaults, host: "smtp.example.com", port: 465, secure: true }],
      [{ ...poolDefaults, host: "smtp.example.com", port: 465, secure: true }],
      [{ ...poolDefaults, host: "smtp.example.com", port: 587, secure: false }],
    ])
    await first.close?.()
    await second.close?.()
    await third.close?.()
  })

  it("requires STARTTLS for login unless the connection already uses TLS", async () => {
    const auth = { user: "mailer", pass: "secret" }
    const host = "smtp.example.com"
    sendMail.mockResolvedValue({ messageId: "<tls@example.com>" })
    const starttls = smtp({ host, ...auth })
    const implicitTls = smtp({ host, ...auth, port: 465 })

    await starttls.send(message, context)
    await implicitTls.send(message, context)

    expect(createTransport.mock.calls).toEqual([
      [{ ...poolDefaults, auth, host, port: 587, requireTLS: true, secure: false }],
      [{ ...poolDefaults, auth, host, port: 465, requireTLS: false, secure: true }],
    ])
    await starttls.close?.()
    await implicitTls.close?.()
  })

  it.each([
    [{ host: "" }, "host is required."],
    [{ host: "smtp.example.com", port: "smtp" }, "port must be an integer from 1 to 65535."],
    [{ host: "smtp.example.com", secure: "yes" }, "secure must be true or false."],
    [{ host: "smtp.example.com", user: "mailer" }, "user and pass must be set together."],
  ])("rejects invalid options %o", (options, text) => {
    expect(() => smtp(options)).toThrow(expect.objectContaining({ code: "NOT_CONFIGURED", driver: "smtp", message: text }))
  })

  it.each([
    [{ code: "EAUTH", responseCode: 535 }, "AUTH", false, true],
    [{ code: "ECONNECTION" }, "NETWORK", false, true],
    [{ code: "ETIMEDOUT" }, "TIMEOUT", false, true],
    [{ code: "EENVELOPE", responseCode: 550 }, "INVALID_OPTIONS", false, false],
    [{ code: "ECONNECTION", responseCode: 421 }, "RATE_LIMIT", true, true],
    [{ code: "EENVELOPE", responseCode: 450 }, "RATE_LIMIT", true, false],
    [{ code: "EENVELOPE", responseCode: 451 }, "RATE_LIMIT", true, false],
    [{ code: "EENVELOPE", responseCode: 452 }, "RATE_LIMIT", true, false],
    [{ code: "EMESSAGE", responseCode: 451 }, "RATE_LIMIT", true, false],
    [{ code: "EMESSAGE", responseCode: 554 }, "PROVIDER", false, false],
  ])("maps nodemailer error %o to %s", async (failure, code, retryable, resetsPool) => {
    sendMail.mockRejectedValueOnce(Object.assign(new Error("SMTP failed"), failure))
    const driver = smtp({ host: "smtp.example.com" })

    const [error] = await driver.send(message, context)

    expect(error).toMatchObject({ code, driver: "smtp", retryable })
    if (resetsPool) expect(close).toHaveBeenCalledOnce()
    else expect(close).not.toHaveBeenCalled()
    await driver.close?.()
  })

  it("resets the cached transporter after a fatal connection error and recovers on the next send", async () => {
    sendMail
      .mockRejectedValueOnce(Object.assign(new Error("Connection closed"), { code: "ECONNECTION" }))
      .mockResolvedValueOnce({ messageId: "<recovered@example.com>" })
    const driver = smtp({ host: "smtp.example.com" })

    const [firstError] = await driver.send(message, context)
    expect(firstError).toMatchObject({ code: "NETWORK", driver: "smtp" })
    expect(close).toHaveBeenCalledOnce()

    const [secondError, sent] = await driver.send(message, context)
    expect(secondError).toBeUndefined()
    expect(sent).toMatchObject({ driver: "smtp", id: "<recovered@example.com>" })
    expect(createTransport).toHaveBeenCalledTimes(2)
    await driver.close?.()
  })

  it("waits for concurrent sends on a retiring transporter before closing it", async () => {
    let finishSecond: ((value: { messageId: string }) => void) | undefined
    sendMail
      .mockRejectedValueOnce(Object.assign(new Error("Socket dropped"), { code: "ESOCKET" }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishSecond = resolve }))
      .mockResolvedValueOnce({ messageId: "<fresh@example.com>" })
    const driver = smtp({ host: "smtp.example.com" })

    const first = driver.send(message, context)
    const second = driver.send(message, context)
    const [firstError] = await first
    expect(firstError).toMatchObject({ code: "NETWORK" })
    expect(close).not.toHaveBeenCalled()

    const [thirdError, thirdSent] = await driver.send(message, context)
    expect(thirdError).toBeUndefined()
    expect(thirdSent).toMatchObject({ id: "<fresh@example.com>" })
    expect(createTransport).toHaveBeenCalledTimes(2)

    finishSecond?.({ messageId: "<second@example.com>" })
    const [secondError, secondSent] = await second
    expect(secondError).toBeUndefined()
    expect(secondSent).toMatchObject({ id: "<second@example.com>" })
    expect(close).toHaveBeenCalledOnce()
    await driver.close?.()
    expect(close).toHaveBeenCalledTimes(2)
  })

  it("keeps the pooled transporter after a per-message rejection", async () => {
    sendMail
      .mockRejectedValueOnce(Object.assign(new Error("Mailbox unavailable"), { code: "EENVELOPE", responseCode: 550 }))
      .mockResolvedValueOnce({ messageId: "<next@example.com>" })
    const driver = smtp({ host: "smtp.example.com" })

    const [firstError] = await driver.send(message, context)
    const [secondError, sent] = await driver.send(message, context)

    expect(firstError).toMatchObject({ code: "INVALID_OPTIONS" })
    expect(secondError).toBeUndefined()
    expect(sent).toMatchObject({ id: "<next@example.com>" })
    expect(createTransport).toHaveBeenCalledOnce()
    expect(close).not.toHaveBeenCalled()
    await driver.close?.()
  })

  it("closes the idle transporter with an unref'd timer and reopens lazily on the next send", async () => {
    vi.useFakeTimers()
    sendMail.mockResolvedValue({ messageId: "<idle@example.com>" })
    const unref = vi.fn()
    const realSetTimeout = globalThis.setTimeout
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation((handler, timeout, ...args) => {
      const timer = realSetTimeout(handler, timeout, ...args)
      timer.unref = () => {
        unref()
        return timer
      }
      return timer
    })
    const driver = smtp({ host: "smtp.example.com" })

    try {
      await driver.send(message, context)
      expect(unref).toHaveBeenCalledOnce()
      expect(close).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(20_000)
      expect(close).not.toHaveBeenCalled()

      await driver.send(message, context)
      expect(createTransport).toHaveBeenCalledOnce()
      expect(unref).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(20_000)
      expect(close).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(10_000)
      expect(close).toHaveBeenCalledOnce()

      await driver.send(message, context)
      expect(createTransport).toHaveBeenCalledTimes(2)
      await driver.close?.()
    }
    finally {
      setTimeoutSpy.mockRestore()
    }
  })

  it("unrefs idle pooled sockets after sending and refs them again on reuse", async () => {
    const socket = { ref: vi.fn(), unref: vi.fn() }
    createTransport.mockReturnValueOnce({
      close,
      sendMail,
      transporter: { _connections: [{ connection: { _socket: socket } }] },
    })
    sendMail.mockResolvedValue({ messageId: "<sock@example.com>" })
    const driver = smtp({ host: "smtp.example.com" })

    await driver.send(message, context)
    expect(socket.ref).not.toHaveBeenCalled()
    expect(socket.unref).toHaveBeenCalledTimes(1)

    await driver.send(message, context)
    expect(socket.ref).toHaveBeenCalledOnce()
    expect(socket.unref).toHaveBeenCalledTimes(2)
    await driver.close?.()
  })

  it("makes close() idempotent and allows lazy recreation on later sends", async () => {
    sendMail.mockResolvedValue({ messageId: "<reopen@example.com>" })
    const driver = smtp({ host: "smtp.example.com" })

    await driver.close?.()
    expect(close).not.toHaveBeenCalled()

    await driver.send(message, context)
    await driver.close?.()
    await driver.close?.()
    expect(close).toHaveBeenCalledOnce()

    await driver.send(message, context)
    expect(createTransport).toHaveBeenCalledTimes(2)
    await driver.close?.()
    expect(close).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["EAUTH", "EMAIL_AUTHENTICATION", "SMTP user and password"],
    ["ETIMEDOUT", "EMAIL_TIMEOUT", "delivery logs"],
    ["ECONNECTION", "EMAIL_NETWORK", "delivery logs"],
  ])("gives a safe next step for %s", async (code, expected, hint) => {
    const cause = Object.assign(new Error("private relay detail"), { code })
    sendMail.mockRejectedValueOnce(cause)
    const [error] = await createEmail({ driver: smtp({ host: "smtp.example.com" }) }).send(message)
    expect(error).toMatchObject({ code: expected, retryable: false, fix: expect.stringContaining(hint), cause: { cause } })
    expect(error?.fix).not.toMatch(/retry/i)
    expect(JSON.stringify(error)).not.toContain(cause.message)
  })

  it("rejects fields that SMTP cannot send before it connects", async () => {
    const [error] = await smtp({ host: "smtp.example.com" }).send({ ...message, idempotencyKey: "welcome-1" }, context)

    expect(error).toMatchObject({ code: "UNSUPPORTED", driver: "smtp", message: "The smtp driver does not support idempotency keys." })
    expect(createTransport).not.toHaveBeenCalled()
  })

  it("sends through createEmail()", async () => {
    sendMail.mockResolvedValueOnce({ messageId: "<3@example.com>" })
    const driver = smtp({ host: "smtp.example.com" })

    await expect(createEmail({ driver }).send(message))
      .resolves.toEqual([undefined, { driver: "smtp", id: "<3@example.com>" }])
    await driver.close?.()
  })

  it("adds unsubscribe headers on direct sends and through createEmail()", async () => {
    const driver = smtp({ host: "smtp.example.com" })
    const subscription = { ...message, unsubscribe: { url: "https://example.com/unsubscribe" } }
    sendMail.mockResolvedValue({ messageId: "<subscription@example.com>" })

    await expect(driver.send(subscription, context)).resolves.toEqual([undefined, expect.anything()])
    await expect(createEmail({ driver }).send(subscription)).resolves.toEqual([undefined, expect.anything()])
    expect(sendMail).toHaveBeenCalledTimes(2)
    expect(createTransport).toHaveBeenCalledOnce()
    expect(sendMail.mock.calls[0]?.[0].headers).toEqual({
      "X-Trace-Id": "trace-1",
      "List-Unsubscribe": "<https://example.com/unsubscribe>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    })
    expect(sendMail.mock.calls[1]?.[0].headers).toEqual(sendMail.mock.calls[0]?.[0].headers)
    await driver.close?.()
  })

  it("reports rejected recipients without suggesting a retry of the entire message", async () => {
    const accepted = ["ada@example.com", "audit@example.com"]
    const rejected = ["grace@example.com"]
    const messageId = "<partial@example.com>"
    sendMail.mockResolvedValueOnce({ accepted, rejected, messageId })
    const driver = smtp({ host: "smtp.example.com" })
    const email = createEmail({ driver })

    await expect(email.send(message)).resolves.toEqual([
      expect.objectContaining({
        code: "EMAIL_PROVIDER_FAILED",
        cause: expect.objectContaining({
          retryable: false,
          cause: { accepted, rejected, messageId },
        }),
      }),
      undefined,
    ])
    expect(close).not.toHaveBeenCalled()
    await driver.close?.()
  })

  it("sends batches over the shared pooled transport and keeps it warm across calls", async () => {
    sendMail
      .mockResolvedValueOnce({ messageId: "<b1@example.com>" })
      .mockRejectedValueOnce(Object.assign(new Error("Mailbox full"), { code: "EENVELOPE", responseCode: 452 }))
      .mockResolvedValueOnce({ accepted: ["ada@example.com"], rejected: ["bad@example.com"], messageId: "<b3@example.com>" })
      .mockResolvedValueOnce({ messageId: "<b4@example.com>" })
      .mockResolvedValueOnce({ messageId: "<b5@example.com>" })
    const driver = smtp({ host: "smtp.example.com", pass: "secret", port: 587, user: "mailer" })
    const settled: number[] = []
    const batch = await driver.sendBatch!([
      { ...message, subject: "One" },
      { ...message, subject: "Unsupported", tags: [{ name: "a", value: "b" }] },
      { ...message, subject: "Rate limited" },
      { ...message, subject: "Partial" },
      { ...message, subject: "Four" },
    ], { ...context, onSettled: index => settled.push(index) })

    expect(createTransport).toHaveBeenCalledOnce()
    expect(createTransport).toHaveBeenCalledWith({
      ...poolDefaults,
      auth: { pass: "secret", user: "mailer" },
      host: "smtp.example.com",
      port: 587,
      requireTLS: true,
      secure: false,
    })
    expect(batch.created.map(item => [item.index, item.result.id])).toEqual([
      [0, "<b1@example.com>"],
      [4, "<b4@example.com>"],
    ])
    expect(batch.errors.map(item => [item.index, item.error.code])).toEqual([
      [1, "UNSUPPORTED"],
      [2, "RATE_LIMIT"],
      [3, "PROVIDER"],
    ])
    expect(settled.toSorted((a, b) => a - b)).toEqual([0, 1, 2, 3, 4])
    expect(close).not.toHaveBeenCalled()

    await expect(driver.send(message, context)).resolves.toMatchObject([undefined, { id: "<b5@example.com>" }])
    expect(createTransport).toHaveBeenCalledOnce()
    await driver.close?.()
    expect(close).toHaveBeenCalledOnce()
  })

  it("does not open a pooled transport when a batch is empty, invalid, or already cancelled", async () => {
    const driver = smtp({ host: "smtp.example.com" })

    await expect(driver.sendBatch!([], context)).resolves.toEqual({ created: [], errors: [] })
    const invalid = await driver.sendBatch!([{ ...message, idempotencyKey: "k1" }], context)
    expect(invalid.errors).toMatchObject([{ index: 0, error: { code: "UNSUPPORTED" } }])
    const cancelled = await driver.sendBatch!([message], { ...context, signal: AbortSignal.abort() })
    expect(cancelled.errors).toMatchObject([{ index: 0, error: { code: "CANCELLED" } }])
    expect(createTransport).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })

  it("cancels in-flight and remaining messages when aborted mid-batch without closing the shared pool", async () => {
    const controller = new AbortController()
    sendMail.mockImplementation(({ signal }: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
      const abort = () => reject(Object.assign(new Error("Aborted"), { code: "EABORT" }))
      if (signal?.aborted) {
        abort()
        return
      }
      signal?.addEventListener("abort", abort, { once: true })
      controller.abort()
    }))
    const driver = smtp({ host: "smtp.example.com" })
    const result = await driver.sendBatch!([message, message, message], { ...context, signal: controller.signal })

    expect(result.created).toEqual([])
    expect(result.errors).toHaveLength(3)
    expect(result.errors.every(entry => entry.error.code === "CANCELLED")).toBe(true)
    expect(close).not.toHaveBeenCalled()
    await driver.close?.()
    expect(close).toHaveBeenCalledOnce()
  })
})

describe("SMTP Email driver without nodemailer", () => {
  it("throws EMAIL_SMTP_NODEMAILER_MISSING on send", async () => {
    vi.resetModules()
    vi.doMock("nodemailer", () => {
      throw Object.assign(new Error("Cannot find package 'nodemailer'"), { code: "ERR_MODULE_NOT_FOUND" })
    })
    const { createEmail: createIsolatedEmail } = await import("../src/client.ts")
    const { default: isolatedSmtp } = await import("../src/drivers/smtp.ts")

    await expect(createIsolatedEmail({ driver: isolatedSmtp({ host: "smtp.example.com" }) }).send(message))
      .rejects.toMatchObject({ code: "EMAIL_SMTP_NODEMAILER_MISSING", fix: expect.stringContaining("pnpm add nodemailer") })
    vi.doUnmock("nodemailer")
  })
})

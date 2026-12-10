import { runInNewContext } from "node:vm"
import { describe, expect, expectTypeOf, it, vi } from "vitest"

import { createEmail } from "../src/index.ts"
import { emailProviderError } from "../src/provider.ts"
import { email } from "../src/index.ts"

import type { EmailClient, EmailDriver, EmailMessage } from "../src/index.ts"
import type { EmailDriverResult, EmailProviderError } from "../src/types.ts"

const message: EmailMessage = {
  attachments: [
    {
      content: new Uint8Array([1, 2, 3]),
      contentType: "application/octet-stream",
      disposition: "attachment",
      filename: "report.bin",
    },
  ],
  bcc: "audit@example.com",
  cc: [{ email: "reviewer@example.com", name: "Reviewer" }],
  from: { email: "hello@example.com", name: "ViteHub" },
  headers: { "X-Trace-Id": "trace-1" },
  html: "<p>Hello</p>",
  replyTo: "support@example.com",
  delay: "1h",
  subject: "Welcome",
  tags: [{ name: "kind", value: "welcome" }],
  text: "Hello",
  to: ["maxi@example.com"],
}

async function sendError(client: EmailClient, input: EmailMessage = message) {
  const [error, data] = await client.send(input)
  expect(data).toBeUndefined()
  return error
}

function fixtureDriver(
  send: EmailDriver["send"] = vi.fn(async (): Promise<EmailDriverResult> => [undefined, { at: new Date(), driver: "fixture", id: "provider-1" }]),
): EmailDriver {
  return { name: "fixture", send }
}

describe("createEmail", () => {
  it("keeps the results of finished batch chunks when the send times out", async () => {
    const message: EmailMessage = { from: "hello@example.com", subject: "Hi", text: "Hello", to: "maxi@example.com" }
    let calls = 0
    const driver: EmailDriver = {
      batchSize: 2,
      name: "chunked",
      send: async () => [undefined, { at: new Date(), driver: "chunked", id: "single" }],
      sendBatch: async (messages) => {
        calls++
        if (calls === 2) return await new Promise(() => undefined)
        return { created: messages.map((_item, index) => ({ index, result: { at: new Date(), driver: "chunked", id: `id-${index}` } })), errors: [] }
      },
    }
    const client = createEmail({ driver })

    const result = await client.sendBatch([message, message, message], { timeout: "50ms" })

    expect(result.created.map(item => item.index)).toEqual([0, 1])
    expect(result.errors).toMatchObject([{ index: 2, error: { code: "EMAIL_TIMEOUT" } }])
  })

  it("rejects an invalid eager driver", () => {
    expect(() => createEmail({ driver: {} as EmailDriver })).toThrow("name")
  })

  it("rejects an inherited driver marker", () => {
    const definition = Object.create({ driver: fixtureDriver() })
    expect(() => createEmail(definition as never)).toThrow(expect.objectContaining({ code: "EMAIL_INVALID_DRIVER" }))
  })

  it("preserves the portable message contract and normalizes the result", async () => {
    const driver = fixtureDriver()
    const client = createEmail({ driver })

    await expect(client.send(message)).resolves.toEqual([undefined, { driver: "fixture", id: "provider-1" }])
    expect(driver.send).toHaveBeenCalledWith(message, {
      attempt: 1,
      driver: "fixture",
      meta: {},
      signal: undefined,
    })
  })

  it("resolves a lazy driver for each send", async () => {
    const initialize = vi.fn()
    const factory = vi.fn(() => ({ ...fixtureDriver(), initialize }))
    const client = createEmail({ driver: factory })

    await client.send(message)
    await client.send(message)

    expect(factory).toHaveBeenCalledTimes(2)
    expect(initialize).toHaveBeenCalledTimes(2)
  })

  it("keeps an eager driver's lifecycle across sends", async () => {
    const initialize = vi.fn()
    const client = createEmail({ driver: { ...fixtureDriver(), initialize } })

    await client.send(message)
    await client.send(message)

    expect(initialize).toHaveBeenCalledOnce()
  })

  it("retries eager initialization after a transient failure", async () => {
    const initialize = vi.fn()
      .mockRejectedValueOnce(new Error("temporarily unavailable"))
      .mockResolvedValue(undefined)
    const client = createEmail({ driver: { ...fixtureDriver(), initialize } })

    expect(await sendError(client)).toMatchObject({ code: "EMAIL_PROVIDER_FAILED" })
    await expect(client.send(message)).resolves.toEqual([undefined, { driver: "fixture", id: "provider-1" }])
    expect(initialize).toHaveBeenCalledTimes(2)
  })

  it("applies portable headers for the driver", async () => {
    const driver = fixtureDriver()
    const client = createEmail({ driver })

    await client.send({ ...message, unsubscribe: { mailto: "leave@example.com", url: "https://example.com/unsubscribe" } })

    const preparedMessage = vi.mocked(driver.send).mock.calls[0]![0]
    expect(preparedMessage).toEqual(expect.objectContaining({
      headers: expect.objectContaining({
        "List-Unsubscribe": "<https://example.com/unsubscribe>, <mailto:leave@example.com>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      }),
      subject: message.subject,
      to: message.to,
    }))
  })

  it.each([
    ["template", { template: { id: "welcome" } }, "html"],
    ["react", { react: {} }, "html"],
    ["jsx", { jsx: {} }, "html"],
    ["mjml", { mjml: "<mjml />" }, "html"],
    ["handlebars", { handlebars: "Hello {{name}}" }, "html"],
    ["handlebarsVars", { handlebarsVars: { name: "Maxi" } }, "html"],
    ["liquid", { liquid: "Hello {{ name }}" }, "html"],
    ["liquidVars", { liquidVars: { name: "Maxi" } }, "html"],
    ["personalizations", { personalizations: [{ to: "one@example.com" }] }, "one message per recipient"],
    ["preheader", { preheader: "Preview" }, "html"],
    ["tracking", { tracking: { opens: false } }, "provider dashboard"],
    ["sandbox", { sandbox: true }, "test recipient"],
    ["raw", { raw: "From: hello@example.com\r\n\r\nHello" }, "attachments"],
    ["amp", { amp: "<html amp4email>" }, "html"],
    ["dsn", { dsn: { notify: ["FAILURE"] } }, "Remove it"],
    ["locale", { locale: "en" }, "locale"],
    ["stream", { stream: "transactional" }, "Remove it"],
  ])("rejects the removed %s field before the driver runs", async (field, extra, fix) => {
    const initialize = vi.fn()
    const driver = { ...fixtureDriver(), initialize }
    const input = { ...message, ...extra } as EmailMessage
    const error = await sendError(createEmail({ driver }), input)

    expect(error).toMatchObject({ code: "EMAIL_INVALID_MESSAGE", cause: { code: "INVALID_OPTIONS", driver: "fixture" } })
    expect(error?.cause).toHaveProperty("message", expect.stringContaining(`\`${field}\``))
    expect(error?.cause).toHaveProperty("message", expect.stringContaining(fix))
    expect(initialize).not.toHaveBeenCalled()
    expect(driver.send).not.toHaveBeenCalled()
  })

  it("ignores a removed field that is undefined", async () => {
    const driver = fixtureDriver()
    const input = { ...message, template: undefined }

    await expect(createEmail({ driver }).send(input)).resolves.toEqual([undefined, { driver: "fixture", id: "provider-1" }])
  })

  it("rejects a message without a body before the driver runs", async () => {
    const driver = fixtureDriver()
    const { html: _html, text: _text, ...withoutBody } = message
    const error = await sendError(createEmail({ driver }), withoutBody as EmailMessage)

    expect(error).toMatchObject({ code: "EMAIL_INVALID_MESSAGE" })
    expect(error?.cause).toHaveProperty("message", "The message has no body. Set `text`, `html`, or both.")
    expect(driver.send).not.toHaveBeenCalled()
  })

  it.each([
    { text: "Hello" },
    { html: "<p>Hello</p>" },
  ])("sends a message with one body %o", async (body) => {
    const driver = fixtureDriver()
    const { html: _html, text: _text, ...rest } = message

    await expect(createEmail({ driver }).send({ ...rest, ...body })).resolves.toEqual([undefined, { driver: "fixture", id: "provider-1" }])
  })

  it("serializes concurrent initialization for an eager driver", async () => {
    let finishInitialization: (() => void) | undefined
    const initialize = vi.fn(() => new Promise<void>((resolve) => {
      finishInitialization = resolve
    }))
    const driver = fixtureDriver()
    const client = createEmail({ driver: { ...driver, initialize } })

    const first = client.send(message)
    const second = client.send(message)
    await vi.waitFor(() => expect(initialize).toHaveBeenCalledOnce())
    expect(driver.send).not.toHaveBeenCalled()

    finishInitialization!()
    await Promise.all([first, second])
    expect(driver.send).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["INVALID_OPTIONS", "EMAIL_INVALID_MESSAGE"],
    ["AUTH", "EMAIL_AUTHENTICATION"],
    ["NETWORK", "EMAIL_NETWORK"],
    ["RATE_LIMIT", "EMAIL_RATE_LIMITED"],
    ["TIMEOUT", "EMAIL_TIMEOUT"],
    ["PROVIDER", "EMAIL_PROVIDER_FAILED"],
    ["UNSUPPORTED", "EMAIL_PROVIDER_FAILED"],
    ["CANCELLED", "EMAIL_PROVIDER_FAILED"],
  ] as const)("maps provider %s failures to %s", async (providerCode, code) => {
    const cause = emailProviderError("fixture", providerCode, "provider unavailable")
    const client = createEmail({
      driver: fixtureDriver(vi.fn(async (): Promise<EmailDriverResult> => [cause, undefined])),
    })

    expect(await sendError(client)).toMatchObject({
      cause,
      code,
      docs: `https://vitehub.dev/docs/email/diagnostics/${code.toLowerCase()}`,
      fix: expect.any(String),
      why: expect.stringContaining("fixture"),
    })
  })

  it("preserves the resolved driver on unsubscribe validation errors", async () => {
    const send = vi.fn()
    const client = createEmail({ driver: fixtureDriver(send) })

    expect(await sendError(client, { ...message, unsubscribe: { oneClick: true, url: "http://example.com" } })).toMatchObject({
      code: "EMAIL_INVALID_MESSAGE",
      why: "The fixture Email driver rejected the message.",
    })
    expect(send).not.toHaveBeenCalled()
  })

  it("rejects a successful result without a provider message ID", async () => {
    const client = createEmail({
      driver: fixtureDriver(vi.fn(async (): Promise<EmailDriverResult> => [undefined, { at: new Date(), driver: "fixture", id: "" }])),
    })

    expect(await sendError(client)).toMatchObject({
      cause: expect.objectContaining({ message: "The fixture Email driver returned an invalid message id." }),
      code: "EMAIL_PROVIDER_FAILED",
      why: "Email delivery through fixture failed.",
    })
  })

  it("uses the validated driver name in a successful result", async () => {
    const client = createEmail({
      driver: fixtureDriver(vi.fn(async (): Promise<EmailDriverResult> => [undefined, { at: new Date(), driver: "", id: "provider-1" }])),
    })

    await expect(client.send(message)).resolves.toEqual([undefined, { driver: "fixture", id: "provider-1" }])
  })

  it("returns provider errors thrown while resolving the driver", async () => {
    const cause = emailProviderError("fixture", "RATE_LIMIT", "Try again later.")
    const client = createEmail({
      driver: () => {
        throw cause
      },
    })

    expect(await sendError(client)).toMatchObject({ cause, code: "EMAIL_RATE_LIMITED" })
  })

  it("throws config errors while resolving the driver", async () => {
    const cause = emailProviderError("fixture", "NOT_CONFIGURED", "apiKey is required.")
    const invalidOptions = createEmail({
      driver: () => {
        throw cause
      },
    })
    await expect(invalidOptions.send(message)).rejects.toMatchObject({
      cause,
      code: "EMAIL_NOT_CONFIGURED",
      why: "The options of the fixture Email driver are not valid.",
    })

    const invalidDriver = createEmail({ driver: () => ({}) as EmailDriver })
    await expect(invalidDriver.send(message)).rejects.toMatchObject({ code: "EMAIL_INVALID_DRIVER" })
  })

  it("maps structurally valid provider errors from another realm", async () => {
    const cause = runInNewContext(
      `Object.assign(new Error("slow down"), { code: "RATE_LIMIT", driver: "custom", retryable: true })`,
    ) as EmailProviderError
    const client = createEmail({ driver: fixtureDriver(async () => [cause, undefined]) })

    expect(await sendError(client)).toMatchObject({
      code: "EMAIL_RATE_LIMITED",
      why: expect.stringContaining("custom"),
    })
  })

  it("maps provider-shaped plain objects by their fields", async () => {
    const cause = { code: "RATE_LIMIT", driver: "custom", message: "slow down" } as EmailProviderError
    const client = createEmail({ driver: fixtureDriver(async () => [cause, undefined]) })

    expect(await sendError(client)).toMatchObject({
      code: "EMAIL_RATE_LIMITED",
      why: expect.stringContaining("custom"),
    })
  })

  it("preserves structurally valid custom provider errors", async () => {
    const cause = Object.assign(new Error("slow down"), { code: "RATE_LIMIT" as const, driver: "custom", retryable: true })
    const client = createEmail({ driver: fixtureDriver(async () => [cause, undefined]) })

    const error = await sendError(client)
    expect(error).toMatchObject({ code: "EMAIL_RATE_LIMITED", why: expect.stringContaining("custom") })
    expectTypeOf(error?.toJSON().retryable).toEqualTypeOf<boolean | undefined>()
    expect(error?.toJSON().retryable).toBe(true)
  })
})

it("reports a missing configured Email provider", async () => {
  await expect(email.send(message)).rejects.toMatchObject({
    code: "EMAIL_NOT_CONFIGURED",
    fix: expect.stringContaining("vitehub({ email: { driver, options } })"),
    why: "No Email provider is configured.",
  })
})

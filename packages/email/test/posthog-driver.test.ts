import { createHash } from "node:crypto"

import { describe, expect, it, vi } from "vitest"

import { createEmail } from "../src/client.ts"
import posthog from "../src/drivers/posthog.ts"

import type { EmailMessage } from "../src/types.ts"

const message: EmailMessage = {
  from: { email: "hello@example.com", name: "ViteHub" },
  headers: { "X-Trace-Id": "trace-1" },
  html: "<p>Hello</p>",
  replyTo: "support@example.com",
  subject: "Welcome",
  tags: [{ name: "plan", value: "pro" }],
  text: "Hello",
  to: { email: "ada@example.com", name: "Ada" },
}

const context = { attempt: 1, driver: "posthog", meta: {} }
const accepted = () => Response.json({ message_id: "01963d8a", replayed: false }, { status: 202 })

function requestOf(fetchFake: { mock: { calls: unknown[][] } }, index = 0) {
  const [url, init] = fetchFake.mock.calls[index] as [string, RequestInit]
  return { body: typeof init.body === "string" ? JSON.parse(init.body) : init.body, headers: init.headers as Record<string, string>, method: init.method, url }
}

describe("PostHog Email driver", () => {
  it("sends the message to the transactional email API and returns the message id", async () => {
    const fetchFake = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => accepted())
    const driver = posthog({ apiKey: "phs_test", endpoint: "https://eu.posthog.com/", fetch: fetchFake })

    const [error, sent] = await driver.send({ ...message, idempotencyKey: "welcome-1" }, context)

    expect(error).toBeUndefined()
    expect(sent).toMatchObject({ driver: "posthog", id: "01963d8a" })
    const request = requestOf(fetchFake)
    expect(request.url).toBe("https://eu.posthog.com/api/messaging/send/email/")
    expect(request.headers).toMatchObject({ "Idempotency-Key": "welcome-1", "authorization": "Bearer phs_test" })
    expect(request.body).toEqual({
      from: "\"ViteHub\" <hello@example.com>",
      headers: { "X-Trace-Id": "trace-1" },
      html: "<p>Hello</p>",
      reply_to: ["support@example.com"],
      subject: "Welcome",
      tags: { plan: "pro" },
      template_key: "email",
      text: "Hello",
      to: "ada@example.com",
    })
  })

  it("names the email after the ViteHub template, and after the templateKey option without one", async () => {
    const fetchFake = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => accepted())
    const driver = posthog({ apiKey: "phs_test", fetch: fetchFake, templateKey: "app-email" })

    await driver.send(message, { ...context, meta: { template: "monthly/recap" } })
    await driver.send(message, context)

    expect(requestOf(fetchFake, 0).body.template_key).toBe("monthly-recap")
    expect(requestOf(fetchFake, 1).body.template_key).toBe("app-email")
    expect(requestOf(fetchFake, 1).url).toBe("https://us.posthog.com/api/messaging/send/email/")
  })

  it("sends a delay as the time to send the message", async () => {
    const fetchFake = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => accepted())
    const before = Date.now()

    await posthog({ apiKey: "phs_test", fetch: fetchFake }).send({ ...message, delay: "1h" }, context)

    const scheduled = Date.parse(requestOf(fetchFake).body.scheduled_at)
    expect(scheduled).toBeGreaterThanOrEqual(before + 3_600_000)
    expect(scheduled).toBeLessThanOrEqual(Date.now() + 3_600_000)
  })

  it("uploads a file that PostHog does not have, then sends its hash", async () => {
    const invoice = new Uint8Array([1, 2, 3])
    const hashes = { invoice: createHash("sha256").update(invoice).digest("hex"), terms: createHash("sha256").update("terms").digest("hex") }
    const fetchFake = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => {
      if (String(url).endsWith("/attachments/uploads/")) {
        return Response.json({ files: [
          { headers: { "x-amz-checksum-sha256": "abc" }, sha256: hashes.invoice, status: "upload", url: "https://files.example.com/invoice" },
          { sha256: hashes.terms, status: "present" },
        ] })
      }
      return String(url).startsWith("https://files.example.com/") ? new Response(null, { status: 200 }) : accepted()
    })

    const [error] = await posthog({ apiKey: "phs_test", fetch: fetchFake }).send({
      ...message,
      attachments: [
        { content: invoice, contentType: "application/pdf", filename: "invoice.pdf" },
        { cid: "terms", content: "terms", filename: "terms.txt" },
      ],
    }, context)

    expect(error).toBeUndefined()
    expect(fetchFake).toHaveBeenCalledTimes(3)
    expect(requestOf(fetchFake, 0).body).toEqual({ files: [{ sha256: hashes.invoice, size: 3 }, { sha256: hashes.terms, size: 5 }] })
    const upload = requestOf(fetchFake, 1)
    expect(upload).toMatchObject({ body: invoice, headers: { "x-amz-checksum-sha256": "abc" }, method: "PUT", url: "https://files.example.com/invoice" })
    expect(upload.headers).not.toHaveProperty("authorization")
    expect(requestOf(fetchFake, 2).body.attachments).toEqual([
      { content_type: "application/pdf", filename: "invoice.pdf", sha256: hashes.invoice },
      { content_id: "terms", filename: "terms.txt", sha256: hashes.terms },
    ])
  })

  it("sends nothing when the upload of a file fails", async () => {
    const fetchFake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "PUT") return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 })
      const { files } = JSON.parse(String(init?.body))
      return Response.json({ files: [{ headers: {}, sha256: files[0].sha256, status: "upload", url: "https://files.example.com/invoice" }] })
    })

    const [error] = await posthog({ apiKey: "phs_test", fetch: fetchFake }).send({ ...message, attachments: [{ content: "invoice", filename: "invoice.txt" }] }, context)

    expect(error).toMatchObject({ code: "PROVIDER", retryable: false, status: 403 })
    expect(fetchFake).toHaveBeenCalledTimes(2)
  })

  it.each([
    [401, "authentication_failed", "AUTH", false, undefined],
    [403, "permission_denied", "AUTH", false, undefined],
    [409, "idempotency_key_in_flight", "PROVIDER", true, undefined],
    [400, "sender_not_verified", "INVALID_OPTIONS", false, undefined],
    [422, "recipient_suppressed", "INVALID_OPTIONS", false, undefined],
    [429, "throttled", "RATE_LIMIT", true, undefined],
    [429, "quota_limited", "RATE_LIMIT", false, "monthly"],
    [429, "upload_quota_exceeded", "RATE_LIMIT", false, "daily"],
    [503, "delivery_unavailable", "NETWORK", false, undefined],
    [502, "", "NETWORK", false, undefined],
  ] as const)("maps HTTP %s %s to %s", async (status, code, expected, retryable, quota) => {
    const driver = posthog({ apiKey: "phs_test", fetch: async () => Response.json({ attr: null, code, detail: "PostHog detail.", type: "validation_error" }, { status }) })

    const [error] = await driver.send(message, context)

    expect(error).toMatchObject({ code: expected, message: "PostHog detail.", quota, retryable, status })
  })

  it("makes a failure that can hide a send retryable only when the message has an idempotency key", async () => {
    const driver = posthog({ apiKey: "phs_test", fetch: async () => new Response("Bad Gateway", { status: 502 }) })

    const [withoutKey] = await driver.send(message, context)
    const [withKey] = await driver.send({ ...message, idempotencyKey: "welcome-1" }, context)

    expect(withoutKey).toMatchObject({ code: "NETWORK", message: "HTTP 502", retryable: false })
    expect(withKey).toMatchObject({ code: "NETWORK", retryable: true })
  })

  it("reports a message that PostHog rejects as an invalid message and keeps the reason in the cause", async () => {
    const fetchFake = async () => Response.json({ attr: "subject", code: "blank", detail: "This field may not be blank.", type: "validation_error" }, { status: 400 })

    const [error] = await createEmail({ driver: posthog({ apiKey: "phs_test", fetch: fetchFake }) }).send(message)

    expect(error).toMatchObject({ cause: { message: "`subject`: This field may not be blank.", status: 400 }, code: "EMAIL_INVALID_MESSAGE", retryable: false })
    expect(JSON.stringify(error)).not.toContain("may not be blank")
  })

  it("names the key that PostHog needs when the API key is a project token", async () => {
    const client = createEmail({ driver: () => posthog({ apiKey: "phc_project_token" }) })

    await expect(client.send(message)).rejects.toMatchObject({ code: "EMAIL_NOT_CONFIGURED", fix: expect.stringContaining("starts with `phs_`, not the project token") })
  })

  it("uses the code of a PostHog error that has an empty detail", async () => {
    const driver = posthog({ apiKey: "phs_test", fetch: async () => Response.json({ code: "recipient_suppressed", detail: " " }, { status: 422 }) })

    const [error] = await driver.send(message, context)

    expect(error).toMatchObject({ code: "INVALID_OPTIONS", message: "recipient_suppressed" })
  })

  it("rejects an endpoint that is not a string", () => {
    expect(() => posthog({ apiKey: "phs_test", endpoint: new URL("https://eu.posthog.com") as unknown as string })).toThrow(expect.objectContaining({ code: "NOT_CONFIGURED" }))
  })

  it("sends nothing when the send is cancelled during the upload of a file", async () => {
    const controller = new AbortController()
    const fetchFake = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== "PUT") {
        const { files } = JSON.parse(String(init?.body))
        return Response.json({ files: [{ headers: {}, sha256: files[0].sha256, status: "upload", url: "https://files.example.com/invoice" }] })
      }
      queueMicrotask(() => controller.abort())
      return new Promise<Response>((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
    })

    const [error] = await posthog({ apiKey: "phs_test", fetch: fetchFake }).send({ ...message, attachments: [{ content: "invoice", filename: "invoice.txt" }] }, { ...context, signal: controller.signal })

    expect(error).toMatchObject({ code: "CANCELLED", retryable: false })
    expect(fetchFake).toHaveBeenCalledTimes(2)
  })

  it("gives the upload of a large file more time than a request", async () => {
    vi.useFakeTimers()
    const fetchFake = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.method !== "PUT") {
        const { files } = JSON.parse(String(init?.body))
        return Response.json({ files: [{ headers: {}, sha256: files[0].sha256, status: "upload", url: "https://files.example.com/video" }] })
      }
      return new Promise<Response>((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
    })
    const settled = vi.fn()

    const delivery = Promise.resolve(posthog({ apiKey: "phs_test", fetch: fetchFake }).send({ ...message, attachments: [{ content: new Uint8Array(10 * 64 * 1024), filename: "video.mp4" }] }, context))
    void delivery.then(settled)
    await vi.waitFor(() => expect(fetchFake).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(35_000)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(5000)

    await expect(delivery).resolves.toMatchObject([{ code: "TIMEOUT", retryable: true }, undefined])
    expect(fetchFake).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it("sends `cc` and `bcc` as plain addresses with one `to` recipient", async () => {
    const fetchFake = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => accepted())
    const client = createEmail({ driver: posthog({ apiKey: "phs_test", fetch: fetchFake }) })

    const [error, sent] = await client.send({ ...message, bcc: "audit@example.com", cc: [{ email: "grace@example.com", name: "Grace" }, "alan@example.com"] })

    expect(error).toBeUndefined()
    expect(sent).toMatchObject({ driver: "posthog", id: "01963d8a" })
    expect(requestOf(fetchFake).body).toMatchObject({ bcc: ["audit@example.com"], cc: ["grace@example.com", "alan@example.com"], to: "ada@example.com" })
  })

  it("returns EMAIL_OPERATION_UNSUPPORTED for a second `to` recipient", async () => {
    const fetchFake = vi.fn(async () => accepted())
    const client = createEmail({ driver: posthog({ apiKey: "phs_test", fetch: fetchFake }) })

    const [error] = await client.send({ ...message, cc: "alan@example.com", to: ["ada@example.com", "grace@example.com"] })

    expect(error?.code).toBe("EMAIL_OPERATION_UNSUPPORTED")
    expect(fetchFake).not.toHaveBeenCalled()
  })

  it("rejects an idempotency key with a delay, and more than one `to` recipient", async () => {
    const fetchFake = vi.fn(async () => accepted())
    const driver = posthog({ apiKey: "phs_test", fetch: fetchFake })

    const [delayed] = await driver.send({ ...message, delay: "1h", idempotencyKey: "welcome-1" }, context)
    const [many] = await driver.send({ ...message, to: ["ada@example.com", "grace@example.com"] }, context)

    expect(delayed).toMatchObject({ code: "INVALID_OPTIONS" })
    expect(many).toMatchObject({ code: "INVALID_OPTIONS" })
    expect(fetchFake).not.toHaveBeenCalled()
  })

  it.each([
    [{ idempotencyKey: "order 42" }, "visible ASCII"],
    [{ idempotencyKey: " order-42 " }, "visible ASCII"],
    [{ delay: "8d" }, "7 days"],
    [{ cc: Array.from({ length: 11 }, (_, index) => `cc-${index}@example.com`) }, "10 addresses"],
    [{ to: ["ada@example.com", "grace@example.com"], bcc: "audit@example.com" }, "one `to` recipient"],
  ] as const)("rejects %o before it sends", async (fields, problem) => {
    const fetchFake = vi.fn(async () => accepted())

    const [error] = await posthog({ apiKey: "phs_test", fetch: fetchFake }).send({ ...message, ...fields }, context)

    expect(error).toMatchObject({ code: "INVALID_OPTIONS" })
    expect(error?.message).toContain(problem)
    expect(fetchFake).not.toHaveBeenCalled()
  })

  it("uploads two files with the same content one time, and does not upload over plain HTTP", async () => {
    const fetchFake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "PUT") return new Response(null, { status: 200 })
      if (!String(url).endsWith("/attachments/uploads/")) return accepted()
      const { files } = JSON.parse(String(init?.body))
      return Response.json({ files: files.map((file: { sha256: string }) => ({ headers: {}, sha256: file.sha256, status: "upload", url: `${files.length === 1 ? "https" : "http"}://files.example.com/${file.sha256}` })) })
    })
    const driver = posthog({ apiKey: "phs_test", fetch: fetchFake })

    const [error] = await driver.send({ ...message, attachments: [{ content: "same", filename: "a.txt" }, { content: "same", filename: "b.txt" }], cc: [], headers: {} }, context)
    const [insecure] = await driver.send({ ...message, attachments: [{ content: "one", filename: "a.txt" }, { content: "two", filename: "b.txt" }] }, context)

    expect(error).toBeUndefined()
    expect(requestOf(fetchFake, 0).body.files).toHaveLength(1)
    expect(requestOf(fetchFake, 2).body.attachments.map((file: { filename: string }) => file.filename)).toEqual(["a.txt", "b.txt"])
    expect(requestOf(fetchFake, 2).body).not.toHaveProperty("headers")
    expect(insecure).toMatchObject({ code: "PROVIDER" })
    expect(fetchFake).toHaveBeenCalledTimes(4)
  })

  it("sends nothing when PostHog gives no place to upload a file", async () => {
    const fetchFake = vi.fn(async () => Response.json({ files: [] }))

    const [error] = await posthog({ apiKey: "phs_test", fetch: fetchFake }).send({ ...message, attachments: [{ content: "invoice", filename: "invoice.txt" }] }, context)

    expect(error).toMatchObject({ code: "PROVIDER", retryable: true })
    expect(fetchFake).toHaveBeenCalledTimes(1)
  })

  it("returns a provider error when PostHog returns no message id", async () => {
    const [error] = await posthog({ apiKey: "phs_test", fetch: async () => Response.json({}, { status: 202 }) }).send(message, context)

    expect(error).toMatchObject({ code: "PROVIDER", message: "PostHog returned no message id." })
  })

  it("tells how to fix rejected credentials", async () => {
    const driver = posthog({ apiKey: "phs_test", fetch: async () => Response.json({ code: "permission_denied" }, { status: 403 }) })

    const [error] = await createEmail({ driver }).send(message)

    expect(error?.code).toBe("EMAIL_AUTHENTICATION")
    expect(error?.fix).toContain("Transactional email scope is Write")
  })

  it.each([
    [{ apiKey: "" }, "apiKey is required."],
    [{ apiKey: "phc_project_token" }, "apiKey must be a project secret API key that starts with 'phs_'."],
    [{ apiKey: "phs_test", endpoint: "us.posthog.com" }, "endpoint must be a valid HTTP or HTTPS URL"],
    [{ apiKey: "phs_test", templateKey: "password reset" }, "templateKey must have 1 to 256 letters, digits, `-`, or `_`."],
  ])("rejects the options %o", (options, problem) => {
    expect(() => posthog(options)).toThrow(problem)
  })

  it("uploads multiple distinct attachments concurrently with bounded concurrency", async () => {
    let inFlight = 0
    let maxInFlight = 0
    const fetchFake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith("/attachments/uploads/")) {
        const { files } = JSON.parse(String(init?.body)) as { files: Array<{ sha256: string }> }
        return Response.json({
          files: files.map(file => ({
            headers: { "x-hash": file.sha256 },
            sha256: file.sha256,
            status: "upload",
            url: `https://files.example.com/${file.sha256}`,
          })),
        })
      }
      if (init?.method === "PUT") {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise(resolve => setTimeout(resolve, 15))
        inFlight -= 1
        return new Response(null, { status: 200 })
      }
      return accepted()
    })
    const attachments = Array.from({ length: 12 }, (_, index) => ({
      content: `content-${index}`,
      filename: `file-${index}.txt`,
    }))

    const [error, sent] = await posthog({ apiKey: "phs_test", fetch: fetchFake }).send({ ...message, attachments }, context)

    expect(error).toBeUndefined()
    expect(sent?.id).toBe("01963d8a")
    expect(maxInFlight).toBeGreaterThan(1)
    expect(maxInFlight).toBeLessThanOrEqual(8)
    expect(fetchFake).toHaveBeenCalledTimes(14)
  })
})

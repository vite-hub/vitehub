import { toResponse } from "@vite-hub/runtime"
import { expect, it, vi } from "vitest"

import { createEmail } from "../../src/client.ts"
import { resendCapabilities } from "../../src/capabilities.ts"
import resend from "../../src/drivers/resend.ts"
import { defineEmailConformanceSuite } from "./spec.ts"

let status = 200
let requests = 0
let batches = 0

const fetchFake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const failing = status
  status = 200
  if (failing !== 200) return Response.json({ message: "Too many requests." }, { status: failing })
  if (String(url).endsWith("/emails/batch")) {
    const items: unknown[] = JSON.parse(String(init?.body))
    batches++
    return Response.json({ data: items.map(() => ({ id: `re_${++requests}` })) })
  }
  return Response.json({ id: `re_${++requests}` })
})

defineEmailConformanceSuite({
  capabilities: resendCapabilities,
  client: definition => createEmail({ ...definition, driver: resend({ apiKey: "re_test", fetch: fetchFake }) }),
  delivered: () => requests,
  failure: { arm: () => { status = 429 }, code: "EMAIL_RATE_LIMITED", retryable: true },
  name: "resend",
})

it.each([
  [429, "daily_quota_exceeded", "EMAIL_RATE_LIMITED", false, "daily quota"],
  [429, "monthly_quota_exceeded", "EMAIL_RATE_LIMITED", false, "monthly quota"],
  [429, "rate_limit_exceeded", "EMAIL_RATE_LIMITED", true, "backoff"],
  [401, "validation_error", "EMAIL_AUTHENTICATION", false, "API key exists and is active"],
  [403, "restricted_api_key", "EMAIL_AUTHENTICATION", false, "API key exists and is active"],
  [503, "application_error", "EMAIL_NETWORK", false, "503"],
  [408, "timeout", "EMAIL_TIMEOUT", false, "delivery logs"],
] as const)("keeps %s %s details private and gives a safe next step", async (status, name, code, retryable, hint) => {
  const body = { name, message: "private provider details" }
  const driver = resend({ apiKey: "re_test", fetch: async () => Response.json(body, { status }) })
  const [error] = await createEmail({ driver }).send({ from: "a@example.com", subject: "Hi", text: "Hi", to: "b@example.com" })
  expect(error).toMatchObject({ code, retryable, cause: { cause: body, status } })
  expect(error?.toJSON()).toMatchObject({ code, retryable })
  const response = await toResponse(error).text()
  for (const json of [JSON.stringify(error), response]) {
    expect(json).toContain(hint)
    if (code === "EMAIL_AUTHENTICATION") expect(json).toContain("verified domain")
    expect(json).not.toContain(body.message)
    if (!retryable) expect(json).not.toMatch(/\bretry\b/i)
  }
})

it.each([400, 422])("reports a message that Resend rejects with HTTP %s as an invalid message", async (status) => {
  const body = { name: "validation_error", message: "private provider details" }
  const driver = resend({ apiKey: "re_test", fetch: async () => Response.json(body, { status }) })
  const [error] = await createEmail({ driver }).send({ from: "a@example.com", subject: "Hi", text: "Hi", to: "b@example.com" })
  expect(error).toMatchObject({ cause: { cause: body, status }, code: "EMAIL_INVALID_MESSAGE", retryable: false })
  expect(JSON.stringify(error)).not.toContain(body.message)
})

it.each([
  [503, "EMAIL_NETWORK"],
  [408, "EMAIL_TIMEOUT"],
])("limits idempotent retry advice after HTTP %s to the Resend window", async (status, code) => {
  const driver = resend({ apiKey: "re_test", fetch: async () => Response.json({}, { status }) })
  const [error] = await createEmail({ driver }).send({ from: "a@example.com", subject: "Hi", text: "Hi", to: "b@example.com", idempotencyKey: "same-message" })
  expect(error).toMatchObject({ code, retryable: true })
  expect(error?.fix).toContain("same message and idempotency key")
  expect(error?.fix).toContain("within 24 hours of the original request")
  expect(error?.fix).toContain("check its delivery logs")
})

it("sends a batch in one request and splits it at 100 messages", async () => {
  const client = createEmail({ driver: resend({ apiKey: "re_test", fetch: fetchFake }) })
  const before = batches
  const messages = Array.from({ length: 101 }, (_, index) => ({ from: "a@example.com", subject: `Hi ${index}`, text: "Hi", to: "b@example.com" }))
  const { created, errors } = await client.sendBatch(messages)
  expect(errors).toEqual([])
  expect(created).toHaveLength(101)
  expect(created.map(item => item.index)).toEqual(messages.map((_, index) => index))
  expect(batches).toBe(before + 2)
})

it("sends a message with an attachment or a delay on its own, and keeps the order", async () => {
  const client = createEmail({ driver: resend({ apiKey: "re_test", fetch: fetchFake }) })
  const before = batches
  const base = { from: "a@example.com", subject: "Hi", text: "Hi", to: "b@example.com" }
  const { created, errors } = await client.sendBatch([base, { ...base, delay: "1h" }, { ...base, attachments: [{ content: "x", filename: "x.txt" }] }, base])
  expect(errors).toEqual([])
  expect(created.map(item => item.index)).toEqual([0, 1, 2, 3])
  expect(batches).toBe(before + 1)
})

it("keeps a confirmed standalone delivery when the native batch is cancelled", async () => {
  const controller = new AbortController()
  const fetch = vi.fn(async (url: string | URL | Request) => {
    if (!String(url).endsWith("/emails/batch")) return Response.json({ id: "re_single" })
    controller.abort()
    return await new Promise<Response>(() => undefined)
  })
  const client = createEmail({ driver: resend({ apiKey: "re_test", fetch }) })
  const base = { from: "a@example.com", subject: "Hi", text: "Hi", to: "b@example.com" }

  const result = await client.sendBatch([base, { ...base, delay: "1h" }], { signal: controller.signal })

  expect(result.created).toEqual([{ driver: "resend", id: "re_single", index: 1 }])
  expect(result.errors).toMatchObject([{ index: 0, error: { code: "EMAIL_PROVIDER_FAILED" } }])
  expect(fetch).toHaveBeenCalledTimes(2)
})

it("returns the item errors that Resend reports", async () => {
  const client = createEmail({ driver: resend({ apiKey: "re_test", fetch: async () => Response.json({ data: [{ id: "re_a" }], errors: [{ index: 1, message: "Invalid to." }] }) }) })
  const base = { from: "a@example.com", subject: "Hi", text: "Hi", to: "b@example.com" }
  const { created, errors } = await client.sendBatch([base, base])
  expect(created).toEqual([{ driver: "resend", id: "re_a", index: 0 }])
  expect(errors.map(item => [item.index, item.error.code])).toEqual([[1, "EMAIL_PROVIDER_FAILED"]])
})

it("returns the same error for every message when the batch request fails", async () => {
  const client = createEmail({ driver: resend({ apiKey: "re_test", fetch: async () => Response.json({ message: "Slow down." }, { status: 429 }) }) })
  const base = { from: "a@example.com", subject: "Hi", text: "Hi", to: "b@example.com" }
  const { created, errors } = await client.sendBatch([base, base])
  expect(created).toEqual([])
  expect(errors.map(item => [item.index, item.error.code, item.error.retryable])).toEqual([[0, "EMAIL_RATE_LIMITED", true], [1, "EMAIL_RATE_LIMITED", true]])
})

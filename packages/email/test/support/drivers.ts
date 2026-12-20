import { vi } from "vitest"

import cloudflareEmail from "../../src/drivers/cloudflare.ts"
import resend from "../../src/drivers/resend.ts"
import { createEmailDevOutboxDriver } from "../../src/runtime/outbox.ts"

import type { ResendEmailDriverOptions } from "../../src/drivers/resend.ts"
import type { EmailDriver, EmailDriverContext, EmailDriverResult, EmailMessage } from "../../src/types.ts"

type FetchFn = NonNullable<ResendEmailDriverOptions["fetch"]>

export function driverContext(driver = "fixture", overrides: Partial<EmailDriverContext> = {}): EmailDriverContext {
  return { attempt: 1, driver, meta: {}, ...overrides }
}

export function okJsonFetch(body: unknown = { id: "email-1" }, init?: ResponseInit) {
  return vi.fn<FetchFn>(async () => new Response(JSON.stringify(body), { status: 200, ...init }))
}

export function abortableFetch(error?: () => unknown) {
  return vi.fn<FetchFn>((_input, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(error ? error() : init.signal?.reason), { once: true })
  }))
}

export function failingStreamResponse(status = 200, message = "connection reset"): Response {
  return new Response(new ReadableStream({
    start(controller) {
      controller.error(new Error(message))
    },
  }), { status })
}

export function createResend(fetchOverride?: FetchFn, options: Partial<ResendEmailDriverOptions> = {}) {
  const request = fetchOverride ? vi.fn<FetchFn>(fetchOverride) : okJsonFetch()
  const driver = resend({ apiKey: "re_secret", ...options, fetch: request })
  const jsonBody = (index = 0) => JSON.parse(String(request.mock.calls[index]?.[1]?.body))
  return { driver, jsonBody, request }
}

export function createCloudflare(options: { EmailMessage?: ReturnType<typeof vi.fn>, send?: ReturnType<typeof vi.fn<(message: unknown) => unknown>> } = {}) {
  const send = options.send ?? vi.fn<(message: unknown) => unknown>()
  const EmailMessage = options.EmailMessage ?? vi.fn()
  const driver = cloudflareEmail({ EmailMessage, binding: { send } })
  return { EmailMessage, driver, send }
}

export function createFixtureDriver(
  send: EmailDriver["send"] = async (): Promise<EmailDriverResult> => [undefined, { at: new Date(), driver: "fixture", id: "provider-1" }],
  overrides: Partial<EmailDriver> = {},
): EmailDriver {
  return { name: "fixture", send: vi.fn(send), ...overrides }
}

export async function captureToOutbox(input: EmailMessage, options: { limit?: number, runtimeId?: string } = {}): Promise<void> {
  const driver = await createEmailDevOutboxDriver({
    deliver: false,
    driver: () => {
      throw new Error("The provider driver must not be created.")
    },
    limit: options.limit,
    provider: "resend",
    runtimeId: options.runtimeId,
  })
  await driver.send(input, driverContext(driver.name))
}

import { afterEach, describe, expect, it, vi } from "vitest"

import { createOperationRegistry } from "@vite-hub/internal/operations"

import { emailOperations } from "../src/operations.ts"
import { createEmailDevOutboxDriver } from "../src/runtime/outbox.ts"

import type { EmailDriver, EmailMessage } from "../src/types.ts"

vi.mock("#vitehub/email/definition", () => ({}))

const outboxState = Symbol.for("vitehub.email.outbox")
const captureState = Symbol.for("vitehub.email.devCapture")

afterEach(() => {
  Reflect.deleteProperty(globalThis, outboxState)
  Reflect.deleteProperty(globalThis, captureState)
})

const registry = createOperationRegistry([{ operations: emailOperations }])
const access = { mode: "local", sections: "all" } as const

function call(name: string, input: unknown = {}, sections: "all" | readonly string[] = "all") {
  return registry.call(name, input, { app: { access: { mode: "app", sections }, user: null }, caller: "http" })
}

const message: EmailMessage = {
  attachments: [{ content: "x".repeat(2048), contentType: "application/pdf", filename: "invoice.pdf" }],
  from: "hello@example.com",
  headers: { "X-Api-Key": "re_live_secret" },
  html: "<p>Hi</p>",
  subject: "Invoice",
  text: "Your invoice.",
  to: "ada@example.com",
}

async function capture(input: EmailMessage = message): Promise<void> {
  const driver: EmailDriver = await createEmailDevOutboxDriver({ deliver: false, driver: () => {
    throw new Error("The provider driver must not be created.")
  }, provider: "resend", runtimeId: "app" })
  await driver.send(input, { attempt: 1, driver: driver.name, meta: {} })
}

describe("email outbox operations", () => {
  it("lists, shows, and clears the captured messages", async () => {
    await capture()
    await capture({ ...message, subject: "Reminder" })

    const list = await call("email.outbox-list")
    expect(list).toMatchObject({ ok: true, output: { limit: 50 } })
    expect(list.ok && (list.output as { messages: Array<{ id: string, subject: string }> }).messages.map(row => [row.id, row.subject])).toEqual([["outbox-2", "Reminder"], ["outbox-1", "Invoice"]])
    expect(list.ok && JSON.stringify(list.output)).not.toContain("Your invoice.")

    const shown = await call("email.outbox-show", { id: "outbox-1" })
    expect(shown).toMatchObject({ ok: true, output: { message: { headers: { "X-Api-Key": "[redacted]" }, html: "<p>Hi</p>", id: "outbox-1", text: "Your invoice." } } })

    expect(await call("email.outbox-show", { id: "outbox-9" })).toMatchObject({ failure: { code: "EMAIL_OUTBOX_MESSAGE_NOT_FOUND", status: 404 }, ok: false })
    expect(await call("email.outbox-show", {})).toMatchObject({ failure: { code: "WHOCALLS_INVALID_INPUT" }, ok: false })

    expect(await call("email.outbox-clear")).toMatchObject({ ok: true, output: { cleared: 2 } })
    expect(await call("email.outbox-list")).toMatchObject({ ok: true, output: { limit: 50, messages: [] } })
  })

  it("answers an empty list before the first send", async () => {
    expect(await call("email.outbox-list")).toMatchObject({ ok: true, output: { limit: null, messages: [] } })
  })

  it("reports a disabled outbox", async () => {
    Reflect.set(globalThis, captureState, false)
    expect(await call("email.outbox-list")).toMatchObject({ failure: { code: "EMAIL_OUTBOX_DISABLED", fix: expect.stringContaining("outbox: false"), status: 409 }, ok: false })
  })

  it("reports that build output has no outbox", async () => {
    Reflect.set(globalThis, captureState, "build")
    const result = await call("email.outbox-list")
    expect(result).toMatchObject({
      failure: { code: "EMAIL_OUTBOX_IN_BUILD", fix: "Run the command against the `vite dev` server. With `driver: 'log'`, check the server log. If you use a provider, check its delivery logs.", why: expect.stringContaining("Build output has no outbox."), status: 409 },
      ok: false,
    })
    expect(result).not.toMatchObject({ fix: expect.stringContaining("outbox: false") })
  })

  it("answers only to a call whose access includes the email section", async () => {
    await capture()
    expect(await call("email.outbox-list", {}, ["kv"])).toMatchObject({ failure: { code: "WHOCALLS_NOT_ALLOWED" }, ok: false })
    expect(await call("email.outbox-clear", {}, ["email"])).toMatchObject({ ok: true })
    const direct = await registry.call("email.outbox-list", {}, { app: { access, user: null }, caller: "cli" })
    expect(direct.ok).toBe(true)
  })

  it("marks clearing as destructive and the rest as safe", () => {
    expect(Object.fromEntries(registry.operations.map(operation => [operation.name, operation.kind]))).toEqual({
      "email.outbox-clear": "destructive",
      "email.outbox-list": "read",
      "email.outbox-show": "read",
      "email.preview": "read",
    })
  })
})

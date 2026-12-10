import { expect, it } from "vitest"

import { createEmail } from "../../src/client.ts"
import { cloudflareCapabilities } from "../../src/capabilities.ts"
import { cloudflareRawCapabilities } from "../../src/derived-capabilities.ts"
import cloudflare from "../../src/drivers/cloudflare.ts"
import { defineEmailConformanceSuite } from "./spec.ts"

class FakeEmailMessage {
  constructor(readonly from: string, readonly to: string, readonly raw: string) {}
}

let sent = 0
let failNext = false
const builders: unknown[] = []

const binding = {
  send: async (message: unknown) => {
    if (failNext) {
      failNext = false
      throw new Error("The binding refused the message.")
    }
    sent++
    builders.push(message)
    return { messageId: `cf-${sent}` }
  },
}

defineEmailConformanceSuite({
  capabilities: cloudflareCapabilities,
  client: definition => createEmail({ ...definition, driver: cloudflare({ binding }) }),
  delivered: () => sent,
  failure: { arm: () => { failNext = true }, code: "EMAIL_PROVIDER_FAILED", retryable: false },
  name: "cloudflare",
})

const message = { from: "team@example.com", subject: "Welcome", text: "Hello", to: "ada@example.com" }

it("sends to many recipients in one call and returns the id of the binding", async () => {
  const before = sent
  const [error, data] = await createEmail({ driver: cloudflare({ binding }) }).send({
    ...message,
    bcc: "audit@example.com",
    cc: [{ email: "grace@example.com", name: "Grace" }],
    to: ["ada@example.com", "linus@example.com"],
  })
  expect(error).toBeUndefined()
  expect(data).toEqual({ driver: "cloudflare", id: `cf-${before + 1}` })
  expect(sent).toBe(before + 1)
  expect(builders.at(-1)).toMatchObject({
    bcc: ["audit@example.com"],
    cc: [{ email: "grace@example.com", name: "Grace" }],
    from: "team@example.com",
    to: ["ada@example.com", "linus@example.com"],
  })
})

it("sends attachments as bytes", async () => {
  const client = createEmail({ driver: cloudflare({ binding }) })
  const [error] = await client.send({
    ...message,
    attachments: [{ cid: "logo", content: "hi", contentType: "image/png", disposition: "inline", filename: "logo.png" }],
  })
  expect(error).toBeUndefined()
  expect(builders.at(-1)).toMatchObject({
    attachments: [{ content: new TextEncoder().encode("hi"), contentId: "logo", disposition: "inline", filename: "logo.png", type: "image/png" }],
  })
})

it("returns a provider error when the binding returns no message id", async () => {
  const client = createEmail({ driver: cloudflare({ binding: { send: async () => undefined } }) })
  const [error] = await client.send(message)
  expect(error?.code).toBe("EMAIL_PROVIDER_FAILED")
})

it("keeps one recipient and reports it when the driver sends raw MIME", async () => {
  const client = createEmail({ driver: cloudflare({ binding, EmailMessage: FakeEmailMessage }) })
  expect(client.capabilities).toBe(cloudflareRawCapabilities)
  const [error] = await client.send({ ...message, to: ["ada@example.com", "grace@example.com"] })
  expect(error?.code).toBe("EMAIL_OPERATION_UNSUPPORTED")
})

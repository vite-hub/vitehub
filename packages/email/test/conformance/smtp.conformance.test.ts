import { afterAll, expect, it } from "vitest"

import { createEmail } from "../../src/client.ts"
import { smtpCapabilities } from "../../src/capabilities.ts"
import smtp from "../../src/drivers/smtp.ts"
import { startFakeSmtpServer } from "./smtp-server.ts"
import { defineEmailConformanceSuite } from "./spec.ts"

const server = await startFakeSmtpServer()

afterAll(() => server.close())

defineEmailConformanceSuite({
  capabilities: smtpCapabilities,
  client: definition => createEmail({ ...definition, driver: smtp({ host: "127.0.0.1", port: server.port }) }),
  delivered: server.accepted,
  failure: { arm: server.failNext, code: "EMAIL_RATE_LIMITED", retryable: true },
  name: "smtp",
})

it("does not mark a lost reply after DATA as retryable", async () => {
  const before = server.accepted()
  server.dropReplyNext()
  const [error] = await createEmail({ driver: smtp({ host: "127.0.0.1", port: server.port }) }).send({ from: "a@example.com", subject: "Hi", text: "Hi", to: "b@example.com" })

  expect(server.accepted()).toBe(before + 1)
  expect(error?.retryable).toBe(false)
})

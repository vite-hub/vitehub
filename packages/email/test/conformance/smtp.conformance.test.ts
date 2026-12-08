import { afterAll } from "vitest"

import { createEmail } from "../../src/client.ts"
import { smtpCapabilities } from "../../src/capabilities.ts"
import smtp from "../../src/drivers/smtp.ts"
import { startFakeSmtpServer } from "./smtp-server.ts"
import { defineEmailConformanceSuite } from "./spec.ts"

const server = await startFakeSmtpServer()

afterAll(() => server.close())

defineEmailConformanceSuite({
  capabilities: smtpCapabilities,
  client: () => createEmail({ driver: smtp({ host: "127.0.0.1", port: server.port }) }),
  delivered: server.accepted,
  failure: { arm: server.failNext, code: "EMAIL_RATE_LIMITED", retryable: true },
  name: "smtp",
})

import { execFile } from "node:child_process"
import { promisify } from "node:util"

import { afterAll, expect, it } from "vitest"

import { createEmail } from "../../src/client.ts"
import { smtpCapabilities } from "../../src/capabilities.ts"
import smtp from "../../src/drivers/smtp.ts"
import { startFakeSmtpServer } from "./smtp-server.ts"
import { defineEmailConformanceSuite } from "./spec.ts"

const execFileAsync = promisify(execFile)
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
  const driver = smtp({ host: "127.0.0.1", port: server.port })
  const [error] = await createEmail({ driver }).send({ from: "a@example.com", subject: "Hi", text: "Hi", to: "b@example.com" })

  expect(server.accepted()).toBe(before + 1)
  expect(error?.retryable).toBe(false)
  await driver.close?.()
})

it("reuses one TCP connection across sequential sends and reports a 421 without retrying", async () => {
  const driver = smtp({ host: "127.0.0.1", port: server.port })
  const client = createEmail({ driver })
  const connectionsBefore = server.connections()
  const acceptedBefore = server.accepted()

  for (let index = 0; index < 5; index++) {
    const [error] = await client.send({ from: "a@example.com", subject: `Msg ${index}`, text: "Hi", to: "b@example.com" })
    expect(error).toBeUndefined()
  }
  expect(server.connections()).toBe(connectionsBefore + 1)
  expect(server.accepted()).toBe(acceptedBefore + 5)

  server.failNext()
  const [limited] = await client.send({ from: "a@example.com", subject: "Limited", text: "Hi", to: "b@example.com" })
  expect(limited).toMatchObject({ code: "EMAIL_RATE_LIMITED", retryable: true })
  expect(server.accepted()).toBe(acceptedBefore + 5)
  expect(server.connections()).toBe(connectionsBefore + 1)

  const [recoveredError] = await client.send({ from: "a@example.com", subject: "Recovered", text: "Hi", to: "b@example.com" })
  expect(recoveredError).toBeUndefined()
  expect(server.accepted()).toBe(acceptedBefore + 6)
  expect(server.connections()).toBe(connectionsBefore + 2)
  await driver.close?.()
})

it("lets a short-lived Node process exit without hanging on idle pooled sockets", async () => {
  const driverUrl = new URL("../../dist/drivers/smtp.js", import.meta.url).href
  const script = `
    import smtp from ${JSON.stringify(driverUrl)}
    const driver = smtp({ host: "127.0.0.1", port: ${server.port} })
    const [error] = await driver.send({ from: "a@example.com", subject: "Exit", text: "Hi", to: "b@example.com" }, { attempt: 1, driver: "smtp", meta: {} })
    if (error) throw error
  `
  const acceptedBefore = server.accepted()
  await execFileAsync(process.execPath, ["--input-type=module", "-e", script], { timeout: 5_000 })
  expect(server.accepted()).toBe(acceptedBefore + 1)
})

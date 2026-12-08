import { describe, expect, it } from "vitest"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"

import type { EmailMessage } from "../../src/types.ts"
import type { EmailConformanceHost } from "./host.ts"

const base: EmailMessage = { from: "team@example.com", subject: "Welcome", text: "Hello", to: "ada@example.com" }

export function defineEmailConformanceSuite(host: EmailConformanceHost): void {
  const client = host.client()
  const send = (message: EmailMessage) => client.send(message)

  defineCapabilityConformance({
    capabilities: host.capabilities,
    operations: {
      idempotencyKey: () => send({ ...base, idempotencyKey: "welcome-1" }),
      metadata: () => send({ ...base, metadata: { plan: "pro" } }),
      multipleRecipients: () => send({ ...base, to: ["ada@example.com", "grace@example.com"] }),
      scheduledAt: () => send({ ...base, scheduledAt: new Date(Date.now() + 3_600_000) }),
      tags: () => send({ ...base, tags: [{ name: "kind", value: "welcome" }] }),
    },
    primitive: "EMAIL",
  })

  describe(`email conformance: ${host.name}`, () => {
    it("reports the capabilities of the driver", () => {
      expect(client.capabilities).toBe(host.capabilities)
    })

    it("sends one message and returns the driver name and a message id", async () => {
      const before = host.delivered()
      const [error, sent] = await send(base)
      expect(error).toBeUndefined()
      expect(sent?.driver).toBe(host.name)
      expect(sent?.id.trim()).not.toBe("")
      expect(host.delivered()).toBe(before + 1)
    })

    it("delivers nothing when the message uses an unsupported option", async () => {
      const unsupported = Object.entries(host.capabilities).find(([, supported]) => supported === false)?.[0]
      if (!unsupported) return
      const message: Record<string, EmailMessage> = {
        idempotencyKey: { ...base, idempotencyKey: "welcome-1" },
        metadata: { ...base, metadata: { plan: "pro" } },
        multipleRecipients: { ...base, to: ["ada@example.com", "grace@example.com"] },
        scheduledAt: { ...base, scheduledAt: new Date(Date.now() + 3_600_000) },
        tags: { ...base, tags: [{ name: "kind", value: "welcome" }] },
      }
      const before = host.delivered()
      const [error] = await send(message[unsupported]!)
      expect(error?.code).toBe("EMAIL_OPERATION_UNSUPPORTED")
      expect(error?.retryable).toBe(false)
      expect(host.delivered()).toBe(before)
    })

    it("returns EMAIL_INVALID_MESSAGE for a message without a body", async () => {
      const before = host.delivered()
      const [error] = await client.send({ from: base.from, subject: "No body", to: base.to } as EmailMessage)
      expect(error?.code).toBe("EMAIL_INVALID_MESSAGE")
      expect(error?.retryable).toBe(false)
      expect(host.delivered()).toBe(before)
    })

    it("delivers nothing when the signal is already aborted", async () => {
      const before = host.delivered()
      const [error] = await client.send(base, { signal: AbortSignal.abort() })
      expect(error?.code).toBe("EMAIL_PROVIDER_FAILED")
      expect(error?.retryable).toBe(false)
      expect(host.delivered()).toBe(before)
    })

    it("sends with a signal and a timeout", async () => {
      const [error, sent] = await client.send(base, { signal: new AbortController().signal, timeout: "30s" })
      expect(error).toBeUndefined()
      expect(sent?.driver).toBe(host.name)
    })

    it.skipIf(!host.failure)("returns a typed error with retryable for a provider failure", async () => {
      host.failure?.arm()
      const [error, sent] = await send(base)
      expect(sent).toBeUndefined()
      expect(error?.code).toBe(host.failure?.code)
      expect(error?.retryable).toBe(host.failure?.retryable)
    })
  })
}

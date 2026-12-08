import { describe, expect, it } from "vitest"

import type { EmailIdempotencyStore } from "../../src/types.ts"

import { defineCapabilityConformance } from "../../../internal/test-utils/conformance.ts"

import type { EmailMessage } from "../../src/types.ts"
import type { EmailConformanceHost } from "./host.ts"

function memoryStore(): EmailIdempotencyStore {
  const keys = new Map<string, unknown>()
  return async <T>(key: string, fn: () => Promise<T>) => {
    if (keys.has(key)) return [undefined, keys.get(key) as T]
    const value = await fn()
    keys.set(key, value)
    return [undefined, value]
  }
}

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
      delay: () => send({ ...base, delay: "1h" }),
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
        delay: { ...base, delay: "1h" },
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

    it("sends a batch and returns the created messages and the errors by index", async () => {
      const before = host.delivered()
      const { created, errors } = await client.sendBatch([base, { from: base.from, subject: "No body", to: base.to } as EmailMessage, { ...base, subject: "Second" }])
      expect(created.map(item => item.index)).toEqual([0, 2])
      expect(created.every(item => item.driver === host.name && item.id.trim() !== "")).toBe(true)
      expect(errors.map(item => [item.index, item.error.code])).toEqual([[1, "EMAIL_INVALID_MESSAGE"]])
      expect(host.delivered()).toBe(before + 2)
    })

    it("returns an empty result for an empty batch", async () => {
      expect(await client.sendBatch([])).toEqual({ created: [], errors: [] })
    })

    it("returns every message as an error when the signal is already aborted", async () => {
      const before = host.delivered()
      const { created, errors } = await client.sendBatch([base, base], { signal: AbortSignal.abort() })
      expect(created).toEqual([])
      expect(errors.map(item => [item.index, item.error.code])).toEqual([[0, "EMAIL_PROVIDER_FAILED"], [1, "EMAIL_PROVIDER_FAILED"]])
      expect(host.delivered()).toBe(before)
    })

    it.skipIf(host.capabilities.idempotencyKey)("makes idempotencyKey work with a store, and sends once for each key", async () => {
      const stored = host.client({ idempotency: memoryStore() })
      expect(stored.capabilities.idempotencyKey).toBe(true)
      const before = host.delivered()
      const [firstError, first] = await stored.send({ ...base, idempotencyKey: "welcome-store" })
      const [secondError, second] = await stored.send({ ...base, idempotencyKey: "welcome-store" })
      expect(firstError).toBeUndefined()
      expect(secondError).toBeUndefined()
      expect(second).toEqual(first)
      expect(host.delivered()).toBe(before + 1)
    })

    it.skipIf(host.capabilities.idempotencyKey || !host.failure)("frees the key after a failed send", async () => {
      const stored = host.client({ idempotency: memoryStore() })
      host.failure?.arm()
      const [error] = await stored.send({ ...base, idempotencyKey: "welcome-retry" })
      expect(error).toBeDefined()
      const before = host.delivered()
      const [retryError, sent] = await stored.send({ ...base, idempotencyKey: "welcome-retry" })
      expect(retryError).toBeUndefined()
      expect(sent?.driver).toBe(host.name)
      expect(host.delivered()).toBe(before + 1)
    })

    it("rejects a delay that is not a duration", async () => {
      const before = host.delivered()
      const [error] = await send({ ...base, delay: "soon" as "1h" })
      expect(error?.code).toBe("EMAIL_INVALID_MESSAGE")
      expect(host.delivered()).toBe(before)
    })

    it("returns EMAIL_INVALID_MESSAGE with the new name for scheduledAt", async () => {
      const legacy = { ...base, scheduledAt: new Date() }
      const [error] = await send(legacy)
      expect(error?.code).toBe("EMAIL_INVALID_MESSAGE")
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

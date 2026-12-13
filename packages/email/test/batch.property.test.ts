import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createEmail } from "../src/index.ts"
import { emailProviderError } from "../src/provider.ts"

import type { EmailDriverBatchResult } from "../src/types.ts"

it("accounts for every input once when a driver returns partial batch results (#6961)", async () => {
  const outcome = fc.constantFrom("sent", "early", "both", "rejected", "missing", "single")
  await fc.assert(fc.asyncProperty(
    fc.array(outcome, { minLength: 1, maxLength: 20 }),
    fc.integer({ min: 1, max: 5 }),
    async (outcomes, batchSize) => {
      const accepted = (id: string) => ({ at: new Date(), driver: "local", id })
      const client = createEmail({
        driver: {
          name: "local",
          batchSize,
          send: message => [undefined, accepted(message.subject)],
          sendBatch(messages, context) {
            const result: EmailDriverBatchResult = { created: [], errors: [] }
            for (const [index, message] of messages.entries()) {
              const kind = outcomes[Number(message.subject)]
              if (kind === "missing") continue
              if (kind === "rejected") {
                result.errors.push({ index, error: emailProviderError("local", "RATE_LIMIT", "Slow down", { retryable: true }) })
                continue
              }
              const sent = accepted(message.subject)
              if (kind === "early" || kind === "both") context.onSettled?.(index, [undefined, sent])
              if (kind !== "early") result.created.unshift({ index, result: sent })
            }
            return result
          },
        },
      })
      const { created, errors } = await client.sendBatch(outcomes.map((kind, index) => ({
        from: "team@example.com",
        to: "reader@example.com",
        subject: String(index),
        text: "Hello",
        ...(kind === "single" ? { idempotencyKey: String(index) } : {}),
      })))
      expect(created.map(item => [item.index, item.id])).toEqual(outcomes.flatMap((kind, index) =>
        kind === "missing" || kind === "rejected" ? [] : [[index, String(index)]]))
      expect(errors.map(({ index, error }) => [index, error.code, error.retryable])).toEqual(outcomes.flatMap((kind, index) => {
        if (kind === "missing") return [[index, "EMAIL_PROVIDER_FAILED", false]]
        if (kind === "rejected") return [[index, "EMAIL_RATE_LIMITED", true]]
        return []
      }))
    },
  ), propertyRuns())
})

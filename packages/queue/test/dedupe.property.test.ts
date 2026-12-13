import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"
import fc from "fast-check"
import { afterAll, expect, it } from "vitest"

import { duration, propertyRuns } from "../../internal/test-utils/property.ts"
import { createVercelQueueClient } from "../src/drivers/vercel.ts"
import { createTestQueueClient } from "../src/runtime/test-client.ts"

const mode = enableViteHubTestMode()

afterAll(async () => {
  await mode.reset()
  Reflect.deleteProperty(globalThis, Symbol.for("vitehub.test"))
})

it("applies the same Vercel dedupe window in test mode and on the driver (#6963)", async () => {
  const test = createTestQueueClient(mode, "audit", "vercel")
  const vercel = await createVercelQueueClient({
    driver: "vercel",
    topic: "audit",
    client: { handleCallback: () => () => {}, send: async () => ({ messageId: "sent" }) },
  })
  const retention = fc.oneof(
    duration.map(({ milliseconds }) => 60_000 + milliseconds % 86_340_000),
    fc.constantFrom(60_200, 86_400_000, 86_401_000),
  )
  await fc.assert(fc.asyncProperty(retention, fc.integer({ min: 0, max: 1001 }), async (ms, extra) => {
    await mode.reset()
    const options = { idempotencyKey: "audit", retention: `${ms}ms`, dedupeFor: `${ms + extra}ms` } as const
    const [error] = await vercel.send({}, options)
    const [testError] = await test.send({}, options)
    const limit = Math.min(86_400_000, Math.ceil(ms / 1000) * 1000)
    expect(error?.code).toBe(ms + extra > limit ? "QUEUE_DEDUPE_WINDOW_TOO_LONG" : undefined)
    expect(testError?.code).toBe(error?.code)
    expect(mode.peek("queue") !== undefined).toBe(!error)
  }), propertyRuns())
})

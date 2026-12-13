import fc from "fast-check"
import { expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createEmail, type EmailDriver } from "../src/index.ts"

it("rejects invalid batch sizes before an Email driver starts (#6962)", async () => {
  const invalidSize = fc.oneof(
    fc.integer({ max: 0 }),
    fc.double().filter(value => !Number.isInteger(value)),
    fc.constantFrom(0, -1, 0.5, Number.NaN, Infinity),
  )
  await fc.assert(fc.asyncProperty(invalidSize, async (batchSize) => {
    const driver: EmailDriver = {
      batchSize,
      name: "custom",
      initialize() { throw new Error("Unexpected initialization") },
      send() { throw new Error("Unexpected send") },
      sendBatch() { throw new Error("Unexpected batch") },
    }
    const error = { code: "EMAIL_INVALID_DRIVER", why: expect.stringContaining("batchSize") }
    expect(() => createEmail({ driver })).toThrow(expect.objectContaining(error))
    const client = createEmail({ driver: () => driver })
    await expect(client.sendBatch([{ from: "from@example.com", subject: "Hi", text: "Hello", to: "to@example.com" }])).rejects.toMatchObject(error)
  }), propertyRuns())
})

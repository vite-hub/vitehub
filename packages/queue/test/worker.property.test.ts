import fc from "fast-check"
import { expect, it } from "vitest"

import { hostileKey, propertyRuns } from "../../internal/test-utils/property.ts"
import { getCloudflareQueueName } from "../src/internal/cloudflare-resource-name.ts"
import { createQueueCloudflareWorker } from "../src/internal/runtime/cloudflare-vite.ts"

const queueName = fc.oneof(fc.constantFrom(...Object.getOwnPropertyNames(Object.prototype)), hostileKey)
  .filter(name => /^[a-z0-9][a-z0-9-]*$/i.test(name))

it("delivers plain and encoded Cloudflare queue names to the same handler (#6892)", async () => {
  await fc.assert(fc.asyncProperty(queueName, async name => {
    let calls = 0
    const worker = createQueueCloudflareWorker({
      registry: { [name]: async () => ({ default: { async run() { calls++ } } }) },
    })
    for (const queue of [name, getCloudflareQueueName(name)]) {
      await worker.queue({
        ackAll() {},
        messages: [{ ack() {}, attempts: 1, body: {}, id: "1", retry() {} }],
        queue,
        retryAll() {},
      }, {}, { waitUntil() {} })
    }
    expect(calls).toBe(2)
  }), propertyRuns())
})

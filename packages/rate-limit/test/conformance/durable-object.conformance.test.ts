import { beforeEach } from "vitest"

import { durableObjectRateLimitCapabilities } from "../../src/capabilities.ts"
import { durableObjectRateLimitDriver } from "../../src/drivers/durable-object.ts"
import { createRateLimiter } from "../../src/index.ts"
import { memoryDurableObjects } from "../fixtures/memory-durable-object.ts"
import { defineRateLimitConformanceSuite } from "./spec.ts"

const start = Date.UTC(2026, 10, 9, 12, 0, 0)
let clock = start

beforeEach(() => {
  clock = start
})

defineRateLimitConformanceSuite({
  advance: (milliseconds) => {
    clock += milliseconds
  },
  capabilities: durableObjectRateLimitCapabilities,
  counts: true,
  create: options => createRateLimiter({
    ...options,
    driver: durableObjectRateLimitDriver({ binding: memoryDurableObjects(() => clock) }),
    name: "conformance",
  }),
  name: "durable-object",
  slidingExact: true,
  windowReset: true,
})

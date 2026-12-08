import { beforeEach } from "vitest"

import { memoryRateLimitCapabilities } from "../../src/capabilities.ts"
import { memoryRateLimitDriver } from "../../src/drivers/memory.ts"
import { createRateLimiter } from "../../src/index.ts"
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
  capabilities: memoryRateLimitCapabilities,
  counts: true,
  create: options => createRateLimiter({ ...options, driver: memoryRateLimitDriver({ now: () => clock }), name: "conformance" }),
  exactCost: true,
  name: "memory",
  slidingExact: true,
  windowReset: true,
})

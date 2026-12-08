import { beforeEach } from "vitest"

import { kvRateLimitCapabilities } from "../../src/capabilities.ts"
import { kvRateLimitDriver } from "../../src/drivers/kv.ts"
import { createRateLimiter } from "../../src/index.ts"
import { defineRateLimitConformanceSuite } from "./spec.ts"

import type { RateLimitKVStorage } from "../../src/drivers/kv.ts"

const start = Date.UTC(2026, 10, 9, 12, 0, 0)
let clock = start

beforeEach(() => {
  clock = start
})

function fakeKV(): RateLimitKVStorage {
  const values = new Map<string, number>()
  return {
    async get(key) {
      return [undefined, values.get(key) ?? null]
    },
    async increment(key, { by = 1 }) {
      const value = (values.get(key) ?? 0) + by
      values.set(key, value)
      return [undefined, value]
    },
  }
}

defineRateLimitConformanceSuite({
  advance: (milliseconds) => {
    clock += milliseconds
  },
  capabilities: kvRateLimitCapabilities,
  counts: true,
  create: options => createRateLimiter({ ...options, driver: kvRateLimitDriver({ now: () => clock, storage: fakeKV() }), name: "conformance" }),
  exactCost: true,
  name: "kv",
  slidingExact: false,
  windowReset: true,
})

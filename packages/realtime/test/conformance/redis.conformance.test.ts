import { vi } from "vitest"

import { redisCapabilities } from "../../src/capabilities.ts"
import { openBusSession } from "./bus.ts"
import { defineRealtimeConformance, enableDriver } from "./spec.ts"

enableDriver("redis")

vi.setConfig({ testTimeout: 20_000 })

defineRealtimeConformance({
  name: "redis",
  capabilities: redisCapabilities,
  emptyCode: "REALTIME_ROOM_ELSEWHERE",
  maxServers: 2,
  open: openBusSession("redis", process.env.VITEHUB_TEST_REDIS_URL),
})

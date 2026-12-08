import { vi } from "vitest"

import { redisCapabilities } from "../../src/capabilities.ts"
import { openBusSession } from "./bus.ts"
import { defineRealtimeConformance } from "./spec.ts"

vi.mock("#vitehub/realtime/availability", () => ({ default: { available: true, driver: "redis" } }))

vi.setConfig({ testTimeout: 20_000 })

defineRealtimeConformance({
  name: "redis",
  capabilities: redisCapabilities,
  emptyCode: "REALTIME_ROOM_ELSEWHERE",
  maxServers: 2,
  open: openBusSession("redis"),
})

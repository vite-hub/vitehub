import { vi } from "vitest"

import { postgresCapabilities } from "../../src/capabilities.ts"
import { openBusSession } from "./bus.ts"
import { defineRealtimeConformance } from "./spec.ts"

vi.mock("#vitehub/realtime/availability", () => ({ default: { available: true, driver: "postgres" } }))

vi.setConfig({ testTimeout: 20_000 })

defineRealtimeConformance({
  name: "postgres",
  capabilities: postgresCapabilities,
  emptyCode: "REALTIME_ROOM_ELSEWHERE",
  maxServers: 2,
  open: openBusSession("postgres"),
})

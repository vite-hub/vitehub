import { vi } from "vitest"

import { memoryCapabilities } from "../../src/capabilities.ts"
import { createTestServer } from "../harness.ts"
import { conformanceDefinition, defineRealtimeConformance } from "./spec.ts"

vi.mock("#vitehub/realtime/availability", () => ({ default: { available: true, driver: "memory" } }))

defineRealtimeConformance({
  name: "memory",
  capabilities: memoryCapabilities,
  emptyCode: "REALTIME_ROOM_EMPTY",
  maxServers: 1,
  open: async () => ({
    servers: [createTestServer(conformanceDefinition)],
    call: task => task(),
    close: async () => {},
  }),
})

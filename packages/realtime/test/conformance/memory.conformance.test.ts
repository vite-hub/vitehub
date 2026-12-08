import { memoryCapabilities } from "../../src/capabilities.ts"
import { createTestServer } from "../harness.ts"
import { conformanceDefinition, defineRealtimeConformance, enableDriver } from "./spec.ts"

enableDriver("memory")

defineRealtimeConformance({
  name: "memory",
  capabilities: memoryCapabilities,
  emptyCode: "REALTIME_ROOM_EMPTY",
  maxServers: 1,
  open: async () => ({
    servers: [createTestServer(conformanceDefinition)],
    call: task => task(),
    detach: () => {},
    close: async () => {},
  }),
})

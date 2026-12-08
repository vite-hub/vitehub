import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { vi } from "vitest"

import { cloudflareCapabilities } from "../../src/capabilities.ts"
import { FakeSql, createTestServer } from "../harness.ts"
import { conformanceDefinition, defineRealtimeConformance } from "./spec.ts"

vi.mock("#vitehub/realtime/availability", () => ({ default: { available: true, driver: "cloudflare" } }))

defineRealtimeConformance({
  name: "cloudflare",
  capabilities: cloudflareCapabilities,
  emptyCode: "REALTIME_ROOM_EMPTY",
  maxServers: 1,
  open: async () => {
    const sql = new FakeSql()
    const server = createTestServer(conformanceDefinition, { durable: sql })
    const durableObjects = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: (request: Request) => {
          const inside = new Request(request.url.replace("https://vitehub.internal", "https://example.com"), request) as Request & { runtime?: unknown }
          inside.runtime = { cloudflare: { env: {}, context: { storage: { sql: sql.carrier } } } }
          return server.handler.fetch(inside)
        },
      }),
    }
    return {
      servers: [server],
      call: task => runWithActiveCloudflareEnv({ $DurableObject: durableObjects }, task),
      close: async () => {},
    }
  },
})

import { createPostgresRealtimeBus, createRedisRealtimeBus } from "../../src/bus.ts"
import { createMemoryBusNetwork, createTestServer } from "../harness.ts"
import { conformanceDefinition } from "./spec.ts"

import type { RealtimeBus } from "../../src/bus-protocol.ts"
import type { RealtimeConformanceSession } from "./host.ts"

export type ConformanceBus = "postgres" | "redis"

function createBuses(kind: ConformanceBus, count: number): RealtimeBus[] | Promise<RealtimeBus[]> {
  const url = kind === "redis" ? process.env.VITEHUB_TEST_REDIS_URL : process.env.VITEHUB_TEST_POSTGRES_URL
  if (!url) {
    const network = createMemoryBusNetwork()
    return Array.from({ length: count }, () => network.bus(kind))
  }
  const namespace = `conformance-${crypto.randomUUID()}`
  return Promise.all(Array.from({ length: count }, () => kind === "redis" ? createRedisRealtimeBus(url, { namespace }) : createPostgresRealtimeBus({ namespace, url })))
}

export function openBusSession(kind: ConformanceBus) {
  return async (count: number): Promise<RealtimeConformanceSession> => {
    const buses = await createBuses(kind, count)
    const servers = buses.map(bus => createTestServer(conformanceDefinition, { handler: { bus: () => bus } }))
    return {
      servers,
      call: task => task(),
      close: async () => {
        await Promise.allSettled(buses.map(bus => bus.close()))
      },
    }
  }
}

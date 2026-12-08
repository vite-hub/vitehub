import { localNotifiers, localRequesters } from "../../src/request.ts"
import { createPostgresRealtimeBus, createRedisRealtimeBus } from "../../src/bus.ts"
import { createMemoryBusNetwork, createTestServer } from "../harness.ts"
import { conformanceDefinition } from "./spec.ts"

import type { RealtimeBus } from "../../src/bus-protocol.ts"
import type { RealtimeConformanceSession } from "./host.ts"

export type ConformanceBus = "postgres" | "redis"

function createBuses(kind: ConformanceBus, url: string | undefined, count: number): RealtimeBus[] | Promise<RealtimeBus[]> {
  if (!url) {
    const network = createMemoryBusNetwork()
    return Array.from({ length: count }, () => network.bus(kind))
  }
  const namespace = `conformance-${crypto.randomUUID()}`
  return Promise.all(Array.from({ length: count }, () => kind === "redis" ? createRedisRealtimeBus(url, { namespace }) : createPostgresRealtimeBus({ namespace, url })))
}

export function openBusSession(kind: ConformanceBus, url: string | undefined) {
  return async (count: number): Promise<RealtimeConformanceSession> => {
    const buses = await createBuses(kind, url, count)
    const detachers: Array<() => void> = []
    const servers = buses.map((bus) => {
      const notifiers = new Set(localNotifiers())
      const requesters = new Set(localRequesters())
      const server = createTestServer(conformanceDefinition, { handler: { bus: () => bus } })
      const added = [
        ...[...localNotifiers()].filter(reference => !notifiers.has(reference)).map(reference => () => localNotifiers().delete(reference)),
        ...[...localRequesters()].filter(reference => !requesters.has(reference)).map(reference => () => localRequesters().delete(reference)),
      ]
      detachers.push(() => {
        for (const remove of added) remove()
      })
      return server
    })
    return {
      servers,
      call: task => task(),
      detach: index => detachers[index]?.(),
      close: async () => {
        await Promise.allSettled(buses.map(bus => bus.close()))
      },
    }
  }
}

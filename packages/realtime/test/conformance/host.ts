import type { RealtimeCapabilities } from "../../src/capabilities.ts"
import type { createTestServer } from "../harness.ts"

export type ConformanceServer = ReturnType<typeof createTestServer>

export interface RealtimeConformanceSession {
  servers: ConformanceServer[]
  call: <T>(task: () => Promise<T>) => Promise<T>
  detach: (index: number) => void
  close: () => Promise<void>
}

export interface RealtimeConformanceHost {
  name: string
  capabilities: RealtimeCapabilities
  emptyCode: "REALTIME_ROOM_ELSEWHERE" | "REALTIME_ROOM_EMPTY"
  maxServers: number
  open: (servers: number) => Promise<RealtimeConformanceSession>
}

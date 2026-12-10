import { isRealtimeAvailable } from "./availability.ts"
import { useRealtime } from "./room.ts"

/**
 * The Realtime handle of an Agent's `page()` Capability. ViteHub passes it to the Agent routes when the app has
 * Realtime, as `capabilities.realtime`.
 */
export interface AgentRealtime {
  available: () => boolean
  useRealtime: typeof useRealtime
}

export const agentRealtime: AgentRealtime = { available: isRealtimeAvailable, useRealtime }

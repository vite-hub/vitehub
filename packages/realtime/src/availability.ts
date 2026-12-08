import availability from "#vitehub/realtime/availability"

/**
 * Returns `true` when this build has a Realtime room driver: Durable Objects on Cloudflare, a Node server, or memory
 * on the dev server. Without one, no room opens and `room.refresh()` returns `REALTIME_UNAVAILABLE`.
 */
export function isRealtimeAvailable(): boolean {
  return availability.available
}

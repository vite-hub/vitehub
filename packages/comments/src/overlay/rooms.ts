/**
 * App overlays load Realtime on demand. Hosted tools use the frame for updates
 * and replace this module at build time.
 */
export const roomsAvailable = true

export function loadRealtime() {
  return import("@vite-hub/realtime/client")
}

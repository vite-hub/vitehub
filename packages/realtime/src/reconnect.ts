import type { WebsocketProvider } from "y-websocket"
import type { RealtimeRoomStatus } from "./client.ts"

export function onRoomStatus(provider: WebsocketProvider, listener: (status: RealtimeRoomStatus) => void): void {
  provider.on("status", ({ status }) => listener(status))
  provider.on("connection-close", () => {
    if (provider.wsconnecting) queueMicrotask(() => listener("disconnected"))
  })
}

/**
 * When a socket closes, y-websocket removes the states of the other clients but keeps their clocks in `awareness.meta`.
 * The server sends the same states with the same clocks when the socket opens again, and y-protocols drops an entry
 * whose clock is not higher. So the browser would see nobody until each client renews its state. The provider
 * detaches the handlers of a closed socket, so no late update from it can arrive after the clocks are forgotten here.
 */
export function showPeersAfterReconnect(provider: WebsocketProvider): void {
  const { awareness } = provider
  awareness.on("update", ({ removed }: { removed: number[] }, origin: unknown) => {
    if (origin !== provider) return
    for (const client of removed) {
      if (client !== awareness.clientID) awareness.meta.delete(client)
    }
  })
}

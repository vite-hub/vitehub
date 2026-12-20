import * as encoding from "lib0/encoding"
import * as awarenessProtocol from "y-protocols/awareness"

import type { WebsocketProvider } from "y-websocket"
import type { RealtimeRoomStatus } from "./client.ts"
import { messageAwareness } from "./protocol.ts"

export function onRoomStatus(provider: WebsocketProvider, listener: (status: RealtimeRoomStatus) => void): void {
  provider.on("status", ({ status }) => listener(status))
  provider.on("connection-close", () => {
    if (provider.wsconnecting) queueMicrotask(() => listener("disconnected"))
  })
}

export function sendOwnAwarenessUpdates(provider: WebsocketProvider): void {
  provider.awareness.off("update", provider._awarenessUpdateHandler)
  provider.awareness.on("update", ({ added, removed, updated }: { added: number[], removed: number[], updated: number[] }) => {
    const own = [...added, ...updated, ...removed].filter(client => client === provider.doc.clientID)
    const socket = provider.ws
    if (!own.length || !provider.wsconnected || !socket || socket.readyState !== socket.OPEN) return
    const encoder = encoding.createEncoder()
    encoding.writeVarUint(encoder, messageAwareness)
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(provider.awareness, own))
    socket.send(encoding.toUint8Array(encoder))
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

import type { WebSocketPeer } from "h3"

import type { DurableSocket, DurableSockets } from "../request.ts"
import { parseRoomKey } from "../log.ts"

export const liveSocketMs = 45_000

export function createRoomTargets(openRooms: ReadonlyMap<string, { peers: Set<WebSocketPeer> }>, peerSeen: ReadonlyMap<string, number>) {
  function durableSocketSeen(socket: DurableSocket, state: Record<string, unknown>, durable: DurableSockets, now: number): number {
    const pinged = durable.getWebSocketAutoResponseTimestamp?.(socket)?.getTime() ?? 0
    const counted = typeof state.s === "number" ? state.s : 0
    const messaged = typeof state.i === "string" ? peerSeen.get(state.i) ?? 0 : 0
    if (pinged || counted || messaged) return Math.max(pinged, counted, messaged)
    socket.serializeAttachment?.({ ...state, s: now })
    return now
  }

  type RoomTarget = { id: string, send: (frame: Uint8Array) => void, seen: () => number, close: (code: number, reason: string) => void }

  function* durablePeers(durable: DurableSockets) {
    for (const socket of durable.getWebSockets()) {
      const state = socket.deserializeAttachment()
      if (!state || typeof state !== "object" || !("i" in state) || typeof state.i !== "string" || !("t" in state) || !(state.t instanceof Set)) continue
      const topics: Set<unknown> = state.t
      yield { socket, id: state.i, topics, seen: () => durableSocketSeen(socket, { ...state }, durable, Date.now()) }
    }
  }

  function durableTargets(keys: readonly string[], durable: DurableSockets): RoomTarget[] {
    const channels = new Set(keys.map(key => `vitehub:realtime:${key}`))
    const targets: RoomTarget[] = []
    for (const { id, socket, topics, seen } of durablePeers(durable)) {
      if (![...topics].some(topic => typeof topic === "string" && channels.has(topic))) continue
      targets.push({
        id,
        send: (frame: Uint8Array) => socket.send(frame),
        seen,
        close: (code, reason) => socket.close(code, reason),
      })
    }
    return targets
  }

  function requestTargets(key: string, durable: DurableSockets | undefined): RoomTarget[] {
    if (durable) return durableTargets([key], durable)
    const room = openRooms.get(key)
    if (!room) return []
    return [...room.peers].map(peer => ({
      id: peer.id,
      send: (frame: Uint8Array) => peer.send(frame),
      seen: () => peerSeen.get(peer.id) ?? 0,
      close: (code: number, reason: string) => peer.close(code, reason),
    }))
  }

  function connectedUsers(definitionName: string, documentId: string, user: string | null | undefined, durable?: DurableSockets) {
    const users = new Set<string | null>()
    const since = Date.now() - liveSocketMs
    function collect(key: string, live: () => boolean) {
      const [definition, document, scope] = parseRoomKey(key)
      if (definition !== definitionName || document !== documentId) return
      if (typeof scope !== "string" || !(scope === "anonymous" || scope.startsWith("user:"))) return
      const id = scope === "anonymous" ? null : scope.slice("user:".length)
      if ((user === undefined || user === id) && !users.has(id) && live()) users.add(id)
    }
    if (durable) {
      const prefix = "vitehub:realtime:"
      for (const { topics, seen } of durablePeers(durable)) {
        for (const topic of topics) {
          if (typeof topic === "string" && topic.startsWith(prefix)) collect(topic.slice(prefix.length), () => seen() > since)
        }
      }
    }
    else {
      for (const [key, room] of openRooms) collect(key, () => [...room.peers].some(peer => (peerSeen.get(peer.id) ?? 0) > since))
    }
    return [...users]
  }

  return { connectedUsers, durableTargets, requestTargets }
}

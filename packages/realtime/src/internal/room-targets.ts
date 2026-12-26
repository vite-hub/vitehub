import type { WebSocketPeer } from "h3"

import type { DurableSocket, DurableSockets } from "../request.ts"
import { parseRoomKey } from "../log.ts"

export const liveSocketMs = 45_000

const channelPrefix = "vitehub:realtime:"
const roomTagPrefix = "vh:r:"
const documentTagPrefix = "vh:d:"
const maxDurableTagBytes = 256

const durableSocketTagsKey: unique symbol = Symbol.for("vitehub.realtime.durable-socket-tags")
// SAFETY: Shared across the generated Durable Object init plugin and the realtime upgrade handler.
const tagScope = globalThis as typeof globalThis & { [durableSocketTagsKey]?: WeakMap<object, string[]> }

export function pendingDurableSocketTags(): WeakMap<object, string[]> {
  tagScope[durableSocketTagsKey] ??= new WeakMap()
  return tagScope[durableSocketTagsKey]
}

function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < value.length) {
      bytes += 4
      i++
    }
    else bytes += 3
  }
  return bytes
}

function hashTag(value: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    h1 = Math.imul(h1 ^ code, 0x01000193)
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`
}

function makeDurableTag(prefix: string, value: string): string {
  const direct = `${prefix}${value}`
  if (utf8ByteLength(direct) <= maxDurableTagBytes) return direct
  return `${prefix}h:${hashTag(value)}`
}

export function durableRoomTag(key: string): string {
  return makeDurableTag(roomTagPrefix, key)
}

export function durableDocumentTag(definitionName: string, documentId: string): string {
  return makeDurableTag(documentTagPrefix, JSON.stringify([definitionName, documentId]))
}

export function durableTagsForRoom(key: string, document?: { definitionName: string, documentId: string }): string[] {
  return document
    ? [durableRoomTag(key), durableDocumentTag(document.definitionName, document.documentId)]
    : [durableRoomTag(key)]
}

interface CachedDurablePeer {
  id: string
  topics: ReadonlySet<string>
  state: Record<string, unknown>
  seenAt: number
}

function hasAnyTopic(topics: ReadonlySet<string>, channels: ReadonlySet<string>): boolean {
  for (const topic of topics) {
    if (channels.has(topic)) return true
  }
  return false
}

export function createRoomTargets(openRooms: ReadonlyMap<string, { peers: Set<WebSocketPeer> }>, peerSeen: ReadonlyMap<string, number>) {
  const peerCache = new WeakMap<DurableSocket, CachedDurablePeer>()
  let untaggedChecked = new WeakMap<DurableSockets, boolean>()

  function invalidateSocketScan() {
    untaggedChecked = new WeakMap()
  }

  function readDurablePeer(socket: DurableSocket): CachedDurablePeer | undefined {
    const cached = peerCache.get(socket)
    if (cached) return cached
    const state = socket.deserializeAttachment()
    if (!state || typeof state !== "object" || !("i" in state) || typeof state.i !== "string" || !("t" in state) || !(state.t instanceof Set)) return undefined
    const topics = new Set<string>()
    for (const topic of state.t) {
      if (typeof topic === "string") topics.add(topic)
    }
    if (topics.size === 0) return undefined
    const snapshot: Record<string, unknown> = { ...state }
    const entry: CachedDurablePeer = {
      id: state.i,
      topics,
      state: snapshot,
      seenAt: typeof snapshot.s === "number" ? snapshot.s : 0,
    }
    peerCache.set(socket, entry)
    return entry
  }

  function durableSocketSeen(socket: DurableSocket, peer: CachedDurablePeer, durable: DurableSockets, now: number): number {
    const pinged = durable.getWebSocketAutoResponseTimestamp?.(socket)?.getTime() ?? 0
    const counted = peer.seenAt
    const messaged = peerSeen.get(peer.id) ?? 0
    if (pinged || counted || messaged) return Math.max(pinged, counted, messaged)
    peer.seenAt = now
    peer.state = { ...peer.state, s: now }
    socket.serializeAttachment?.(peer.state)
    return now
  }

  function socketsForTag(durable: DurableSockets, tag: string): DurableSocket[] {
    if (typeof durable.getTags !== "function") return durable.getWebSockets()
    if (untaggedChecked.get(durable) !== false) {
      const all = durable.getWebSockets()
      if (all.length === 0) {
        untaggedChecked.set(durable, false)
        return all
      }
      const hasLegacy = all.some((socket) => {
        if (durable.getTags!(socket).some(current => current.startsWith(roomTagPrefix))) return false
        const peer = readDurablePeer(socket)
        if (!peer) return false
        for (const topic of peer.topics) {
          if (topic.startsWith(channelPrefix)) return true
        }
        return false
      })
      untaggedChecked.set(durable, hasLegacy)
      if (hasLegacy) return all
    }
    return durable.getWebSockets(tag)
  }

  type RoomTarget = { id: string, send: (frame: Uint8Array) => void, seen: () => number, close: (code: number, reason: string) => void }

  function* durablePeers(sockets: readonly DurableSocket[], durable: DurableSockets) {
    for (const socket of sockets) {
      const peer = readDurablePeer(socket)
      if (!peer) continue
      yield { socket, id: peer.id, topics: peer.topics, seen: () => durableSocketSeen(socket, peer, durable, Date.now()) }
    }
  }

  function durableTargets(keys: readonly string[], durable: DurableSockets, documentTag?: string): RoomTarget[] {
    if (keys.length === 0) return []
    const singleChannel = keys.length === 1 ? `${channelPrefix}${keys[0]}` : undefined
    const channels = singleChannel ? undefined : new Set(keys.map(key => `${channelPrefix}${key}`))
    const tag = keys.length === 1 ? durableRoomTag(keys[0]!) : documentTag
    const sockets = tag ? socketsForTag(durable, tag) : durable.getWebSockets()
    const targets: RoomTarget[] = []
    for (const { id, socket, topics, seen } of durablePeers(sockets, durable)) {
      if (singleChannel ? !topics.has(singleChannel) : !hasAnyTopic(topics, channels!)) continue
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
      const tag = user !== undefined
        ? durableRoomTag(JSON.stringify([definitionName, documentId, user === null ? "anonymous" : `user:${user}`]))
        : durableDocumentTag(definitionName, documentId)
      for (const { topics, seen } of durablePeers(socketsForTag(durable, tag), durable)) {
        for (const topic of topics) {
          if (topic.startsWith(channelPrefix)) collect(topic.slice(channelPrefix.length), () => seen() > since)
        }
      }
    }
    else {
      for (const [key, room] of openRooms) collect(key, () => [...room.peers].some(peer => (peerSeen.get(peer.id) ?? 0) > since))
    }
    return [...users]
  }

  return { connectedUsers, durableTargets, invalidateSocketScan, requestTargets }
}

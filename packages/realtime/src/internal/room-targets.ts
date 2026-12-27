import type { WebSocketPeer } from "h3"

import type { DurableSocket, DurableSockets } from "../request.ts"
import { parseRoomKey } from "../log.ts"

export const liveSocketMs = 45_000

const channelPrefix = "vitehub:realtime:"

interface IndexedDurableSocket {
  id: string
  socket: DurableSocket
  state: Record<string, unknown>
  topics: Set<string>
}

interface DurableSocketIndex {
  byChannel: Map<string, Set<IndexedDurableSocket>>
  byId: Map<string, IndexedDurableSocket>
  dirtySockets: Set<DurableSocket>
  sockets: Map<DurableSocket, IndexedDurableSocket | null>
}

export function createRoomTargets(openRooms: ReadonlyMap<string, { peers: Set<WebSocketPeer> }>, peerSeen: ReadonlyMap<string, number>) {
  const durableIndexes = new WeakMap<DurableSockets, DurableSocketIndex>()
  const activeIndexes = new Set<WeakRef<DurableSocketIndex>>()
  const roomWaiters = new Map<string, Set<() => void>>()

  function durableSocketSeen(entry: IndexedDurableSocket, durable: DurableSockets, now: number): number {
    const pinged = durable.getWebSocketAutoResponseTimestamp?.(entry.socket)?.getTime() ?? 0
    const counted = typeof entry.state.s === "number" ? entry.state.s : 0
    const messaged = peerSeen.get(entry.id) ?? 0
    if (pinged || counted || messaged) return Math.max(pinged, counted, messaged)
    entry.state = { ...entry.state, s: now }
    entry.socket.serializeAttachment?.(entry.state)
    return now
  }

  function unlinkEntry(index: DurableSocketIndex, entry: IndexedDurableSocket): void {
    if (index.byId.get(entry.id) === entry) index.byId.delete(entry.id)
    for (const topic of entry.topics) {
      const bucket = index.byChannel.get(topic)
      if (!bucket) continue
      bucket.delete(entry)
      if (bucket.size === 0) index.byChannel.delete(topic)
    }
  }

  function indexSocket(index: DurableSocketIndex, socket: DurableSocket): void {
    const previous = index.sockets.get(socket)
    if (previous) unlinkEntry(index, previous)
    const raw = socket.deserializeAttachment()
    if (!raw || typeof raw !== "object" || !("i" in raw) || typeof raw.i !== "string" || !("t" in raw) || !(raw.t instanceof Set)) {
      index.sockets.set(socket, null)
      return
    }
    const topics = new Set<string>()
    for (const topic of raw.t) {
      if (typeof topic === "string") topics.add(topic)
    }
    const entry: IndexedDurableSocket = { id: raw.i, socket, state: { ...raw }, topics }
    index.sockets.set(socket, entry)
    index.byId.set(entry.id, entry)
    for (const topic of topics) {
      let bucket = index.byChannel.get(topic)
      if (!bucket) {
        bucket = new Set()
        index.byChannel.set(topic, bucket)
      }
      bucket.add(entry)
    }
  }

  function syncDurableIndex(durable: DurableSockets): DurableSocketIndex {
    let index = durableIndexes.get(durable)
    if (!index) {
      index = { byChannel: new Map(), byId: new Map(), dirtySockets: new Set(), sockets: new Map() }
      durableIndexes.set(durable, index)
      activeIndexes.add(new WeakRef(index))
    }
    const current = durable.getWebSockets()
    if (current.length === index.sockets.size && index.dirtySockets.size === 0) {
      let unchanged = true
      for (const socket of current) {
        if (!index.sockets.has(socket)) {
          unchanged = false
          break
        }
      }
      if (unchanged) return index
    }
    const present = new Set<DurableSocket>()
    for (const socket of current) {
      present.add(socket)
      if (!index.sockets.has(socket) || index.dirtySockets.has(socket)) {
        index.dirtySockets.delete(socket)
        indexSocket(index, socket)
      }
    }
    if (index.sockets.size !== present.size) {
      for (const [socket, entry] of index.sockets) {
        if (present.has(socket)) continue
        if (entry) unlinkEntry(index, entry)
        index.sockets.delete(socket)
        index.dirtySockets.delete(socket)
      }
    }
    return index
  }

  function invalidatePeer(peerId: string): void {
    for (const ref of activeIndexes) {
      const index = ref.deref()
      if (!index) {
        activeIndexes.delete(ref)
        continue
      }
      const entry = index.byId.get(peerId)
      if (entry) index.dirtySockets.add(entry.socket)
    }
  }

  function notifyRoomChanged(key: string): void {
    const waiters = roomWaiters.get(key)
    if (!waiters) return
    roomWaiters.delete(key)
    for (const wake of waiters) wake()
  }

  function waitForRoomChange(key: string, remainingMs: number, signal?: AbortSignal): Promise<void> {
    if (remainingMs <= 0 || signal?.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
      let settled = false
      const wake = () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener("abort", wake)
        const set = roomWaiters.get(key)
        if (set) {
          set.delete(wake)
          if (set.size === 0) roomWaiters.delete(key)
        }
        resolve()
      }
      let set = roomWaiters.get(key)
      if (!set) {
        set = new Set()
        roomWaiters.set(key, set)
      }
      set.add(wake)
      const timer = setTimeout(wake, remainingMs)
      signal?.addEventListener("abort", wake, { once: true })
    })
  }

  type RoomTarget = { id: string, send: (frame: Uint8Array) => void, seen: () => number, close: (code: number, reason: string) => void }

  function toRoomTarget(entry: IndexedDurableSocket, durable: DurableSockets): RoomTarget {
    return {
      id: entry.id,
      send: (frame: Uint8Array) => entry.socket.send(frame),
      seen: () => durableSocketSeen(entry, durable, Date.now()),
      close: (code, reason) => entry.socket.close(code, reason),
    }
  }

  function durableTargets(keys: readonly string[], durable: DurableSockets): RoomTarget[] {
    const index = syncDurableIndex(durable)
    const targets: RoomTarget[] = []
    if (keys.length === 1) {
      const bucket = index.byChannel.get(`${channelPrefix}${keys[0]!}`)
      if (bucket) {
        for (const entry of bucket) targets.push(toRoomTarget(entry, durable))
      }
      return targets
    }
    const matched = new Set<IndexedDurableSocket>()
    for (const key of keys) {
      const bucket = index.byChannel.get(`${channelPrefix}${key}`)
      if (!bucket) continue
      for (const entry of bucket) {
        if (matched.has(entry)) continue
        matched.add(entry)
        targets.push(toRoomTarget(entry, durable))
      }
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
      const index = syncDurableIndex(durable)
      for (const [topic, entries] of index.byChannel) {
        if (!topic.startsWith(channelPrefix)) continue
        collect(topic.slice(channelPrefix.length), () => {
          for (const entry of entries) {
            if (durableSocketSeen(entry, durable, Date.now()) > since) return true
          }
          return false
        })
      }
    }
    else {
      for (const [key, room] of openRooms) collect(key, () => [...room.peers].some(peer => (peerSeen.get(peer.id) ?? 0) > since))
    }
    return [...users]
  }

  return { connectedUsers, durableTargets, invalidatePeer, notifyRoomChanged, requestTargets, waitForRoomChange }
}

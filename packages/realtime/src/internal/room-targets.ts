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


interface IndexedDurableSocket {
  id: string
  socket: DurableSocket
  state: Record<string, unknown>
  topics: Set<string>
}

interface DurableSocketIndex {
  byChannel: Map<string, Set<IndexedDurableSocket>>
  byDocument: Map<string, Set<string>>
  byId: Map<string, IndexedDurableSocket>
  dirtySockets: Set<DurableSocket>
  sockets: Map<DurableSocket, IndexedDurableSocket | null>
  topicDocKey: Map<string, string | null>
}

function documentIndexKey(definitionName: string, documentId: string): string {
  return `${definitionName}\0${documentId}`
}

function roomDocumentKey(roomKey: string): string | null {
  const [definition, document] = parseRoomKey(roomKey)
  return typeof definition === "string" && typeof document === "string"
    ? documentIndexKey(definition, document)
    : null
}

function addDocumentIndex(byDocument: Map<string, Set<string>>, docKey: string, entryKey: string): void {
  let bucket = byDocument.get(docKey)
  if (!bucket) {
    bucket = new Set()
    byDocument.set(docKey, bucket)
  }
  bucket.add(entryKey)
}

function removeDocumentIndex(byDocument: Map<string, Set<string>>, docKey: string, entryKey: string): void {
  const bucket = byDocument.get(docKey)
  if (!bucket) return
  bucket.delete(entryKey)
  if (bucket.size === 0) byDocument.delete(docKey)
}

export function createRoomTargets(openRooms: ReadonlyMap<string, { peers: Set<WebSocketPeer> }>, peerSeen: ReadonlyMap<string, number>) {
  const durableIndexes = new WeakMap<DurableSockets, DurableSocketIndex>()
  const activeIndexes = new Set<WeakRef<DurableSocketIndex>>()
  const roomWaiters = new Map<string, Set<() => void>>()
  const openRoomsByDocument = new Map<string, Set<string>>()
  const openRoomDocKey = new Map<string, string | null>()

  function indexOpenRoom(key: string): void {
    if (openRoomDocKey.has(key)) return
    const docKey = roomDocumentKey(key)
    openRoomDocKey.set(key, docKey)
    if (docKey !== null) addDocumentIndex(openRoomsByDocument, docKey, key)
  }

  function unindexOpenRoom(key: string): void {
    const docKey = openRoomDocKey.get(key)
    if (docKey === undefined) return
    openRoomDocKey.delete(key)
    if (docKey !== null) removeDocumentIndex(openRoomsByDocument, docKey, key)
  }

  function syncOpenRoomsIndex(): void {
    for (const key of openRoomDocKey.keys()) {
      if (!openRooms.has(key)) unindexOpenRoom(key)
    }
    for (const key of openRooms.keys()) {
      if (!openRoomDocKey.has(key)) indexOpenRoom(key)
    }
  }

  for (const key of openRooms.keys()) indexOpenRoom(key)

  const cachedPeers = new WeakMap<DurableSocket, IndexedDurableSocket>()
  let untaggedChecked = new WeakMap<DurableSockets, boolean>()

  function invalidateSocketScan() {
    untaggedChecked = new WeakMap()
  }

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
      if (bucket.size === 0) {
        index.byChannel.delete(topic)
        const docKey = index.topicDocKey.get(topic)
        if (docKey !== undefined) {
          index.topicDocKey.delete(topic)
          if (docKey !== null) removeDocumentIndex(index.byDocument, docKey, topic)
        }
      }
    }
  }

  function readDurablePeer(socket: DurableSocket) {
    const cached = cachedPeers.get(socket)
    if (cached) return cached
    const raw = socket.deserializeAttachment()
    if (!raw || typeof raw !== "object" || !("i" in raw) || typeof raw.i !== "string" || !("t" in raw) || !(raw.t instanceof Set)) return
    const topics = new Set<string>()
    for (const topic of raw.t) {
      if (typeof topic === "string") topics.add(topic)
    }
    if (!topics.size) return
    const entry = { id: raw.i, socket, state: { ...raw }, topics }
    cachedPeers.set(socket, entry)
    return entry
  }

  function indexSocket(index: DurableSocketIndex, socket: DurableSocket): void {
    const previous = index.sockets.get(socket)
    if (previous) unlinkEntry(index, previous)
    const entry = readDurablePeer(socket)
    if (!entry) {
      index.sockets.set(socket, null)
      return
    }
    const { topics } = entry
    index.sockets.set(socket, entry)
    index.byId.set(entry.id, entry)
    for (const topic of topics) {
      let bucket = index.byChannel.get(topic)
      if (!bucket) {
        bucket = new Set()
        index.byChannel.set(topic, bucket)
        if (topic.startsWith(channelPrefix)) {
          const docKey = roomDocumentKey(topic.slice(channelPrefix.length))
          index.topicDocKey.set(topic, docKey)
          if (docKey !== null) addDocumentIndex(index.byDocument, docKey, topic)
        }
      }
      bucket.add(entry)
    }
  }

  function syncDurableIndex(durable: DurableSockets): DurableSocketIndex {
    let index = durableIndexes.get(durable)
    if (!index) {
      index = { byChannel: new Map(), byDocument: new Map(), byId: new Map(), dirtySockets: new Set(), sockets: new Map(), topicDocKey: new Map() }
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
      if (entry) {
        cachedPeers.delete(entry.socket)
        index.dirtySockets.add(entry.socket)
      }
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

  function socketsForTag(durable: DurableSockets, tag: string): DurableSocket[] | undefined {
    if (typeof durable.getTags !== "function") return undefined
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
      if (hasLegacy) return undefined
    }
    return durable.getWebSockets(tag)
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

  function durableTargets(keys: readonly string[], durable: DurableSockets, documentTag?: string): RoomTarget[] {
    const tag = keys.length === 1 ? durableRoomTag(keys[0]!) : documentTag
    const sockets = tag && socketsForTag(durable, tag)
    if (sockets) {
      const channels = new Set(keys.map(key => channelPrefix + key))
      const matches: RoomTarget[] = []
      for (const socket of sockets) {
        const peer = readDurablePeer(socket)
        if (peer && [...peer.topics].some(topic => channels.has(topic))) matches.push(toRoomTarget(peer, durable))
      }
      return matches
    }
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
      const tag = user !== undefined
        ? durableRoomTag(JSON.stringify([definitionName, documentId, user === null ? "anonymous" : `user:${user}`]))
        : durableDocumentTag(definitionName, documentId)
      const sockets = socketsForTag(durable, tag)
      if (sockets) {
        for (const socket of sockets) {
          const peer = readDurablePeer(socket)
          if (!peer) continue
          for (const topic of peer.topics) {
            if (topic.startsWith(channelPrefix)) collect(topic.slice(channelPrefix.length), () => durableSocketSeen(peer, durable, Date.now()) > since)
          }
        }
        return [...users]
      }
      const index = syncDurableIndex(durable)
      const topics = index.byDocument.get(documentIndexKey(definitionName, documentId))
      if (!topics) return []
      for (const topic of topics) {
        const entries = index.byChannel.get(topic)
        if (!entries) continue
        collect(topic.slice(channelPrefix.length), () => {
          for (const entry of entries) {
            if (durableSocketSeen(entry, durable, Date.now()) > since) return true
          }
          return false
        })
      }
    }
    else {
      if (openRoomDocKey.size !== openRooms.size) syncOpenRoomsIndex()
      const keys = openRoomsByDocument.get(documentIndexKey(definitionName, documentId))
      if (!keys) return []
      for (const key of keys) {
        const room = openRooms.get(key)
        if (!room) continue
        collect(key, () => {
          for (const peer of room.peers) {
            if ((peerSeen.get(peer.id) ?? 0) > since) return true
          }
          return false
        })
      }
    }
    return [...users]
  }

  return { connectedUsers, durableTargets, indexOpenRoom, invalidatePeer, invalidateSocketScan, notifyRoomChanged, requestTargets, unindexOpenRoom, waitForRoomChange }
}

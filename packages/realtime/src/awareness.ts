import { isPlainObject } from "@vite-hub/internal/object"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import { Diagnostic } from "nostics"
import * as awarenessProtocol from "y-protocols/awareness"
import * as Y from "yjs"

import type { RealtimeIdentity } from "./presence.ts"
import { maxAwarenessClients } from "./protocol.ts"
import { realtimeErrorDiagnostics } from "./error-diagnostics.ts"

const maxRoomAwarenessBytes = 8 * 1024 * 1024

export function readAwarenessClientIds(update: Uint8Array): number[] {
  const decoder = decoding.createDecoder(update)
  const length = decoding.readVarUint(decoder)
  if (length > maxAwarenessClients) throw realtimeErrorDiagnostics.REALTIME_TOO_MANY_AWARENESS_CLIENTS({})
  const clients: number[] = []
  for (let index = 0; index < length; index++) {
    clients.push(decoding.readVarUint(decoder))
    decoding.readVarUint(decoder)
    decoding.readVarString(decoder)
  }
  return clients
}

/**
 * Records that `peer` owns `clients`. A client that another peer owns is a conflict, unless `transferable` accepts its
 * owner, such as another server instance that the client left.
 */
export function claimAwarenessClientIds<Peer extends object>(
  owners: Map<number, Peer>,
  peer: Peer,
  clients: number[],
  transferable: (owner: Peer) => boolean = () => false,
): number[] {
  for (const client of clients) {
    const owner = owners.get(client)
    if (owner && owner !== peer && !transferable(owner)) throw new AwarenessOwnershipConflict()
  }
  const ownedClients = new Set(
    [...owners].filter(([, owner]) => owner === peer).map(([client]) => client),
  )
  for (const client of clients) ownedClients.add(client)
  if (ownedClients.size > maxAwarenessClients) {
    throw realtimeErrorDiagnostics.REALTIME_TOO_MANY_AWARENESS_CLIENTS()
  }
  const claimed = clients.filter(client => !owners.has(client))
  for (const client of clients) owners.set(client, peer)
  return claimed
}

export class AwarenessOwnershipConflict extends Diagnostic {
  constructor() {
    const { code, docs, fix, why } = realtimeErrorDiagnostics.REALTIME_AWARENESS_OWNERSHIP_CONFLICT()
    super({ code, docs, fix, why }, AwarenessOwnershipConflict)
    this.name = "AwarenessOwnershipConflict"
  }
}

export function bindAwarenessIdentity(update: Uint8Array, identity: RealtimeIdentity): Uint8Array {
  return awarenessProtocol.modifyAwarenessUpdate(update, (state: unknown) => {
    if (state === null) return null
    if (!isPlainObject(state)) throw realtimeErrorDiagnostics.REALTIME_INVALID_AWARENESS()
    return { ...state, user: identity }
  })
}

export function applyRealtimeAwarenessUpdate(
  awareness: awarenessProtocol.Awareness,
  update: Uint8Array,
  origin: unknown,
  maxStateBytes = maxRoomAwarenessBytes,
): void {
  const named = new Set(readAwarenessClientIds(update))
  const current = [...named].filter(client => awareness.getStates().has(client))
  const candidateDocument = new Y.Doc()
  const candidate = new awarenessProtocol.Awareness(candidateDocument)
  candidate.setLocalState(null)
  let stateBytes: number
  try {
    if (current.length) awarenessProtocol.applyAwarenessUpdate(candidate, awarenessProtocol.encodeAwarenessUpdate(awareness, current), origin)
    awarenessProtocol.applyAwarenessUpdate(candidate, update, origin)
    const kept = [...candidate.getStates().keys()]
    const keptBytes = kept.length ? awarenessProtocol.encodeAwarenessUpdate(candidate, kept).byteLength - varUintBytes(kept.length) : 0
    const others = otherAwarenessBytes(awareness, named)
    const count = others.count + kept.length
    stateBytes = count ? varUintBytes(count) + others.bytes + keptBytes : 0
  }
  finally {
    candidate.destroy()
    candidateDocument.destroy()
  }
  if (stateBytes > maxStateBytes) throw realtimeErrorDiagnostics.REALTIME_AWARENESS_TOO_LARGE()
  awarenessProtocol.applyAwarenessUpdate(awareness, update, origin)
}

interface AwarenessEntrySize {
  bytes: number
  client: number
  clock: number | undefined
}

const awarenessEntrySizes = new WeakMap<awarenessProtocol.Awareness, WeakMap<object, AwarenessEntrySize>>()

function varUintBytes(value: number): number {
  let bytes = 1
  for (let rest = value; rest >= 128; rest = Math.floor(rest / 128)) bytes++
  return bytes
}

function otherAwarenessBytes(awareness: awarenessProtocol.Awareness, named: ReadonlySet<number>): { bytes: number, count: number } {
  const states = awareness.getStates()
  const sizes = awarenessEntrySizes.get(awareness) ?? new WeakMap<object, AwarenessEntrySize>()
  awarenessEntrySizes.set(awareness, sizes)
  let bytes = 0
  let count = 0
  for (const [client, state] of states) {
    if (named.has(client)) continue
    const clock = awareness.meta.get(client)?.clock
    const key = typeof state === "object" && state !== null ? state : undefined
    let size = key ? sizes.get(key) : undefined
    if (!size || size.client !== client || size.clock !== clock) {
      size = { bytes: awarenessProtocol.encodeAwarenessUpdate(awareness, [client]).byteLength - 1, client, clock }
      if (key) sizes.set(key, size)
    }
    bytes += size.bytes
    count++
  }
  return { bytes, count }
}

export function compactRealtimeAwareness(awareness: awarenessProtocol.Awareness): awarenessProtocol.Awareness {
  const clients = [...awareness.getStates().keys()]
  const update = clients.length ? awarenessProtocol.encodeAwarenessUpdate(awareness, clients) : undefined
  const compacted = new awarenessProtocol.Awareness(awareness.doc)
  compacted.setLocalState(null)
  if (update) awarenessProtocol.applyAwarenessUpdate(compacted, update, "compaction")
  awareness.destroy()
  return compacted
}

function dropForeignAwareness<Peer extends object>(
  update: Uint8Array,
  owners: ReadonlyMap<number, Peer>,
  peer: Peer,
  awareness: awarenessProtocol.Awareness,
  movable: (owner: Peer) => boolean,
  reclaimable?: number,
): Uint8Array {
  const decoder = decoding.createDecoder(update)
  const length = decoding.readVarUint(decoder)
  if (length > maxAwarenessClients) throw realtimeErrorDiagnostics.REALTIME_TOO_MANY_AWARENESS_CLIENTS({})
  const kept: Array<[number, number, string]> = []
  for (let index = 0; index < length; index++) {
    const client = decoding.readVarUint(decoder)
    const clock = decoding.readVarUint(decoder)
    const state = decoding.readVarString(decoder)
    const owner = owners.get(client)
    if (owner === peer || (state.trim() !== "null" && (client === reclaimable
      || ((!owner || movable(owner)) && clock > (awareness.meta.get(client)?.clock ?? -1))))) kept.push([client, clock, state])
  }
  if (kept.length === length) return update
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, kept.length)
  for (const [client, clock, state] of kept) {
    encoding.writeVarUint(encoder, client)
    encoding.writeVarUint(encoder, clock)
    encoding.writeVarString(encoder, state)
  }
  return encoding.toUint8Array(encoder)
}

/**
 * Owns peer claims and commits them only after identity binding and quota checks succeed. With several server
 * instances, an object that stands for another instance owns the clients of that instance's peers: `apply()` with
 * `remote: true` records them. Ownership handoff is explicit through `claim()`, independent of awareness clocks.
 * A null entry never transfers ownership. A local peer can take its connection-time client back from a remote
 * owner with a valid non-null update. A late `claim` from the instance that peer left cannot hide it.
 * A remote update also moves a client from one remote owner to another when its state is not null and its clock is
 * newer than the clock applied here. A late, older update from the old owner is still dropped by its clock.
 */
export function createRealtimeAwarenessOwners<Peer extends object>(options: { maxStateBytes?: number } = {}) {
  const owners = new Map<number, Peer>()
  const peerClients = new WeakMap<Peer, Set<number>>()
  const remoteOwners = new WeakSet<Peer>()
  const connectionClients = new WeakMap<Peer, number>()
  const transferable = (owner: Peer) => remoteOwners.has(owner)
  function disown(client: number, owner: Peer) {
    owners.delete(client)
    peerClients.get(owner)?.delete(client)
  }
  function matchesIdentity(awareness: awarenessProtocol.Awareness, client: number, identity?: RealtimeIdentity): boolean {
    const state = awareness.getStates().get(client)
    return !identity || !state || (isPlainObject(state.user) && state.user.id === identity.id)
  }
  function claim(awareness: awarenessProtocol.Awareness, peer: Peer, client: number, identity?: RealtimeIdentity, remote = false): boolean {
    if (!remote && !matchesIdentity(awareness, client, identity)) return false
    if (remote) remoteOwners.add(peer)
    else connectionClients.set(peer, client)
    const owner = owners.get(client)
    if (owner && owner !== peer) disown(client, owner)
    claimAwarenessClientIds(owners, peer, [client])
    const clients = peerClients.get(peer) || new Set<number>()
    clients.add(client)
    peerClients.set(peer, clients)
    return true
  }
  function apply(awareness: awarenessProtocol.Awareness, peer: Peer, input: Uint8Array, identity?: RealtimeIdentity, remote = false): { clients: number[], reclaimed?: number } {
    if (remote) remoteOwners.add(peer)
    const client = remote ? undefined : connectionClients.get(peer)
    const owner = client === undefined ? undefined : owners.get(client)
    const reclaimable = client !== undefined && owner && transferable(owner) && matchesIdentity(awareness, client, identity) ? client : undefined
    const update = dropForeignAwareness(input, owners, peer, awareness, owner => remote && transferable(owner), reclaimable)
    const clients = readAwarenessClientIds(update)
    if (!clients.length) return { clients }
    const previous = new Map(clients.flatMap(client => {
      const owner = owners.get(client)
      return owner && owner !== peer ? [[client, owner] as const] : []
    }))
    const claimed = claimAwarenessClientIds(owners, peer, clients, transferable)
    try {
      const secured = identity ? bindAwarenessIdentity(update, identity) : update
      applyRealtimeAwarenessUpdate(awareness, secured, peer, options.maxStateBytes)
      for (const [client, owner] of previous) peerClients.get(owner)?.delete(client)
      const ownedClients = peerClients.get(peer) || new Set<number>()
      for (const client of clients) ownedClients.add(client)
      peerClients.set(peer, ownedClients)
      return { clients, reclaimed: reclaimable !== undefined && previous.has(reclaimable) ? reclaimable : undefined }
    }
    catch (error) {
      for (const client of claimed) {
        if (owners.get(client) === peer) owners.delete(client)
      }
      for (const [client, owner] of previous) owners.set(client, owner)
      throw error
    }
  }
  return {
    claim,
    applyLocal(awareness: awarenessProtocol.Awareness, peer: Peer, input: Uint8Array, identity?: RealtimeIdentity) {
      return apply(awareness, peer, input, identity)
    },
    apply(awareness: awarenessProtocol.Awareness, peer: Peer, input: Uint8Array, identity?: RealtimeIdentity, remote = false): number[] {
      return apply(awareness, peer, input, identity, remote).clients
    },
    ownsLocally(client: number): boolean {
      const owner = owners.get(client)
      return !!owner && !remoteOwners.has(owner)
    },
    release(peer: Peer): number[] {
      const clients = [...peerClients.get(peer) || []]
      peerClients.delete(peer)
      connectionClients.delete(peer)
      for (const client of clients) {
        if (owners.get(client) === peer) owners.delete(client)
      }
      return clients
    },
    releaseRemote(clients: readonly number[]): void {
      for (const client of clients) {
        const owner = owners.get(client)
        if (owner && remoteOwners.has(owner)) disown(client, owner)
      }
    },
  }
}

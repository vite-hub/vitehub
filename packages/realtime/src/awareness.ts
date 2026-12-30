import { isPlainObject } from "@vite-hub/internal/object"
import * as decoding from "lib0/decoding"
import { equalityDeep } from "lib0/function"
import { Diagnostic } from "nostics"
import * as awarenessProtocol from "y-protocols/awareness"

import type { RealtimeIdentity } from "./presence.ts"
import { maxAwarenessClients } from "./protocol.ts"
import { realtimeErrorDiagnostics } from "./error-diagnostics.ts"

const maxRoomAwarenessBytes = 8 * 1024 * 1024

interface DecodedAwarenessEntry {
  client: number
  clock: number
  rawState: string
}

interface PendingAwarenessChange {
  bytes: number
  client: number
  clock: number
  state: Record<string, unknown> | null
}

interface AwarenessByteTracker {
  sizes: Map<number, number>
  totalBytes: number
  internalAdded: number[] | undefined
}

const awarenessTrackers = new WeakMap<awarenessProtocol.Awareness, AwarenessByteTracker>()

function varUintBytes(value: number): number {
  let bytes = 1
  for (let rest = value; rest >= 128; rest = Math.floor(rest / 128)) bytes++
  return bytes
}

function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4
      index++
    }
    else bytes += 3
  }
  return bytes
}

function entryEncodedBytes(client: number, clock: number, json: string): number {
  const len = utf8ByteLength(json)
  return varUintBytes(client) + varUintBytes(clock) + varUintBytes(len) + len
}

function measureEntry(awareness: awarenessProtocol.Awareness, client: number, state: unknown): number {
  const clock = awareness.meta.get(client)?.clock ?? 0
  return entryEncodedBytes(client, clock, JSON.stringify(state))
}

function syncTracker(awareness: awarenessProtocol.Awareness, tracker: AwarenessByteTracker): void {
  const states = awareness.getStates()
  if (tracker.sizes.size !== states.size) {
    tracker.sizes.clear()
    tracker.totalBytes = 0
    for (const [client, state] of states) {
      const size = measureEntry(awareness, client, state)
      tracker.sizes.set(client, size)
      tracker.totalBytes += size
    }
  }
}

function getAwarenessTracker(awareness: awarenessProtocol.Awareness): AwarenessByteTracker {
  let tracker = awarenessTrackers.get(awareness)
  if (tracker) {
    syncTracker(awareness, tracker)
    return tracker
  }
  const sizes = new Map<number, number>()
  let totalBytes = 0
  for (const [client, state] of awareness.getStates()) {
    const size = measureEntry(awareness, client, state)
    sizes.set(client, size)
    totalBytes += size
  }
  tracker = { sizes, totalBytes, internalAdded: undefined }
  awarenessTrackers.set(awareness, tracker)
  const updateClients = ({ added, updated, removed }: { added: number[], updated: number[], removed: number[] }) => {
    if (tracker!.internalAdded === added) return
    const states = awareness.getStates()
    for (const client of removed) {
      const previous = tracker!.sizes.get(client)
      if (previous !== undefined) {
        tracker!.totalBytes -= previous
        tracker!.sizes.delete(client)
      }
    }
    for (const client of added) {
      const state = states.get(client)
      if (state === undefined) continue
      const previous = tracker!.sizes.get(client) ?? 0
      const next = measureEntry(awareness, client, state)
      tracker!.totalBytes += next - previous
      tracker!.sizes.set(client, next)
    }
    for (const client of updated) {
      const state = states.get(client)
      if (state === undefined) continue
      const previous = tracker!.sizes.get(client) ?? 0
      const next = measureEntry(awareness, client, state)
      tracker!.totalBytes += next - previous
      tracker!.sizes.set(client, next)
    }
  }
  awareness.on("change", updateClients)
  awareness.on("update", ({ added, updated }: { added: number[], updated: number[] }) => {
    if (tracker!.internalAdded === added || !updated.length) return
    const states = awareness.getStates()
    for (const client of updated) {
      const state = states.get(client)
      if (state === undefined) continue
      const previous = tracker!.sizes.get(client) ?? 0
      const next = measureEntry(awareness, client, state)
      if (next !== previous) {
        tracker!.totalBytes += next - previous
        tracker!.sizes.set(client, next)
      }
    }
  })
  return tracker
}

function decodeAwarenessEntries(update: Uint8Array): DecodedAwarenessEntry[] {
  const decoder = decoding.createDecoder(update)
  const length = decoding.readVarUint(decoder)
  if (length > maxAwarenessClients) throw realtimeErrorDiagnostics.REALTIME_TOO_MANY_AWARENESS_CLIENTS({})
  const entries: DecodedAwarenessEntry[] = []
  for (let index = 0; index < length; index++) {
    entries.push({
      client: decoding.readVarUint(decoder),
      clock: decoding.readVarUint(decoder),
      rawState: decoding.readVarString(decoder),
    })
  }
  return entries
}

export function readAwarenessClientIds(update: Uint8Array): number[] {
  return decodeAwarenessEntries(update).map(entry => entry.client)
}

function claimClientIds<Peer extends object>(
  owners: Map<number, Peer>,
  peer: Peer,
  clients: readonly number[],
  transferable: (owner: Peer) => boolean,
  peerOwned?: ReadonlySet<number>,
): number[] {
  for (const client of clients) {
    const owner = owners.get(client)
    if (owner && owner !== peer && !transferable(owner)) throw new AwarenessOwnershipConflict()
  }
  if (peerOwned) {
    let added = 0
    const seen = new Set<number>()
    for (const client of clients) {
      if (!peerOwned.has(client) && !seen.has(client)) {
        seen.add(client)
        added++
      }
    }
    if (peerOwned.size + added > maxAwarenessClients) {
      throw realtimeErrorDiagnostics.REALTIME_TOO_MANY_AWARENESS_CLIENTS()
    }
  }
  else {
    const ownedClients = new Set<number>()
    for (const [client, owner] of owners) {
      if (owner === peer) ownedClients.add(client)
    }
    for (const client of clients) ownedClients.add(client)
    if (ownedClients.size > maxAwarenessClients) {
      throw realtimeErrorDiagnostics.REALTIME_TOO_MANY_AWARENESS_CLIENTS()
    }
  }
  const claimed: number[] = []
  for (const client of clients) {
    if (!owners.has(client)) claimed.push(client)
  }
  for (const client of clients) owners.set(client, peer)
  return claimed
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
  return claimClientIds(owners, peer, clients, transferable)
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

function applyDecodedAwarenessEntries(
  awareness: awarenessProtocol.Awareness,
  entries: readonly DecodedAwarenessEntry[],
  origin: unknown,
  maxStateBytes: number,
  identity?: RealtimeIdentity,
): void {
  const tracker = getAwarenessTracker(awareness)
  const states = awareness.getStates()
  const finalByClient = new Map<number, PendingAwarenessChange>()
  const decodedSteps: Array<{ client: number, clock: number, state: Record<string, unknown> | null }> = []

  for (const entry of entries) {
    const parsed: unknown = JSON.parse(entry.rawState)
    let boundState: Record<string, unknown> | null
    if (identity) {
      if (parsed === null) boundState = null
      else if (isPlainObject(parsed)) boundState = { ...parsed, user: identity }
      else throw realtimeErrorDiagnostics.REALTIME_INVALID_AWARENESS()
    }
    else {
      // SAFETY: y-protocols/awareness stores arbitrary parsed JSON values in `states` when no identity is bound.
      boundState = parsed as Record<string, unknown> | null
    }
    decodedSteps.push({ client: entry.client, clock: entry.clock, state: boundState })
    const previous = finalByClient.get(entry.client)
    const currentlyPresent = previous ? previous.state !== null : states.has(entry.client)
    const currClock = previous
      ? previous.clock
      : currentlyPresent ? (awareness.meta.get(entry.client)?.clock ?? 0) : 0
    if (currClock < entry.clock || (currClock === entry.clock && boundState === null && currentlyPresent)) {
      let appliedClock = entry.clock
      let appliedState = boundState
      if (appliedState === null && entry.client === awareness.clientID && awareness.getLocalState() != null) {
        appliedClock++
        appliedState = awareness.getLocalState()
      }
      const bytes = appliedState === null ? 0 : entryEncodedBytes(entry.client, appliedClock, JSON.stringify(appliedState))
      finalByClient.set(entry.client, { bytes, client: entry.client, clock: appliedClock, state: appliedState })
    }
  }

  let nextTotal = tracker.totalBytes
  let nextCount = tracker.sizes.size
  for (const [client, change] of finalByClient) {
    const oldBytes = tracker.sizes.get(client)
    if (oldBytes !== undefined) {
      nextTotal -= oldBytes
      nextCount--
    }
    if (change.state !== null) {
      nextTotal += change.bytes
      nextCount++
    }
  }
  const stateBytes = nextCount > 0 ? varUintBytes(nextCount) + nextTotal : 0
  if (stateBytes > maxStateBytes) throw realtimeErrorDiagnostics.REALTIME_AWARENESS_TOO_LARGE()
  if (!decodedSteps.length) return

  const timestamp = Date.now()
  const added: number[] = []
  const updated: number[] = []
  const filteredUpdated: number[] = []
  const removed: number[] = []
  const previousAdded = tracker.internalAdded
  try {
    for (const step of decodedSteps) {
      const clientMeta = awareness.meta.get(step.client)
      const prevState = states.get(step.client)
      const currClock = clientMeta === undefined ? 0 : clientMeta.clock
      if (!(currClock < step.clock || (currClock === step.clock && step.state === null && states.has(step.client)))) {
        continue
      }
      let clock = step.clock
      let state = step.state
      const oldBytes = tracker.sizes.get(step.client)
      if (oldBytes !== undefined) tracker.totalBytes -= oldBytes
      if (state === null) {
        if (step.client === awareness.clientID && awareness.getLocalState() != null) {
          clock++
          state = awareness.getLocalState()
          const bytes = entryEncodedBytes(step.client, clock, JSON.stringify(state))
          tracker.sizes.set(step.client, bytes)
          tracker.totalBytes += bytes
        }
        else {
          states.delete(step.client)
          tracker.sizes.delete(step.client)
        }
      }
      else {
        const bytes = entryEncodedBytes(step.client, clock, JSON.stringify(state))
        states.set(step.client, state)
        tracker.sizes.set(step.client, bytes)
        tracker.totalBytes += bytes
      }
      awareness.meta.set(step.client, { clock, lastUpdated: timestamp })
      if (clientMeta === undefined && state !== null) added.push(step.client)
      else if (clientMeta !== undefined && state === null) removed.push(step.client)
      else if (state !== null) {
        if (!equalityDeep(state, prevState)) filteredUpdated.push(step.client)
        updated.push(step.client)
      }
    }
    tracker.internalAdded = added
    if (added.length > 0 || filteredUpdated.length > 0 || removed.length > 0) {
      awareness.emit("change", [{ added, updated: filteredUpdated, removed }, origin])
    }
    if (added.length > 0 || updated.length > 0 || removed.length > 0) {
      awareness.emit("update", [{ added, updated, removed }, origin])
    }
  }
  finally {
    tracker.internalAdded = previousAdded
  }
}

export function applyRealtimeAwarenessUpdate(
  awareness: awarenessProtocol.Awareness,
  update: Uint8Array,
  origin: unknown,
  maxStateBytes = maxRoomAwarenessBytes,
): void {
  const entries = decodeAwarenessEntries(update)
  applyDecodedAwarenessEntries(awareness, entries, origin, maxStateBytes)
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

function filterForeignAwareness<Peer extends object>(
  entries: readonly DecodedAwarenessEntry[],
  owners: ReadonlyMap<number, Peer>,
  peer: Peer,
  awareness: awarenessProtocol.Awareness,
  movable: (owner: Peer) => boolean,
  reclaimable?: number,
): DecodedAwarenessEntry[] {
  const kept: DecodedAwarenessEntry[] = []
  for (const entry of entries) {
    const owner = owners.get(entry.client)
    if (owner === peer || (entry.rawState.trim() !== "null" && (entry.client === reclaimable
      || ((!owner || movable(owner)) && entry.clock > (awareness.meta.get(entry.client)?.clock ?? -1))))) {
      kept.push(entry)
    }
  }
  return kept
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
    let owned = peerClients.get(peer)
    if (!owned) {
      owned = new Set<number>()
      peerClients.set(peer, owned)
    }
    claimClientIds(owners, peer, [client], () => false, owned)
    owned.add(client)
    return true
  }
  function apply(awareness: awarenessProtocol.Awareness, peer: Peer, input: Uint8Array, identity?: RealtimeIdentity, remote = false): { clients: number[], reclaimed?: number } {
    if (remote) remoteOwners.add(peer)
    const client = remote ? undefined : connectionClients.get(peer)
    const owner = client === undefined ? undefined : owners.get(client)
    const reclaimable = client !== undefined && owner && transferable(owner) && matchesIdentity(awareness, client, identity) ? client : undefined
    const decoded = decodeAwarenessEntries(input)
    const kept = filterForeignAwareness(decoded, owners, peer, awareness, owner => remote && transferable(owner), reclaimable)
    if (!kept.length) return { clients: [] }
    const clients = kept.map(entry => entry.client)
    const previous = new Map<number, Peer>()
    for (const id of clients) {
      const currentOwner = owners.get(id)
      if (currentOwner && currentOwner !== peer) previous.set(id, currentOwner)
    }
    const owned = peerClients.get(peer) ?? new Set<number>()
    const claimed = claimClientIds(owners, peer, clients, transferable, owned)
    try {
      applyDecodedAwarenessEntries(awareness, kept, peer, options.maxStateBytes ?? maxRoomAwarenessBytes, identity)
      for (const [id, previousOwner] of previous) peerClients.get(previousOwner)?.delete(id)
      for (const id of clients) owned.add(id)
      peerClients.set(peer, owned)
      return { clients, reclaimed: reclaimable !== undefined && previous.has(reclaimable) ? reclaimable : undefined }
    }
    catch (error) {
      for (const id of claimed) {
        if (owners.get(id) === peer) owners.delete(id)
      }
      for (const [id, previousOwner] of previous) owners.set(id, previousOwner)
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

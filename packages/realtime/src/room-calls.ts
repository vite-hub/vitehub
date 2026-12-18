import availability from "#vitehub/realtime/availability"

import { realtimeErrorDiagnostics } from "./error-diagnostics.ts"
import { logRealtime, realtimeRoomLabel } from "./log.ts"
import { durableRoomRequest, roomsBinding } from "./request.ts"

import type { Result } from "@vite-hub/runtime"
import type { RealtimeLogFields } from "./log.ts"
import type { RealtimeDurableObjectNamespace } from "./request.ts"
import type { RealtimePerson, RealtimeRoomErrorCode } from "./types.ts"

export const internalRefreshHeader = "x-vitehub-realtime-refresh"

export type LocalRefresh = (definitionName: string, documentId: string) => Promise<boolean>
type LocalRefreshRef = WeakRef<LocalRefresh>

const localRefreshKey: unique symbol = Symbol.for("vitehub.realtime.local-refresh")
// SAFETY: This module owns the process slot shared by separately bundled handlers and callers.
const refreshScope = globalThis as typeof globalThis & { [localRefreshKey]?: Set<LocalRefreshRef> }

export function localRefreshers(): Set<LocalRefreshRef> {
  refreshScope[localRefreshKey] ??= new Set()
  return refreshScope[localRefreshKey]
}

export function refreshLogFields(definition: string, documentId: string): RealtimeLogFields {
  return { definition, room: realtimeRoomLabel(documentId, true) }
}

/**
 * Tells the open room of a document that its stored copy changed outside the room. A room without unsaved edits
 * re-seeds at once and resets its clients. A room with unsaved edits finds the change at its next save.
 */
export async function refreshRooms(definition: string, documentId: string): Promise<Result<{ reseeded: boolean }, RealtimeRoomErrorCode>> {
  const binding = roomsBinding()
  if (binding) return await refreshDurableRoom(binding, definition, documentId)
  let reseeded = false
  let reached = false
  for (const reference of localRefreshers()) {
    const refresh = reference.deref()
    if (!refresh) {
      localRefreshers().delete(reference)
      continue
    }
    reached = true
    try {
      if (await refresh(definition, documentId)) reseeded = true
    }
    catch (error) {
      logRealtime("warn", "Realtime could not refresh an open room.", { ...refreshLogFields(definition, documentId), failed: "refresh" }, error, { privateRoom: true })
      return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ cause: error, operation: "refresh" }), undefined]
    }
  }
  if (!reached && !availability.available) return [realtimeErrorDiagnostics.REALTIME_UNAVAILABLE({ reason: availability.reason }), undefined]
  return [undefined, { reseeded }]
}

async function refreshDurableRoom(binding: RealtimeDurableObjectNamespace, definition: string, documentId: string): Promise<Result<{ reseeded: boolean }, RealtimeRoomErrorCode>> {
  const fields = { ...refreshLogFields(definition, documentId), failed: "refresh" }
  try {
    const response = await durableRoomRequest(binding, definition, documentId, "document=refresh", { headers: { [internalRefreshHeader]: "1" } })
    if (!response.ok) {
      logRealtime("warn", `Realtime could not refresh an open room (HTTP ${response.status}).`, { ...fields, status: response.status })
      return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ operation: "refresh", status: response.status }), undefined]
    }
    const result: unknown = await response.json()
    return [undefined, { reseeded: result instanceof Object && "reseeded" in result && result.reseeded === true }]
  }
  catch (error) {
    logRealtime("warn", "Realtime could not refresh an open room.", fields, error, { privateRoom: true })
    return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ cause: error, operation: "refresh" }), undefined]
  }
}

function isRealtimePerson(value: unknown): value is RealtimePerson {
  return typeof value === "object" && value !== null && "clientId" in value && typeof value.clientId === "number" && "id" in value && typeof value.id === "string"
    && "name" in value && typeof value.name === "string" && "color" in value && typeof value.color === "string"
}

export type LocalPeople = (definitionName: string, documentId: string, user: string | null | undefined) => Promise<RealtimePerson[]>

const localPeopleKey: unique symbol = Symbol.for("vitehub.realtime.local-people")
// SAFETY: Each bundled handler adds its people reader to this one process slot, so a caller in another bundle reads them.
const peopleScope = globalThis as typeof globalThis & { [localPeopleKey]?: Set<WeakRef<LocalPeople>> }

export function localPeopleReaders(): Set<WeakRef<LocalPeople>> {
  peopleScope[localPeopleKey] ??= new Set()
  return peopleScope[localPeopleKey]
}

/** The people in one room, read from the awareness that the server holds. */
export async function readRoomPeople(definition: string, documentId: string, user: string | null | undefined): Promise<Result<RealtimePerson[], RealtimeRoomErrorCode>> {
  const binding = roomsBinding()
  if (binding) {
    try {
      const response = await durableRoomRequest(binding, definition, documentId, "people=1", { body: JSON.stringify(user !== undefined ? { user } : {}) })
      const reply: unknown = response.ok ? await response.json().catch(() => undefined) : undefined
      if (reply && typeof reply === "object" && "people" in reply && Array.isArray(reply.people)) return [undefined, reply.people.filter(isRealtimePerson)]
      return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ operation: "people", status: response.status }), undefined]
    }
    catch (error) {
      return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ cause: error, operation: "people" }), undefined]
    }
  }
  const people = new Map<number, RealtimePerson>()
  let reached = false
  for (const reference of localPeopleReaders()) {
    const read = reference.deref()
    if (!read) {
      localPeopleReaders().delete(reference)
      continue
    }
    reached = true
    for (const person of await read(definition, documentId, user)) people.set(person.clientId, person)
  }
  if (!reached && !availability.available) return [realtimeErrorDiagnostics.REALTIME_UNAVAILABLE({ reason: availability.reason }), undefined]
  return [undefined, [...people.values()]]
}

export type LocalConnections = (definitionName: string, documentId: string, user: string | null | undefined) => Promise<number>

const localConnectionsKey: unique symbol = Symbol.for("vitehub.realtime.local-connections")
// SAFETY: Each bundled handler adds its connection counter to this one process slot, so a caller in another bundle reads them.
const connectionsScope = globalThis as typeof globalThis & { [localConnectionsKey]?: Set<WeakRef<LocalConnections>> }

export function localConnectionCounters(): Set<WeakRef<LocalConnections>> {
  connectionsScope[localConnectionsKey] ??= new Set()
  return connectionsScope[localConnectionsKey]
}

/** How many WebSockets are open to one room on this server, notice-only clients included. */
export async function countRoomConnections(definition: string, documentId: string, user: string | null | undefined): Promise<Result<number, RealtimeRoomErrorCode>> {
  const binding = roomsBinding()
  if (binding) {
    try {
      const response = await durableRoomRequest(binding, definition, documentId, "connections=1", { body: JSON.stringify(user !== undefined ? { user } : {}) })
      const reply: unknown = response.ok ? await response.json().catch(() => undefined) : undefined
      if (reply && typeof reply === "object" && "connections" in reply && typeof reply.connections === "number") return [undefined, reply.connections]
      return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ operation: "connections", status: response.status }), undefined]
    }
    catch (error) {
      return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ cause: error, operation: "connections" }), undefined]
    }
  }
  let connections = 0
  let reached = false
  for (const reference of localConnectionCounters()) {
    const count = reference.deref()
    if (!count) {
      localConnectionCounters().delete(reference)
      continue
    }
    reached = true
    connections += await count(definition, documentId, user)
  }
  if (!reached && !availability.available) return [realtimeErrorDiagnostics.REALTIME_UNAVAILABLE({ reason: availability.reason }), undefined]
  return [undefined, connections]
}

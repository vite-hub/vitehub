import availability from "#vitehub/realtime/availability"

import { realtimeErrorDiagnostics } from "./error-diagnostics.ts"
import { logRealtime, realtimeRoomLabel } from "./log.ts"
import { durableRoomRequest, roomsBinding } from "./request.ts"

import type { Result } from "@vite-hub/runtime"
import type { RealtimeLogFields } from "./log.ts"
import type { RealtimeDurableObjectNamespace, RealtimeNoticeTarget } from "./request.ts"
import type { RealtimePerson, RealtimeRoomErrorCode } from "./types.ts"

export const internalRefreshHeader = "x-vitehub-realtime-refresh"

export type LocalRefresh = (definitionName: string, documentId: string) => Promise<boolean>
export type LocalPeople = (definitionName: string, documentId: string, user: string | null | undefined) => Promise<RealtimePerson[]>
export type LocalConnections = (definitionName: string, documentId: string, user: string | null | undefined) => Promise<number>
export type LocalClose = (definitionName: string, documentId: string, user: RealtimeNoticeTarget) => Promise<number>

const localRefreshKey: unique symbol = Symbol.for("vitehub.realtime.local-refresh")
const localPeopleKey: unique symbol = Symbol.for("vitehub.realtime.local-people")
const localConnectionsKey: unique symbol = Symbol.for("vitehub.realtime.local-connections")
const localCloseKey: unique symbol = Symbol.for("vitehub.realtime.local-close")

interface LocalRegistries {
  [localRefreshKey]?: Set<WeakRef<LocalRefresh>>
  [localPeopleKey]?: Set<WeakRef<LocalPeople>>
  [localConnectionsKey]?: Set<WeakRef<LocalConnections>>
  [localCloseKey]?: Set<WeakRef<LocalClose>>
}

// SAFETY: This module owns these process slots shared across separately bundled handlers and callers.
const localScope = globalThis as typeof globalThis & LocalRegistries

export const localRefreshers = (): Set<WeakRef<LocalRefresh>> => (localScope[localRefreshKey] ??= new Set())
export const localPeopleReaders = (): Set<WeakRef<LocalPeople>> => (localScope[localPeopleKey] ??= new Set())
export const localConnectionCounters = (): Set<WeakRef<LocalConnections>> => (localScope[localConnectionsKey] ??= new Set())
export const localClosers = (): Set<WeakRef<LocalClose>> => (localScope[localCloseKey] ??= new Set())

export function refreshLogFields(definition: string, documentId: string): RealtimeLogFields {
  return { definition, room: realtimeRoomLabel(documentId, true) }
}

async function callLocalHandlers<THandler extends WeakKey, TResult>(
  registry: Set<WeakRef<THandler>>,
  visit: (handler: THandler) => Promise<void>,
  finish: () => TResult,
): Promise<Result<TResult, RealtimeRoomErrorCode>> {
  let reached = false
  for (const reference of registry) {
    const handler = reference.deref()
    if (!handler) {
      registry.delete(reference)
      continue
    }
    reached = true
    await visit(handler)
  }
  if (!reached && !availability.available) return [realtimeErrorDiagnostics.REALTIME_UNAVAILABLE({ reason: availability.reason }), undefined]
  return [undefined, finish()]
}

async function callDurableRoom<TResult>(
  binding: RealtimeDurableObjectNamespace,
  definition: string,
  documentId: string,
  operation: "people" | "connections" | "close",
  user: unknown,
  parse: (reply: object) => TResult | undefined,
): Promise<Result<TResult, RealtimeRoomErrorCode>> {
  try {
    const response = await durableRoomRequest(binding, definition, documentId, `${operation}=1`, { body: JSON.stringify(user !== undefined ? { user } : {}) })
    const reply: unknown = response.ok ? await response.json().catch(() => undefined) : undefined
    const parsed = reply && typeof reply === "object" ? parse(reply) : undefined
    if (parsed !== undefined) return [undefined, parsed]
    return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ operation, status: response.status }), undefined]
  }
  catch (error) {
    return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ cause: error, operation }), undefined]
  }
}

/**
 * Tells the open room of a document that its stored copy changed outside the room. A room without unsaved edits
 * re-seeds at once and resets its clients. A room with unsaved edits finds the change at its next save.
 */
export async function refreshRooms(definition: string, documentId: string): Promise<Result<{ reseeded: boolean }, RealtimeRoomErrorCode>> {
  const binding = roomsBinding()
  if (binding) return await refreshDurableRoom(binding, definition, documentId)
  let reseeded = false
  try {
    return await callLocalHandlers(localRefreshers(), async (refresh) => {
      if (await refresh(definition, documentId)) reseeded = true
    }, () => ({ reseeded }))
  }
  catch (error) {
    logRealtime("warn", "Realtime could not refresh an open room.", { ...refreshLogFields(definition, documentId), failed: "refresh" }, error, { privateRoom: true })
    return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ cause: error, operation: "refresh" }), undefined]
  }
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

/** The people in one room, read from the awareness that the server holds. */
export async function readRoomPeople(definition: string, documentId: string, user: string | null | undefined): Promise<Result<RealtimePerson[], RealtimeRoomErrorCode>> {
  const binding = roomsBinding()
  if (binding) {
    return callDurableRoom(binding, definition, documentId, "people", user, reply => "people" in reply && Array.isArray(reply.people) ? reply.people.filter(isRealtimePerson) : undefined)
  }
  const people = new Map<number, RealtimePerson>()
  return callLocalHandlers(localPeopleReaders(), async (read) => {
    for (const person of await read(definition, documentId, user)) people.set(person.clientId, person)
  }, () => [...people.values()])
}

/** How many WebSockets are open to one room on this server, notice-only clients included. */
export async function countRoomConnections(definition: string, documentId: string, user: string | null | undefined): Promise<Result<number, RealtimeRoomErrorCode>> {
  const binding = roomsBinding()
  if (binding) {
    return callDurableRoom(binding, definition, documentId, "connections", user, reply => "connections" in reply && typeof reply.connections === "number" ? reply.connections : undefined)
  }
  let connections = 0
  return callLocalHandlers(localConnectionCounters(), async (count) => {
    connections += await count(definition, documentId, user)
  }, () => connections)
}

/** Closes the WebSockets open to one room, or to the listed user rooms, on this server. */
export async function closeRoomSockets(definition: string, documentId: string, user: RealtimeNoticeTarget): Promise<Result<{ closed: number }, RealtimeRoomErrorCode>> {
  const binding = roomsBinding()
  if (binding) {
    return callDurableRoom(binding, definition, documentId, "close", user, reply => "closed" in reply && typeof reply.closed === "number" ? { closed: reply.closed } : undefined)
  }
  let closed = 0
  return callLocalHandlers(localClosers(), async (close) => {
    closed += await close(definition, documentId, user)
  }, () => ({ closed }))
}

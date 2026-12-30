import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env-lookup"
import runtime from "#vitehub/realtime/availability"

import { realtimeErrorDiagnostics } from "./error-diagnostics.ts"

import type { Result } from "@vite-hub/runtime"
import type { RealtimeRoomErrorCode, RealtimeRoomRequestErrorCode } from "./types.ts"

export const routePrefix = "/_vitehub/realtime/"
/** Marks the request that `room.request()` sends to a Durable Object. The Worker strips it from client requests. */
export const internalRequestHeader = "x-vitehub-realtime-request"
/** The origin of every room call that a server sends to the Durable Object. A client request keeps the app's public URL. */
export const internalRoomOrigin = "https://vitehub.internal"
export const defaultRequestTimeout = 30_000
export const defaultRequestWait = 5_000
/**
 * The one Durable Object instance that holds every room. Nitro's Cloudflare entry hands each WebSocket upgrade
 * to this instance before the application runs, so saves, checkpoints, and refreshes must reach it too: a Durable
 * Object per room would have no peers and never match a room's state.
 */
export const durableRoomsInstance = "server"

/** The `$DurableObject` namespace binding that holds Realtime rooms on Cloudflare. */
export interface RealtimeDurableObjectNamespace {
  get(id: unknown): { fetch(request: Request): Promise<Response> }
  idFromName(name: string): unknown
}

/**
 * Accepts the namespace that holds Realtime rooms, and nothing that only inherits `get` and `idFromName` from an
 * arbitrary prototype. Workerd's binding owns no methods: they belong to its `DurableObjectNamespace` class prototype,
 * and Workers have no global `DurableObjectNamespace` to compare with. Any other namespace, such as a test double,
 * must own both methods.
 */
export function isRealtimeDurableObjectNamespace(value: unknown): value is RealtimeDurableObjectNamespace {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const methods = (target: object) => ["get", "idFromName"].map(name => Object.getOwnPropertyDescriptor(target, name))
  const callable = (method: PropertyDescriptor | undefined) => !!method && !method.get && typeof method.value === "function"
    && Function.prototype.toString.call(method.value) !== "function () { [native code] }"
  try {
    const own = methods(value)
    if (own.every(callable)) return true
    const prototype: unknown = Object.getPrototypeOf(value)
    if (own.some(Boolean) || prototype === null || typeof prototype !== "object" || Object.getPrototypeOf(prototype) !== Object.prototype) return false
    return Object.prototype.toString.call(value) === "[object DurableObjectNamespace]" && methods(prototype).every(callable)
  }
  catch { return false }
}


/** The `$DurableObject` binding of the running Worker. Nitro's Cloudflare entry stores each request's bindings in `globalThis.__env__`. */
export function workerDurableObjects(): RealtimeDurableObjectNamespace | undefined {
  try {
    const env = getActiveCloudflareEnv()
    const binding: unknown = env && Object.hasOwn(env, "$DurableObject") ? env["$DurableObject"] : undefined
    return isRealtimeDurableObjectNamespace(binding) ? binding : undefined
  }
  catch {
    return undefined
  }
}


/** `[error, answer]` of `room.request()`. */
export type RealtimeRoomRequestResult = Result<unknown, RealtimeRoomRequestErrorCode>

type RoomAnswerErrorCode = Exclude<RealtimeRoomRequestErrorCode, "RUNTIME_DURATION_INVALID">

export interface LocalRequestOptions {
  timeout: number
  wait: number
  signal?: AbortSignal
  user?: string | null
}
type LocalRequest = (definitionName: string, documentId: string, body: unknown, options: LocalRequestOptions) => Promise<RealtimeRoomRequestResult>

const localRequestKey: unique symbol = Symbol.for("vitehub.realtime.local-request")
// SAFETY: This module owns the process slot shared by separately bundled handlers and callers.
const requestScope = globalThis as typeof globalThis & { [localRequestKey]?: Set<WeakRef<LocalRequest>> }

export function localRequesters(): Set<WeakRef<LocalRequest>> {
  requestScope[localRequestKey] ??= new Set()
  return requestScope[localRequestKey]
}

type RoomRequestErrorParams = { count?: number, definition?: string, reason?: string, timeout?: number }

const roomRequestErrorParams = new WeakMap<object, RoomRequestErrorParams>()

export function roomRequestError(code: RoomAnswerErrorCode, params: RoomRequestErrorParams = {}): RealtimeRoomRequestResult {
  const result = createRoomRequestError(code, params)
  if (result[0]) roomRequestErrorParams.set(result[0], params)
  return result
}

function createRoomRequestError(code: RoomAnswerErrorCode, params: RoomRequestErrorParams): RealtimeRoomRequestResult {
  switch (code) {
    case "REALTIME_ROOM_ABORTED": return [realtimeErrorDiagnostics.REALTIME_ROOM_ABORTED(), undefined]
    case "REALTIME_ROOM_CROWDED": return [realtimeErrorDiagnostics.REALTIME_ROOM_CROWDED({ count: params.count ?? 2 }), undefined]
    case "REALTIME_ROOM_ELSEWHERE": return [realtimeErrorDiagnostics.REALTIME_ROOM_ELSEWHERE(), undefined]
    case "REALTIME_ROOM_EMPTY": return [realtimeErrorDiagnostics.REALTIME_ROOM_EMPTY(), undefined]
    case "REALTIME_ROOM_REFUSED": return [realtimeErrorDiagnostics.REALTIME_ROOM_REFUSED({ reason: params.reason ?? "no reason given." }), undefined]
    case "REALTIME_ROOM_REQUESTS_OFF": return [realtimeErrorDiagnostics.REALTIME_ROOM_REQUESTS_OFF({ definition: params.definition ?? "" }), undefined]
    case "REALTIME_ROOM_TIMEOUT": return [realtimeErrorDiagnostics.REALTIME_ROOM_TIMEOUT({ timeout: params.timeout ?? defaultRequestTimeout }), undefined]
  }
}

const roomRequestErrorCodes: ReadonlySet<string> = new Set<RoomAnswerErrorCode>([
  "REALTIME_ROOM_ABORTED",
  "REALTIME_ROOM_CROWDED",
  "REALTIME_ROOM_ELSEWHERE",
  "REALTIME_ROOM_EMPTY",
  "REALTIME_ROOM_REFUSED",
  "REALTIME_ROOM_REQUESTS_OFF",
  "REALTIME_ROOM_TIMEOUT",
])

function isRoomRequestErrorCode(value: unknown): value is RoomAnswerErrorCode {
  return typeof value === "string" && roomRequestErrorCodes.has(value)
}

type DurableRequestReply = { ok: true, body: unknown } | { ok: false, code: RealtimeRoomRequestErrorCode, params: RoomRequestErrorParams }

export function toDurableRequestReply(result: RealtimeRoomRequestResult): DurableRequestReply {
  const [error, body] = result
  return error ? { ok: false, code: error.code, params: roomRequestErrorParams.get(error) ?? {} } : { ok: true, body }
}

/** The part of a Durable Object's state that lists its sockets. They outlive hibernation, unlike the rooms in memory. */
export interface DurableSockets {
  getWebSockets(tag?: string): DurableSocket[]
  /** The tags passed to `acceptWebSocket(ws, tags)` when this socket joined, if the runtime exposes them. */
  getTags?(socket: DurableSocket): string[]
  /** When the runtime last answered the socket's keepalive ping without waking the Durable Object, or `null`. */
  getWebSocketAutoResponseTimestamp?(socket: DurableSocket): Date | null
}

export interface DurableSocket {
  deserializeAttachment(): unknown
  serializeAttachment?(value: unknown): void
  send(data: Uint8Array): void
  close(code: number, reason: string): void
}

export function isDurableSockets(value: unknown): value is DurableSockets {
  return typeof value === "object" && value !== null && "getWebSockets" in value && typeof value.getWebSockets === "function"
}

/** The rooms that a server call reaches: on Cloudflare the Durable Object that holds them, else the rooms of this process. */
export function roomsBinding(): RealtimeDurableObjectNamespace | undefined {
  const binding: unknown = runtime.available ? runtime.durableObjects?.() : undefined
  return isRealtimeDurableObjectNamespace(binding) ? binding : workerDurableObjects()
}

export async function requestRooms(definition: string, documentId: string, body: unknown, local: LocalRequestOptions): Promise<RealtimeRoomRequestResult> {
  if (local.signal?.aborted) return roomRequestError("REALTIME_ROOM_ABORTED")
  const binding = roomsBinding()
  if (binding) return await requestDurableRoom(binding, definition, documentId, body, local)
  for (const reference of [...localRequesters()].reverse()) {
    const request = reference.deref()
    if (!request) {
      localRequesters().delete(reference)
      continue
    }
    return await request(definition, documentId, body, local)
  }
  return roomRequestError("REALTIME_ROOM_EMPTY")
}

/** One person, `null` for the anonymous room, or a list of them for a Definition with `scope: "user"`. */
export type RealtimeNoticeTarget = string | null | undefined | readonly (string | null)[]

export type LocalNotify = (definitionName: string, documentId: string, body: unknown, user: RealtimeNoticeTarget) => Promise<number>

const localNotifyKey: unique symbol = Symbol.for("vitehub.realtime.local-notify")
// SAFETY: localNotifyKey stores the process-wide LocalNotify weak reference set on globalThis.
const notifyScope = globalThis as typeof globalThis & { [localNotifyKey]?: Set<WeakRef<LocalNotify>> }

export function localNotifiers(): Set<WeakRef<LocalNotify>> {
  notifyScope[localNotifyKey] ??= new Set()
  return notifyScope[localNotifyKey]
}

export function durableRoomRequest(binding: RealtimeDurableObjectNamespace, definition: string, documentId: string, query: string, init: RequestInit): Promise<Response> {
  const room = documentId.split("/").map(encodeURIComponent).join("/")
  return binding.get(binding.idFromName(durableRoomsInstance)).fetch(new Request(
    `${internalRoomOrigin}${runtime.routeBase ?? ""}${routePrefix}${encodeURIComponent(definition)}/${room}?${query}`,
    { method: "POST", ...init, headers: { [internalRequestHeader]: "1", "content-type": "application/json", ...init.headers } },
  ))
}

/**
 * Tells a room call that a server sent from a client request that names the internal headers. Nitro's Cloudflare
 * entry hands each WebSocket upgrade to the Durable Object before the app can strip those headers, so a client can
 * send them. A client cannot send a request without `Upgrade` there, and its URL keeps the app's public origin.
 */
export function isInternalRoomCall(request: Request): boolean {
  return !request.headers.has("upgrade") && new URL(request.url).origin === internalRoomOrigin
}

export async function notifyRooms(definition: string, documentId: string, body: unknown, user: RealtimeNoticeTarget): Promise<Result<{ delivered: number }, RealtimeRoomErrorCode>> {
  const binding = roomsBinding()
  if (binding) {
    let response: Response
    try {
      response = await durableRoomRequest(binding, definition, documentId, "notice=1", { body: JSON.stringify({ body, ...(user !== undefined ? { user } : {}) }) })
    }
    catch (error) {
      return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ cause: error, operation: "notify" }), undefined]
    }
    const reply: unknown = response.ok ? await response.json().catch(() => undefined) : undefined
    if (reply && typeof reply === "object" && "delivered" in reply && typeof reply.delivered === "number") return [undefined, { delivered: reply.delivered }]
    return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ operation: "notify", status: response.status }), undefined]
  }
  let delivered = 0
  let reached = false
  for (const reference of localNotifiers()) {
    const notify = reference.deref()
    if (!notify) {
      localNotifiers().delete(reference)
      continue
    }
    reached = true
    try {
      delivered += await notify(definition, documentId, body, user)
    }
    catch (error) {
      return [realtimeErrorDiagnostics.REALTIME_ROOM_UNREACHABLE({ cause: error, operation: "notify" }), undefined]
    }
  }
  if (!reached && !runtime.available) return [realtimeErrorDiagnostics.REALTIME_UNAVAILABLE({ reason: runtime.reason }), undefined]
  return [undefined, { delivered }]
}

async function requestDurableRoom(binding: RealtimeDurableObjectNamespace, definition: string, documentId: string, body: unknown, options: LocalRequestOptions): Promise<RealtimeRoomRequestResult> {
  let response: Response
  try {
    response = await durableRoomRequest(binding, definition, documentId, "request=1", {
      body: JSON.stringify({ body, timeout: options.timeout, wait: options.wait, ...(options.user !== undefined ? { user: options.user } : {}) }),
      ...(options.signal ? { signal: options.signal } : {}),
    })
  }
  catch {
    return roomRequestError(options.signal?.aborted ? "REALTIME_ROOM_ABORTED" : "REALTIME_ROOM_EMPTY")
  }
  const reply: unknown = response.ok ? await response.json().catch(() => undefined) : undefined
  if (reply && typeof reply === "object" && "ok" in reply) {
    if (reply.ok === true) return [undefined, "body" in reply ? reply.body : undefined]
    if ("code" in reply && isRoomRequestErrorCode(reply.code)) {
      const params = "params" in reply && reply.params && typeof reply.params === "object" ? reply.params as RoomRequestErrorParams : {}
      return roomRequestError(reply.code, params)
    }
  }
  return roomRequestError("REALTIME_ROOM_REFUSED", { reason: `the Durable Object answered HTTP ${response.status}.` })
}



import { unavailableCapabilities } from "@vite-hub/runtime/capabilities"
import { parseDuration } from "@vite-hub/runtime/duration"
import { toResultError } from "@vite-hub/runtime"
import { runtimeErrorDiagnostics } from "@vite-hub/runtime/internal/error-diagnostics"
import runtime from "#vitehub/realtime/availability"

import { cloudflareCapabilities, memoryCapabilities, postgresCapabilities, redisCapabilities } from "./capabilities.ts"
import { closeRoomSockets, countRoomConnections, readConnectedUsers, readRoomPeople, refreshRooms } from "./room-calls.ts"
import { defaultRequestTimeout, defaultRequestWait, notifyRooms, requestRooms, roomsBinding } from "./request.ts"

import type { Result } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime/duration"
import type { RealtimeCapabilities } from "./capabilities.ts"
import type { RealtimeBody, RealtimePerson, RealtimeRoomErrorCode, RealtimeRoomRequestErrorCode, RealtimeSchema, RealtimeSchemaOf } from "./types.ts"

export interface RealtimeRoomOptions {
  /**
   * The person whose room this is, for a Definition with `scope: "user"`: their Auth user id, or `null` for the shared
   * anonymous scope. Required there; ignored elsewhere.
   */
  user?: string | null
}

export interface RealtimeRoomNotifyOptions {
  /**
   * Sends one notice to the room of each person in the list, for a Definition with `scope: "user"`, in place of the
   * `user` of `room(id, { user })`. Use it to reach many people with one call.
   */
  users?: readonly (string | null)[]
}

export interface RealtimeRoomRequestOptions {
  /** How long to wait for the browser's answer. Default `"30s"`. */
  timeout?: Duration
  /** How long to wait for a browser to join or rejoin the room before the request fails. Default `"5s"`. */
  wait?: Duration
  /** Stops the request, such as when the caller's run is cancelled. */
  signal?: AbortSignal
}

/**
 * One room of a Realtime Definition, from `useRealtime(name).room(id)`. Each method returns `[error, data]`. The
 * `schema` of the Definition types the bodies.
 */
export interface RealtimeServerRoom<TSchema extends RealtimeSchema = RealtimeSchema> {
  readonly id: string
  /**
   * Sends `body` to every browser in the room, and does not wait for an answer. Browsers read it with
   * `room.onNotice()` from `@vite-hub/realtime/client`. A room with no browser drops it. `delivered` counts the
   * browsers that this server reached. With Redis or Postgres the notice also reaches the other instances, which
   * `delivered` does not count. The body must fit in JSON.
   */
  notify(body: RealtimeBody<TSchema, "notice">, options?: RealtimeRoomNotifyOptions): Promise<Result<{ delivered: number }, RealtimeRoomErrorCode>>
  /**
   * Asks the one browser in the room of a presence Definition with `requests: true`, and resolves its answer. The
   * browser answers with `room.onRequest()`. A room with no browser waits `wait` for one to join.
   * `capabilities.crossInstanceRequests` tells whether a browser on another instance can answer.
   */
  request(body: RealtimeBody<TSchema, "request">, options?: RealtimeRoomRequestOptions): Promise<Result<RealtimeBody<TSchema, "answer">, RealtimeRoomRequestErrorCode>>
  /**
   * Tells the open room of a document that its stored copy changed outside the room, such as a save by an Agent. A
   * room without unsaved edits re-seeds at once. `reseeded` tells whether one did.
   */
  refresh(): Promise<Result<{ reseeded: boolean }, RealtimeRoomErrorCode>>
  /** The people in the room, from the awareness that the server holds. */
  people(): Promise<Result<RealtimePerson[], RealtimeRoomErrorCode>>
  /**
   * How many WebSockets are open to the room now, notice-only clients included. A socket counts only if it sent a
   * keepalive ping or a message in the last 45 seconds. On Cloudflare it counts the sockets that stayed open while the
   * Durable Object hibernated. With Redis or Postgres it counts this instance only.
   */
  connections(): Promise<Result<number, RealtimeRoomErrorCode>>
  /** Distinct live user scopes on this server, including null for anonymous sockets. */
  connectedUsers(): Promise<Result<(string | null)[], RealtimeRoomErrorCode>>
  /**
   * Closes every WebSocket open to the room, such as when the person's access ended, with close code 4401. The
   * client may connect again, and its definition decides again whether to let it in. `options.users` closes the room
   * of each person in the list, for a Definition with `scope: "user"`. On such a Definition, a room without a `user` and
   * without `options.users` closes nothing. With Redis or Postgres it closes the sockets of this instance only.
   */
  close(options?: RealtimeRoomNotifyOptions): Promise<Result<{ closed: number }, RealtimeRoomErrorCode>>
}

/** The server handle of one Realtime Definition, from `useRealtime(name)`. */
export interface RealtimeHandle<TSchema extends RealtimeSchema = RealtimeSchema> {
  readonly name: string
  /** What the room driver of this build can do, with a reason for each `false` flag. */
  readonly capabilities: RealtimeCapabilities
  room(id: string, options?: RealtimeRoomOptions): RealtimeServerRoom<TSchema>
}

function activeCapabilities(): RealtimeCapabilities {
  if (!runtime.available) {
    return unavailableCapabilities({ crossInstanceNotices: false, crossInstanceRequests: false, noticeReplay: false, people: false, request: false }, runtime.reason)
  }
  const driver = runtime.driver
  if (driver === "cloudflare" || (!driver && roomsBinding())) return cloudflareCapabilities
  if (driver === "redis") return redisCapabilities
  if (driver === "postgres") return postgresCapabilities
  return memoryCapabilities
}

function readRequestTimes(request: { timeout?: Duration, wait?: Duration }): Result<{ timeout: number, wait: number }, "RUNTIME_DURATION_INVALID"> {
  try {
    return [undefined, {
      timeout: request.timeout === undefined ? defaultRequestTimeout : parseDuration(request.timeout, "timeout"),
      wait: request.wait === undefined ? defaultRequestWait : parseDuration(request.wait, "wait"),
    }]
  }
  catch (error) {
    if (runtimeErrorDiagnostics.RUNTIME_DURATION_INVALID.is(error)) return [toResultError(error), undefined]
    throw error
  }
}

/**
 * The server handle of the Realtime Definition `name`. `room(id)` reaches one room: send it a notice, ask its browser,
 * refresh its document, or read who is in it. The same calls work on Cloudflare, Node with Redis or Postgres, and
 * memory.
 *
 * ```ts
 * const room = useRealtime("tabs").room(tabId, { user })
 * const [error, answer] = await room.request({ want: "title" }, { timeout: "30s" })
 * ```
 */
export function useRealtime<TName extends string>(name: TName): RealtimeHandle<RealtimeSchemaOf<TName>>
export function useRealtime(name: string): RealtimeHandle {
  return {
    name,
    get capabilities() {
      return activeCapabilities()
    },
    room(id, options = {}) {
      const user = options.user
      return {
        id,
        notify: (body, notice = {}) => notifyRooms(name, id, body, notice.users ?? user),
        request: async (body, request = {}) => {
          const [error, times] = readRequestTimes(request)
          if (error) return [error, undefined]
          return await requestRooms(name, id, body, {
            ...times,
            ...(request.signal ? { signal: request.signal } : {}),
            ...(user !== undefined ? { user } : {}),
          })
        },
        refresh: () => refreshRooms(name, id),
        people: () => readRoomPeople(name, id, user),
        connections: () => countRoomConnections(name, id, user),
        connectedUsers: () => readConnectedUsers(name, id, user),
        close: (close = {}) => closeRoomSockets(name, id, close.users ?? user),
      }
    },
  }
}

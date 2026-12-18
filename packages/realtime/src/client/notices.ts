import { resolveRealtimeApplicationPath } from "../application-path.ts"
import type { RealtimeBody, RealtimeSchema, RealtimeSchemaOf } from "../types.ts"

const messageRealtimeRequest = 6
const keepalivePing = "ping"
const keepalivePong = "pong"
const keepaliveIntervalMs = 15_000
const silentReconnectMs = 30_000
const maxReconnectBackoffMs = 2_500
const textDecoder = new TextDecoder()

export type RealtimeNoticesStatus = "connected" | "connecting" | "disconnected"

export interface RealtimeNoticesOptions {
  /** The app base path for a prebuilt client, such as `/portal/`. Defaults to the app's build-time base. */
  baseURL?: string
  /**
   * The app's origin, such as `https://app.example.com`, for a client running on another site's page. Defaults to the
   * page's own origin. The definition must let that page's origin in with `origins`.
   */
  origin?: string
  /** Query parameters sent to the Definition's authorization on connection. `notices` is reserved. */
  params?: Record<string, string>
  /**
   * Headers sent with each WebSocket handshake, such as `authorization` for a CLI that signs in with a bearer token.
   * Only for a runtime whose `WebSocket` takes `{ headers }`, such as Node 22 and newer. Browsers cannot send them.
   */
  headers?: Record<string, string>
}

/** One joined notice-only room. The `schema` of the Definition types the body of `onNotice()`. */
export interface RealtimeNoticesRoom<TSchema extends RealtimeSchema = RealtimeSchema> {
  status(): RealtimeNoticesStatus
  /** Runs when the WebSocket status changes. Returns a function that removes it. */
  onStatus(listener: (status: RealtimeNoticesStatus) => void): () => void
  /**
   * Runs for each `useRealtime(name).room(id).notify()` call to this room, with the body the server sent. Returns a
   * function that removes it.
   */
  onNotice(listener: (body: RealtimeBody<TSchema, "notice">) => void): () => void
  destroy(): void
}

function readVarUint(bytes: Uint8Array, offset: number): [value: number, next: number] | undefined {
  let value = 0
  let multiplier = 1
  let index = offset
  while (index < bytes.byteLength) {
    const byte = bytes[index++]!
    value += (byte & 0x7f) * multiplier
    if (byte < 0x80) return [value, index]
    multiplier *= 128
    if (multiplier > 0x20000000000000) return undefined
  }
  return undefined
}

function decodeNotice(bytes: Uint8Array): { body: unknown } | undefined {
  const type = readVarUint(bytes, 0)
  if (!type || type[0] !== messageRealtimeRequest) return undefined
  const length = readVarUint(bytes, type[1])
  if (!length) return undefined
  const start = length[1]
  const end = start + length[0]
  if (end > bytes.byteLength) return undefined
  try {
    const value: unknown = JSON.parse(textDecoder.decode(bytes.subarray(start, end)))
    if (value && typeof value === "object" && "kind" in value && value.kind === "notice") {
      return { body: "body" in value ? value.body : undefined }
    }
  }
  catch {
    return undefined
  }
  return undefined
}

/**
 * Joins a presence room with `document: false` and without `requests: true` to receive server `notify()` notices.
 * It opens a plain WebSocket with keepalive and reconnect, and loads no Yjs document or awareness code.
 */
export function connectRealtimeNotices<TName extends string>(definition: TName, documentId: string, options?: RealtimeNoticesOptions): RealtimeNoticesRoom<RealtimeSchemaOf<TName>>
export function connectRealtimeNotices(definition: string, documentId: string, options: RealtimeNoticesOptions = {}): RealtimeNoticesRoom {
  const statusListeners = new Set<(status: RealtimeNoticesStatus) => void>()
  const noticeListeners = new Set<(body: unknown) => void>()
  let currentStatus: RealtimeNoticesStatus = "connecting"
  let destroyed = false
  let active: WebSocket | undefined
  let keepaliveTimer: ReturnType<typeof setInterval> | undefined
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let reconnects = 0
  let lastReceived = 0

  const app = options.origin ? new URL(options.origin) : window.location
  const protocol = app.protocol === "https:" ? "wss:" : "ws:"
  const base = `${protocol}//${app.host}${resolveRealtimeApplicationPath(`/_vitehub/realtime/${encodeURIComponent(definition)}`, options.baseURL)}`
  const room = documentId.split("/").map(encodeURIComponent).join("/")
  const query = new URLSearchParams(options.params)
  query.set("notices", "1")
  const target = `${base}/${room}?${query}`

  function setStatus(next: RealtimeNoticesStatus): void {
    if (currentStatus === next) return
    currentStatus = next
    for (const listener of statusListeners) listener(next)
  }

  function deliver(bytes: Uint8Array): void {
    const notice = decodeNotice(bytes)
    if (!notice) return
    for (const listener of noticeListeners) listener(notice.body)
  }

  function clearKeepalive(): void {
    clearInterval(keepaliveTimer)
    keepaliveTimer = undefined
  }

  function scheduleReconnect(): void {
    if (destroyed || reconnectTimer !== undefined) return
    const delay = Math.min(2 ** reconnects++ * 100, maxReconnectBackoffMs)
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      if (!destroyed) connect()
    }, delay)
  }

  function connect(): void {
    if (destroyed) return
    clearTimeout(reconnectTimer)
    reconnectTimer = undefined
    setStatus("connecting")
    if (destroyed) return
    const socket = options.headers
      // SAFETY: Node's WebSocket takes `{ headers }` as its second argument; the DOM type knows only subprotocols.
      ? new WebSocket(target, { headers: options.headers } as unknown as string[])
      : new WebSocket(target)
    socket.binaryType = "arraybuffer"
    active = socket

    function retire(): void {
      if (active !== socket) return
      active = undefined
      clearKeepalive()
      if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close()
      scheduleReconnect()
      setStatus("disconnected")
    }

    socket.onopen = () => {
      if (destroyed || active !== socket) {
        socket.close()
        return
      }
      reconnects = 0
      lastReceived = Date.now()
      clearKeepalive()
      keepaliveTimer = setInterval(() => {
        if (active !== socket) return
        if (Date.now() - lastReceived > silentReconnectMs) {
          retire()
          return
        }
        if (socket.readyState === socket.OPEN) socket.send(keepalivePing)
      }, keepaliveIntervalMs)
      setStatus("connected")
    }

    socket.onmessage = (event: MessageEvent) => {
      if (destroyed || active !== socket) return
      lastReceived = Date.now()
      if (event.data === keepalivePong || typeof event.data === "string") return
      if (event.data instanceof ArrayBuffer) {
        deliver(new Uint8Array(event.data))
        return
      }
      if (ArrayBuffer.isView(event.data)) {
        deliver(new Uint8Array(event.data.buffer, event.data.byteOffset, event.data.byteLength))
        return
      }
      if (typeof Blob !== "undefined" && event.data instanceof Blob) {
        void event.data.arrayBuffer().then((buffer) => {
          if (!destroyed && active === socket) deliver(new Uint8Array(buffer))
        })
      }
    }

    socket.onerror = retire
    socket.onclose = retire
  }

  const onOnline = () => {
    if (destroyed || active) return
    reconnects = 0
    connect()
  }
  if (typeof addEventListener === "function") addEventListener("online", onOnline)

  connect()

  return {
    status: () => currentStatus,
    onStatus(listener) {
      statusListeners.add(listener)
      return () => statusListeners.delete(listener)
    },
    onNotice(listener) {
      noticeListeners.add(listener)
      return () => noticeListeners.delete(listener)
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      if (typeof removeEventListener === "function") removeEventListener("online", onOnline)
      clearTimeout(reconnectTimer)
      reconnectTimer = undefined
      clearKeepalive()
      const socket = active
      active = undefined
      if (socket) {
        socket.onopen = null
        socket.onmessage = null
        socket.onerror = null
        socket.onclose = null
        if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close()
      }
      setStatus("disconnected")
      statusListeners.clear()
      noticeListeners.clear()
    },
  }
}

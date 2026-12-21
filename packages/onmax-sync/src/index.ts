export type SyncStatus = "connecting" | "connected" | "disconnected"

export interface SyncOptions {
  timeout?: number
  reconnect?: number | false
}

export interface SyncSocket {
  readonly readyState: number
  send(data: string): void
  close(): void
  addEventListener(type: "open" | "close" | "error", listener: () => void): void
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void
  removeEventListener(type: "open" | "close" | "error", listener: () => void): void
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void
}

type Listener = (value: unknown) => void
type Handler = (value: unknown) => unknown
export type SyncConnection = ReturnType<typeof connect>

function closeSocket(socket: SyncSocket) {
  if (socket.readyState === 3) return
  function ignoreCloseError() {}
  function closed() {
    socket.removeEventListener("error", ignoreCloseError)
    socket.removeEventListener("close", closed)
  }
  socket.addEventListener("error", ignoreCloseError)
  socket.addEventListener("close", closed)
  if (socket.readyState < 2) socket.close()
}

export function connect(target: string | SyncSocket, { timeout = 10_000, reconnect = 100 }: SyncOptions = {}) {
  const events = new Map<string, Set<Listener>>()
  const handlers = new Map<string, Handler>()
  const statuses = new Set<(status: SyncStatus) => void>()
  const pending = new Map<number, (ok: boolean, value: unknown) => void>()
  let status: SyncStatus = "disconnected"
  let socket: SyncSocket | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let attempts = 0
  let nextId = 0
  let destroyed = false

  function change(next: SyncStatus) {
    status = next
    for (const listener of statuses) listener(next)
  }

  function send(frame: unknown[]) {
    if (socket?.readyState !== 1) return false
    socket.send(JSON.stringify(frame))
    return true
  }

  async function answer(source: SyncSocket, id: number, method: string, value: unknown) {
    const handler = handlers.get(method)
    if (!handler) return send([2, id, false, "Unknown method"])
    try {
      const result = await handler(value)
      if (socket === source) send([2, id, true, result])
    }
    catch {
      if (socket === source) send([2, id, false, "Request failed"])
    }
  }

  function receive({ data }: { data: unknown }) {
    if (typeof data !== "string" || !socket) return
    let frame: unknown
    try {
      frame = JSON.parse(data)
    }
    catch {
      return
    }
    if (!Array.isArray(frame)) return
    const [kind, key, value, body] = frame
    if (kind === 0 && frame.length === 3 && typeof key === "string") {
      const listeners = events.get(key)
      if (listeners) for (const listener of listeners) listener(value)
    }
    if (frame.length !== 4 || !Number.isSafeInteger(key)) return
    if (kind === 1 && typeof value === "string") void answer(socket, key, value, body)
    if (kind === 2 && typeof value === "boolean") pending.get(key)?.(value, body)
  }

  function open() {
    attempts = 0
    change("connected")
  }

  function disconnect() {
    const current = socket
    if (!current) return
    socket = undefined
    current.removeEventListener("open", open)
    current.removeEventListener("message", receive)
    current.removeEventListener("close", disconnect)
    current.removeEventListener("error", disconnect)
    closeSocket(current)
    for (const settle of pending.values()) settle(false, "Disconnected")
    if (!destroyed && typeof target === "string" && reconnect !== false) {
      retry = setTimeout(start, Math.min(2500, reconnect * 2 ** attempts++))
    }
    change("disconnected")
  }

  function start() {
    socket = typeof target === "string" ? new WebSocket(target) : target
    socket.addEventListener("open", open)
    socket.addEventListener("message", receive)
    socket.addEventListener("close", disconnect)
    socket.addEventListener("error", disconnect)
    if (socket.readyState === 1) open()
    else if (socket.readyState === 0) change("connecting")
    else disconnect()
  }

  start()
  return {
    status: (): SyncStatus => status,
    onStatus(listener: (status: SyncStatus) => void) {
      statuses.add(listener)
      return () => { statuses.delete(listener) }
    },
    send: (topic: string, value: unknown) => send([0, topic, value]),
    on(topic: string, listener: Listener) {
      const listeners = events.get(topic) ?? new Set<Listener>()
      events.set(topic, listeners)
      listeners.add(listener)
      return () => {
        if (listeners.delete(listener) && !listeners.size) events.delete(topic)
      }
    },
    request<T = unknown>(method: string, value: unknown) {
      return new Promise<T>((resolve, reject) => {
        const id = ++nextId
        if (!send([1, id, method, value])) return reject(new Error("Disconnected"))
        const timer = setTimeout(() => settle(false, "Request timed out"), timeout)
        function settle(ok: boolean, body: unknown) {
          clearTimeout(timer)
          pending.delete(id)
          if (ok) resolve(body as T)
          else reject(new Error(typeof body === "string" ? body : "Request failed"))
        }
        pending.set(id, settle)
      })
    },
    handle(method: string, handler: Handler) {
      handlers.set(method, handler)
      return () => {
        if (handlers.get(method) === handler) handlers.delete(method)
      }
    },
    destroy() {
      destroyed = true
      clearTimeout(retry)
      disconnect()
      statuses.clear()
      events.clear()
      handlers.clear()
    },
  }
}

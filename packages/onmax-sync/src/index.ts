export { createSocket } from "./socket.ts"

export type SyncStatus = "connecting" | "connected" | "disconnected"

export interface SyncOptions {
  timeout?: number
  reconnect?: number | false
  heartbeat?: number
  onError?: (error: unknown) => void
}

export interface SyncSocket {
  readonly readyState: number
  send(data: string): void
  close(): void
  addEventListener(type: "open" | "close" | "error", listener: () => void): void
  addEventListener(type: "message", listener: (event: unknown) => void): void
  removeEventListener(type: "open" | "close" | "error", listener: () => void): void
  removeEventListener(type: "message", listener: (event: unknown) => void): void
}

type StatusListener = (status: SyncStatus, closeCode?: number) => void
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
  socket.close()
}

export function connect(target: string | SyncSocket, { timeout = 10_000, reconnect = 100, heartbeat = 0, onError }: SyncOptions = {}) {
  const events = new Map<string, Set<Listener>>()
  const handlers = new Map<string, Handler>()
  const statuses = new Set<StatusListener>()
  const pending = new Map<number, (ok: boolean, value: unknown) => void>()
  let status: SyncStatus = "disconnected"
  let socket: SyncSocket | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let attempts = 0
  let opened = Infinity
  let pulse: ReturnType<typeof setInterval> | undefined
  let awaitingPong = false
  let nextId = 0
  let destroyed = false

  function emit<Args extends unknown[]>(listeners: Set<(...args: Args) => void>, ...args: Args) {
    const current = socket
    for (const listener of listeners) {
      if (socket !== current) break
      try {
        listener(...args)
      }
      catch (error) {
        onError?.(error)
      }
    }
  }

  function change(next: SyncStatus, code?: number) {
    status = next
    emit(statuses, next, code)
  }

  function write(data: string) {
    if (socket?.readyState !== 1) return false
    try {
      socket.send(data)
      return true
    }
    catch (error) {
      disconnect()
      onError?.(error)
      return false
    }
  }

  function send(frame: unknown[]) {
    return socket?.readyState === 1 && write(JSON.stringify(frame))
  }

  async function answer(source: SyncSocket, id: number, method: string, value: unknown) {
    const handler = handlers.get(method)
    if (!handler) return send([2, id, false, "Unknown method"])
    try {
      const result = await handler(value)
      if (socket === source) send([2, id, true, result])
    }
    catch (error) {
      if (socket === source) send([2, id, false, "Request failed"])
      onError?.(error)
    }
  }

  function receive(event: unknown) {
    if (!socket || !event || typeof event !== "object" || !("data" in event) || typeof event.data !== "string") return
    let frame: unknown
    try {
      frame = JSON.parse(event.data)
    }
    catch {
      return
    }
    if (!Array.isArray(frame)) return
    const [kind, key, value, body] = frame
    if (frame.length === 1) {
      if (kind === 3) send([4])
      if (kind === 4) awaitingPong = false
      return
    }
    if (kind === 0 && frame.length === 3 && typeof key === "string") {
      const listeners = events.get(key)
      if (listeners) emit(listeners, value)
      return
    }
    if (frame.length !== 4 || !Number.isSafeInteger(key)) return
    if (kind === 1 && typeof value === "string") void answer(socket, key, value, body)
    if (kind === 2 && typeof value === "boolean") pending.get(key)?.(value, body)
  }

  function open() {
    opened = Date.now()
    if (heartbeat > 0) {
      awaitingPong = false
      pulse = setInterval(() => {
        if (awaitingPong) return disconnect()
        awaitingPong = true
        send([3])
      }, heartbeat)
    }
    change("connected")
  }

  function disconnect(event?: unknown) {
    const current = socket
    if (!current) return
    socket = undefined
    clearInterval(pulse)
    if (Date.now() - opened >= 5000) attempts = 0
    opened = Infinity
    current.removeEventListener("open", open)
    current.removeEventListener("message", receive)
    current.removeEventListener("close", disconnect)
    current.removeEventListener("error", disconnect)
    try {
      closeSocket(current)
    }
    catch (error) {
      onError?.(error)
    }
    for (const settle of pending.values()) settle(false, "Disconnected")
    if (!destroyed && typeof target === "string" && reconnect !== false) {
      const delay = Math.min(2500, reconnect * 2 ** Math.min(attempts++, 16))
      retry = setTimeout(start, delay * (0.8 + Math.random() * 0.4))
    }
    const code = event && typeof event === "object" && "code" in event ? event.code : undefined
    change("disconnected", typeof code === "number" ? code : undefined)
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
    onStatus(listener: StatusListener) {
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
    request(method: string, value: unknown) {
      return new Promise<unknown>((resolve, reject) => {
        if (!socket) return reject(new Error("Disconnected"))
        const id = ++nextId
        const data = JSON.stringify([1, id, method, value])
        function transmit() {
          if (status === "connecting") return
          statuses.delete(transmit)
          if (!write(data)) settle(false, "Disconnected")
        }
        const timer = setTimeout(() => settle(false, "Request timed out"), timeout)
        function settle(ok: boolean, body: unknown) {
          clearTimeout(timer)
          statuses.delete(transmit)
          pending.delete(id)
          if (ok) resolve(body)
          else reject(new Error(typeof body === "string" ? body : "Request failed"))
        }
        pending.set(id, settle)
        if (status === "connecting") statuses.add(transmit)
        else transmit()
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

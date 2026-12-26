import { getViteHubErrorShape } from "@vite-hub/runtime"

import { browserProviderError } from "../errors.ts"
import { isRecord } from "@vite-hub/internal/object"
import { attachManagedCDP, cloudflareBrowserTerminated, registerCloudflareTerminator } from "../internal/connections.ts"

import type { BrowserController } from "../types.ts"
import type { PlaywrightBrowserConnection } from "../internal/connections.ts"

interface CDPSocket extends EventTarget {
  accept?(): void
  close(code?: number, reason?: string): void
  readyState: number
  send(data: string): void
}

export interface CDPClient {
  readonly engine?: "kitesurf"
  /** Subscribes to the connections that the egress proxy of the browser refuses, when the driver started one. */
  readonly onNetworkBlocked?: (listener: (block: { reason: string, url: string }) => void) => () => void
  /** The page target that the connection names, such as the page that `cdpBrowser()` opened for this session. */
  readonly preferredTargetId?: string
  on(method: string, listener: (params: unknown, sessionId?: string) => void): () => void
  send<TResult = unknown>(method: string, params?: object, sessionId?: string): Promise<TResult>
}

export interface CDPControllerOptions {
  connect?: (connection: PlaywrightBrowserConnection) => Promise<CDPSocket>
}

const CDP_SOCKET_SETUP_TIMEOUT_MS = 30_000

type CDPMessage =
  | { kind: "event", method: string, params?: unknown, sessionId?: string }
  | { kind: "response", error?: { message: string }, id: number, result?: unknown, sessionId?: string }

function isString(value: unknown): value is string {
  return typeof value === "string"
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value)
}

function malformed(problem: string) {
  return browserProviderError("cdp", "parse a protocol message", { cause: problem })
}

function parseMessage(data: unknown): CDPMessage {
  const parsed: unknown = JSON.parse(String(data))
  if (!isRecord(parsed)) throw malformed("CDP message must be an object")

  if (Object.hasOwn(parsed, "id")) {
    if (!isSafeInteger(parsed.id) || Object.hasOwn(parsed, "method")) {
      throw malformed("CDP response id must be a safe integer")
    }
    const hasError = Object.hasOwn(parsed, "error")
    const hasResult = Object.hasOwn(parsed, "result")
    if (hasError === hasResult) throw malformed("CDP response must include exactly one result or error")
    if (hasResult && !isRecord(parsed.result)) {
      throw malformed("CDP response result must be an object")
    }
    let error: { message: string } | undefined
    if (hasError) {
      const candidate = parsed.error
      if (!isRecord(candidate) || !isString(candidate.message)) {
        throw malformed("CDP response error must include a message")
      }
      error = { message: candidate.message }
    }
    const sessionId = parsed.sessionId
    if (sessionId !== undefined && !isString(sessionId)) {
      throw malformed("CDP response sessionId must be a string")
    }
    const response: Extract<CDPMessage, { kind: "response" }> = {
      error,
      id: parsed.id,
      kind: "response",
      result: hasResult ? parsed.result : undefined,
    }
    if (sessionId !== undefined) response.sessionId = sessionId
    return response
  }

  if (!isString(parsed.method) || !parsed.method) throw malformed("CDP event method must be a non-empty string")
  if (Object.hasOwn(parsed, "params") && !isRecord(parsed.params)) {
    throw malformed("CDP event parameters must be an object")
  }
  const sessionId = parsed.sessionId
  if (sessionId !== undefined && !isString(sessionId)) {
    throw malformed("CDP event sessionId must be a string")
  }
  const event: Extract<CDPMessage, { kind: "event" }> = {
    kind: "event",
    method: parsed.method,
    params: parsed.params,
  }
  if (sessionId !== undefined) event.sessionId = sessionId
  return event
}

async function cloudflareSocket(
  connection: Extract<PlaywrightBrowserConnection, { kind: "cloudflare-binding" }>,
): Promise<CDPSocket> {
  const binding = connection.binding as { fetch?: typeof fetch }
  if (typeof binding?.fetch !== "function") {
    throw browserProviderError("cdp", "connect through the Cloudflare Browser binding")
  }
  const url = new URL("http://fake.host/v1/devtools/browser")
  if (connection.engine === "kitesurf") url.searchParams.set("browser", "kitesurf")
  else url.pathname += `/${encodeURIComponent(connection.sessionId)}`
  const response = await binding.fetch(url, {
    headers: {
      "cf-brapi-client": "@vite-hub/browser",
      Upgrade: "websocket",
    },
  }) as Response & { webSocket?: CDPSocket | null }
  if (!response.webSocket) {
    void response.body?.cancel().catch(() => {})
    throw browserProviderError("cdp", "connect through the Cloudflare Browser binding", { status: response.status })
  }
  response.webSocket.accept?.()
  return response.webSocket
}

async function localSocket(
  connection: Extract<PlaywrightBrowserConnection, { kind: "cdp" }>,
): Promise<CDPSocket> {
  // SAFETY: Node's WebSocket takes request headers in an options object, which the DOM type does not list.
  const socket = new (WebSocket as unknown as new (url: string, options?: { headers?: Record<string, string> }) => WebSocket)(connection.endpoint, connection.headers ? { headers: connection.headers } : undefined)
  await new Promise<void>((resolve, reject) => {
    let setupTimer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const cleanup = () => {
      socket.removeEventListener("open", onOpen)
      socket.removeEventListener("error", onFailure)
      socket.removeEventListener("close", onFailure)
      if (setupTimer !== undefined) clearTimeout(setupTimer)
    }
    const onOpen = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const onFailure = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(browserProviderError("cdp", "connect to the browser"))
    }
    const onTimeout = () => {
      if (settled) return
      settled = true
      cleanup()
      try {
        socket.close()
        reject(browserProviderError("cdp", "connect to the browser"))
      }
      catch (cause) {
        reject(browserProviderError("cdp", "connect to the browser", { cause }))
      }
    }
    setupTimer = setTimeout(onTimeout, CDP_SOCKET_SETUP_TIMEOUT_MS)
    socket.addEventListener("open", onOpen, { once: true })
    socket.addEventListener("error", onFailure, { once: true })
    socket.addEventListener("close", onFailure, { once: true })
  })
  return socket
}

async function connect(connection: PlaywrightBrowserConnection): Promise<CDPSocket> {
  return connection.kind === "cloudflare-binding" ? cloudflareSocket(connection) : localSocket(connection)
}

export function cdp(options: CDPControllerOptions = {}): BrowserController<CDPClient, PlaywrightBrowserConnection> {
  return {
    features: { attachExistingSession: true },
    name: "cdp",
    async attach(connection) {
      if (connection.kind === "cdp" && connection[attachManagedCDP]) return connection[attachManagedCDP]()
      const socket = await (options.connect || connect)(connection)
      let nextId = 0
      let releasing = false
      let releasePromise: Promise<void> | undefined
      const pending = new Map<number, { reject(error: unknown): void, resolve(value: unknown): void }>()
      const listeners = new Map<string, Set<(params: unknown, sessionId?: string) => void>>()
      const rejectPending = (error: unknown) => {
        for (const request of pending.values()) request.reject(error)
        pending.clear()
      }
      socket.addEventListener("message", (event) => {
        let message: CDPMessage
        try {
          message = parseMessage("data" in event ? event.data : undefined)
        }
        catch (cause) {
          rejectPending(getViteHubErrorShape(cause)?.code === "BROWSER_PROVIDER_ERROR" ? cause : browserProviderError("cdp", "parse a protocol message", { cause }))
          return
        }
        if (message.kind === "event") {
          for (const listener of listeners.get(message.method) ?? []) {
            listener(message.params, message.sessionId)
          }
          return
        }
        if (message.id < 1 || message.id > nextId) {
          rejectPending(browserProviderError("cdp", "parse a protocol message", {
            cause: new TypeError("CDP response id was never sent"),
          }))
          return
        }
        const request = pending.get(message.id)
        if (!request) return
        pending.delete(message.id)
        if (message.error) request.reject(browserProviderError("cdp", message.error.message || "run a CDP command"))
        else request.resolve(message.result)
      })
      socket.addEventListener("close", () => {
        rejectPending(browserProviderError("cdp", "complete a command before disconnect"))
      })

      const lease = {
        client: {
          ...(connection.kind === "cloudflare-binding" && connection.engine === "kitesurf" ? { engine: connection.engine } : {}),
          ...(connection.preferredTargetId ? { preferredTargetId: connection.preferredTargetId } : {}),
          ...(connection.kind === "cdp" && connection.onNetworkBlocked ? { onNetworkBlocked: connection.onNetworkBlocked } : {}),
          on(method, listener) {
            const methodListeners = listeners.get(method) ?? new Set()
            methodListeners.add(listener)
            listeners.set(method, methodListeners)
            let active = true
            return () => {
              if (!active) return
              active = false
              methodListeners.delete(listener)
              if (methodListeners.size === 0) listeners.delete(method)
            }
          },
          async send<TResult>(method: string, params: object = {}, sessionId?: string): Promise<TResult> {
            if (releasing) throw browserProviderError("cdp", "send a command after release")
            if (socket.readyState !== 1) throw browserProviderError("cdp", "send a command without an open connection")
            return await new Promise<TResult>((resolve, reject) => {
              const id = ++nextId
              const message = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })
              pending.set(id, { reject, resolve: value => resolve(value as TResult) })
              try {
                socket.send(message)
              }
              catch (error) {
                pending.delete(id)
                reject(error)
              }
            })
          },
        } satisfies CDPClient,
        preservesSessionOnRelease: true,
        release() {
          releasing = true
          listeners.clear()
          releasePromise ??= Promise.resolve().then(async () => {
            if (socket.readyState === 3) return
            await new Promise<void>((resolve, reject) => {
              const onClose = () => resolve()
              socket.addEventListener("close", onClose, { once: true })
              try {
                if (socket.readyState < 2) socket.close()
              }
              catch (error) {
                socket.removeEventListener("close", onClose)
                reject(error)
              }
            })
          }).catch((error) => {
            releasePromise = undefined
            throw error
          })
          return releasePromise
        },
      }
      if (connection.kind === "cloudflare-binding" && connection.engine !== "kitesurf") {
        registerCloudflareTerminator(lease.client, async () => {
          if (connection[cloudflareBrowserTerminated] || releasing || socket.readyState !== 1) return
          await lease.client.send("Browser.close")
          connection[cloudflareBrowserTerminated] = true
        })
      }
      return lease
    },
  }
}

export type { PlaywrightBrowserConnection } from "../internal/connections.ts"

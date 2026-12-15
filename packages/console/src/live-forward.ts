/**
 * Relay one Content document for an authenticated Console member. Only the server signs the app connection.
 * The browser handles Yjs with the app, which owns document permissions, storage, and the Realtime lease.
 */
import { consoleContentRoute, consoleContentStateBytes, consoleSignatureWindowSeconds, signConsoleRequest } from "@vite-hub/internal/console-signature"
import { readBoundedHttpBody } from "@vite-hub/internal/http-request"
import { operationAccessAllows } from "@vite-hub/internal/operations"
import { getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env-lookup"
import { configuredAppOrigin } from "@vite-hub/runtime/internal/public-url"
import { H3Event, defineWebSocketHandler } from "nitro/h3"

import { sendProjectRequest, type ForwardTarget } from "./forward.ts"

const maxPendingBytes = 1024 * 1024

async function projectSocket(request: Request, url: URL, headers: Record<string, string>): Promise<WebSocket> {
  if (getCloudflareEnv({ req: request })) {
    const response = await fetch(url, { headers: { ...headers, upgrade: "websocket" }, redirect: "manual" })
    const socket = Reflect.get(response, "webSocket")
    if (!socket) throw new Error("The project did not accept the WebSocket.")
    socket.accept()
    return socket
  }
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  return Reflect.construct(WebSocket, [url, { headers }])
}

function relay(request: Request, url: URL, headers: Record<string, string>) {
  let socket: WebSocket | undefined
  let timer: ReturnType<typeof setTimeout>
  let pending: Uint8Array<ArrayBufferLike>[] = []
  let bytes = 0
  let closed = false
  function stop() {
    closed = true
    clearTimeout(timer)
    pending = []
    socket?.close()
  }
  return defineWebSocketHandler({
    async open(peer) {
      function end() {
        if (closed) return
        stop()
        peer.close()
      }
      timer = setTimeout(end, 8000)
      try {
        socket = await projectSocket(request, url, headers)
        if (closed) return socket.close()
        socket.binaryType = "arraybuffer"
        socket.addEventListener("close", end)
        socket.addEventListener("error", end)
        socket.addEventListener("message", ({ data }) => {
          if (data instanceof ArrayBuffer) peer.send(new Uint8Array(data))
          else end()
        })
        function ready() {
          clearTimeout(timer)
          timer = setTimeout(end, consoleSignatureWindowSeconds * 1000)
          for (const data of pending) socket?.send(data)
          pending = []
        }
        if (socket.readyState === WebSocket.OPEN) ready()
        else socket.addEventListener("open", ready, { once: true })
      }
      catch {
        end()
      }
    },
    message(peer, message) {
      if (closed) return
      const data = message.uint8Array()
      if (data.byteLength + (socket?.readyState === WebSocket.OPEN ? socket.bufferedAmount : bytes) > maxPendingBytes) {
        stop()
        peer.close(1009)
      }
      else if (socket?.readyState === WebSocket.OPEN) socket.send(data)
      else {
        bytes += data.byteLength
        pending.push(data)
      }
    },
    close: stop,
    error: stop,
  })(new H3Event(request))
}

export async function forwardContentRoom(request: Request, target: ForwardTarget): Promise<Response> {
  const page = new URL(request.url)
  const origin = configuredAppOrigin(request) ?? page.origin
  const site = request.headers.get("sec-fetch-site")
  if (request.headers.get("origin") !== origin || (site !== null && site !== "same-origin")) return new Response(null, { status: 403 })
  const route = consoleContentRoute(page, request.method, request.headers)
  if (!route) return new Response(null, { status: 404 })
  const { caller } = target
  if (caller.via !== "console" || !caller.team || caller.surface) return new Response(null, { status: 403 })
  const access = { mode: "token", sections: caller.sections ?? "all" } as const
  if (!operationAccessAllows(access, "content:edit", { kind: route === "save" ? "write" : "read" })) return new Response(null, { status: 403 })
  const url = new URL(target.url)
  url.pathname = url.pathname.replace(/\/+$/, "") + page.pathname.slice(page.pathname.indexOf("/_vitehub/"))
  url.search = page.search
  const body = route === "save" ? await readBoundedHttpBody(request, consoleContentStateBytes) : new Uint8Array()
  if (!body) return new Response(null, { status: 413 })
  const signed = await signConsoleRequest({ body, caller: target.caller, key: target.key, method: request.method, url })
  if (route === "connect") return relay(request, url, signed)
  return sendProjectRequest(request, target, url, body.buffer, new Headers(signed))
}

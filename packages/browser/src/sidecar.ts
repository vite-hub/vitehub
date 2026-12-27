/*
 * The Browser sidecar: one Chromium in its own container, for an app that connects with
 * `cdpBrowser({ url, egress: "vitehub-sidecar" })`. Chromium sends every connection through the ViteHub egress proxy, as
 * `localBrowser()` does under `network: "public"`, so a page cannot reach a private or loopback address, the sidecar
 * included. Chromium listens on loopback only. The sidecar listens on a network port and forwards `/json/version` and
 * the DevTools WebSockets to it. `GET /vitehub/sidecar` answers `{ browser, egress: "connections" }` while Chromium is up,
 * with `browser` the path of its DevTools WebSocket, and 503 when it is not. Every request needs
 * `Authorization: Bearer <token>`. Only a sidecar on a loopback address can run without a token.
 * The CDP client is trusted: CDP can create a Browser Context with another proxy. The token keeps other clients out.
 * A blocked connection is a network error in the page, and the sidecar logs it. The app does not get the block.
 */
import { createHash, timingSafeEqual } from "node:crypto"
import { createServer } from "node:http"
import { connect } from "node:net"

import { isLoopbackHostname } from "@vite-hub/internal/loopback"
import { isPlainObject } from "@vite-hub/internal/object"

import { localBrowserWithEgress } from "./drivers/local.ts"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"

import type { IncomingMessage, ServerResponse } from "node:http"
import type { Duplex } from "node:stream"
import type { LocalBrowserOptions } from "./drivers/local.ts"
import type { EgressProxyOptions } from "./internal/egress-proxy.ts"

export interface BrowserSidecarOptions extends LocalBrowserOptions {
  /** The address that the sidecar listens on. Default `"0.0.0.0"`, so other containers can connect. */
  host?: string
  /** The port that the sidecar listens on. Default `9222`. `0` picks a free port. */
  port?: number
  /** A bearer token. The app sets the same value as `BROWSER_CDP_TOKEN` or the `token` option of `cdpBrowser()`. Required unless `host` is a loopback address. */
  token?: string
}

export interface BrowserSidecar {
  /** Stops the server, Chromium, and the egress proxy. */
  close(): Promise<void>
  /** The DevTools HTTP endpoint for `BROWSER_CDP_URL`, such as `http://0.0.0.0:9222`. */
  url: string
}

export const sidecarHandshakePath = "/vitehub/sidecar"

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest()
}

function authorizes(token: string | undefined): (request: IncomingMessage) => boolean {
  const expected = token?.trim() ? digest(`Bearer ${token.trim()}`) : undefined
  return request => !expected || timingSafeEqual(digest(request.headers.authorization ?? ""), expected)
}

function isLoopback(host: string): boolean {
  return host === "::1" || isLoopbackHostname(host)
}

function refuseUpgrade(socket: Duplex, status: string): void {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

function forwardUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, chromium: URL): void {
  const upstream = connect(Number(chromium.port), chromium.hostname)
  const stop = () => {
    upstream.destroy()
    socket.destroy()
  }
  upstream.once("error", stop)
  socket.once("error", stop)
  upstream.once("close", stop)
  socket.once("close", stop)
  upstream.once("connect", () => {
    const lines = [`GET ${request.url} HTTP/1.1`, `Host: ${chromium.host}`]
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      const name = request.rawHeaders[index]!
      if (!["authorization", "host", "origin"].includes(name.toLowerCase())) lines.push(`${name}: ${request.rawHeaders[index + 1]}`)
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`)
    if (head.length) upstream.write(head)
    upstream.pipe(socket)
    socket.pipe(upstream)
  })
}

async function answer(request: IncomingMessage, response: ServerResponse, chromium: URL): Promise<void> {
  const path = new URL(request.url ?? "/", "http://sidecar").pathname
  if (request.method !== "GET" || (path !== sidecarHandshakePath && path !== "/json/version")) {
    response.writeHead(404).end()
    return
  }
  const version = await fetch(new URL("/json/version", chromium.href.replace(/^ws/, "http"))).catch(() => undefined)
  if (!version?.ok) {
    void version?.body?.cancel().catch(() => {})
    response.writeHead(503).end()
    return
  }
  if (path !== sidecarHandshakePath) {
    response.writeHead(200, { "content-type": "application/json" }).end(await version.text())
    return
  }
  const value: unknown = await version.json().catch(() => undefined)
  const socket = isPlainObject(value) && typeof value.webSocketDebuggerUrl === "string" && URL.canParse(value.webSocketDebuggerUrl) ? new URL(value.webSocketDebuggerUrl) : undefined
  if (!socket) {
    response.writeHead(503).end()
    return
  }
  response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ browser: socket.pathname, egress: "connections" }))
}

/**
 * Starts a Chromium behind the ViteHub egress proxy and serves its DevTools endpoint on `host:port`. Run it in its own
 * container, and connect the app with `cdpBrowser({ url, token, egress: "vitehub-sidecar" })`, or with
 * `BROWSER_CDP_URL`, `BROWSER_CDP_TOKEN`, and `BROWSER_CDP_EGRESS=vitehub-sidecar`.
 */
export async function startBrowserSidecar(options: BrowserSidecarOptions = {}): Promise<BrowserSidecar> {
  return await startBrowserSidecarWithEgress(options, {})
}

/** `startBrowserSidecar()` with the options of its egress proxy, such as the DNS lookup. Tests use it to fake DNS answers. */
export async function startBrowserSidecarWithEgress({ host = "0.0.0.0", port = 9222, token, ...browser }: BrowserSidecarOptions, egress: EgressProxyOptions): Promise<BrowserSidecar> {
  if (!token?.trim() && !isLoopback(host)) throw browserErrorDiagnostics.BROWSER_SIDECAR_TOKEN_REQUIRED({ host })
  const session = await localBrowserWithEgress(browser, egress, { pooled: false }).open({ network: "public" })
  const chromium = new URL(session.connection.endpoint)
  session.connection.onNetworkBlocked?.(block => console.warn(`[vitehub:browser] The sidecar blocked ${block.url}: ${block.reason}`))
  const authorized = authorizes(token)
  const sockets = new Set<Duplex>()
  const server = createServer((request, response) => {
    if (!authorized(request)) {
      response.writeHead(401).end()
      return
    }
    void answer(request, response, chromium).catch(() => response.destroy())
  })
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!authorized(request)) refuseUpgrade(socket, "401 Unauthorized")
    else if (!request.url?.startsWith("/devtools/")) refuseUpgrade(socket, "404 Not Found")
    else {
      sockets.add(socket)
      socket.once("close", () => sockets.delete(socket))
      forwardUpgrade(request, socket, head, chromium)
    }
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject)
      server.listen(port, host, () => {
        server.off("error", reject)
        resolve()
      })
    })
  }
  catch (error) {
    await session.close()
    throw error
  }
  const address = server.address()
  const listening = typeof address === "object" && address ? address.port : port
  return {
    async close() {
      server.closeAllConnections()
      for (const socket of sockets) socket.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
      await session.close()
    },
    url: `http://${host.includes(":") ? `[${host}]` : host}:${listening}`,
  }
}

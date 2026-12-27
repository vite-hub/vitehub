/*
 * The egress proxy of a local Chromium under `network: "public"`. Chromium sends every connection here: page loads,
 * subresources, WebSockets, workers, and new windows. The proxy resolves the host once, checks each address with the
 * `publicFetch()` blocklist, and connects to the checked address. Chromium never resolves the host itself, so a DNS
 * answer that changes after the check cannot reach a private address. The local driver turns off what the proxy cannot
 * carry: name resolution in Chromium, QUIC, and WebRTC over UDP. The proxy refuses a plain HTTP request with no
 * response and a tunnel with a 403, so Chromium fails the request with a network error and renders no proxy page.
 */
import dns from "node:dns"
import { createServer, request as httpRequest } from "node:http"
import { connect } from "node:net"

import { privateAddressRange, privateDestination } from "@vite-hub/runtime/internal/egress"

import type { LookupAddress, LookupAllOptions } from "node:dns"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Duplex } from "node:stream"

type LookupAll = (hostname: string, options: LookupAllOptions, callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void

export interface EgressBlock {
  reason: string
  /** The URL, or `host:port` for a tunnel. */
  url: string
}

export interface EgressProxyOptions {
  /** Returns the non-public range of an address, such as `"loopback"`. Default: the `publicFetch()` blocklist. */
  addressRange?: (address: string) => string | undefined
  lookup?: LookupAll
}

export interface EgressProxy {
  close(): Promise<void>
  /** Calls `listener` for each connection that the proxy refuses. Returns a function that stops it. */
  onBlocked(listener: (block: EgressBlock) => void): () => void
  ref(): void
  unref(): void
  /** The proxy URL for `--proxy-server`, such as `http://127.0.0.1:40123`. */
  url: string
}

const hopByHop = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"])
const DNS_CACHE_TTL_MS = 5_000
const DNS_CACHE_MAX_ENTRIES = 256

function forwardedHeaders(rawHeaders: string[], keepUpgrade = false): Array<[string, string]> {
  const listed = new Set<string>()
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]!.toLowerCase() === "connection") {
      for (const name of rawHeaders[index + 1]!.split(",")) listed.add(name.trim().toLowerCase())
    }
  }
  const headers: Array<[string, string]> = []
  for (let index = 0; index < rawHeaders.length; index += 2) {
    const name = rawHeaders[index]!
    const key = name.toLowerCase()
    if (keepUpgrade && (key === "connection" || key === "upgrade")) headers.push([name, rawHeaders[index + 1]!])
    else if (!hopByHop.has(key) && !listed.has(key)) headers.push([name, rawHeaders[index + 1]!])
  }
  return headers
}

export async function startEgressProxy({ addressRange = privateAddressRange, lookup = dns.lookup }: EgressProxyOptions = {}): Promise<EgressProxy> {
  const listeners = new Set<(block: EgressBlock) => void>()
  const sockets = new Set<Duplex>()
  const addressCache = new Map<string, { address: string, expiresAt: number }>()
  const inflight = new Map<string, Promise<{ address: string } | { reason: string }>>()

  /** The checked address to connect to for `url`, or the reason to refuse it. */
  function checkedAddress(url: URL): Promise<{ address: string } | { reason: string }> {
    const reason = privateDestination(url)
    if (reason) return Promise.resolve({ reason })
    const host = url.hostname.replace(/^\[|\]$/g, "")
    const key = host.toLowerCase()
    const cached = addressCache.get(key)
    if (cached) {
      if (cached.expiresAt > Date.now()) return Promise.resolve({ address: cached.address })
      addressCache.delete(key)
    }
    const existing = inflight.get(key)
    if (existing) return existing
    const resolving = new Promise<{ address: string } | { reason: string }>((resolve) => {
      lookup(host, { all: true, verbatim: true }, (error, addresses) => {
        if (error || !addresses.length) return resolve({ reason: `could not resolve ${host}` })
        for (const { address } of addresses) {
          const range = addressRange(address)
          if (range) return resolve({ reason: `${host} resolves to ${address}, a ${range} address` })
        }
        resolve({ address: addresses[0]!.address })
      })
    }).then((result) => {
      inflight.delete(key)
      if ("address" in result) {
        if (addressCache.size >= DNS_CACHE_MAX_ENTRIES) {
          const oldest = addressCache.keys().next().value
          if (oldest !== undefined) addressCache.delete(oldest)
        }
        addressCache.set(key, { address: result.address, expiresAt: Date.now() + DNS_CACHE_TTL_MS })
      }
      return result
    })
    inflight.set(key, resolving)
    return resolving
  }

  function block(url: string, reason: string): void {
    for (const listener of listeners) listener({ reason, url })
  }

  function track(socket: Duplex): void {
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
  }

  function readUrl(raw: string | undefined): URL | undefined {
    return raw && URL.canParse(raw) ? new URL(raw) : undefined
  }

  /** A plain `http:` request in absolute form, such as `GET http://example.com/ HTTP/1.1`. */
  async function forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = readUrl(request.url)
    if (!url || !/^https?:$/.test(url.protocol)) {
      response.writeHead(400).end()
      return
    }
    const target = await checkedAddress(url)
    if ("reason" in target) {
      block(url.href, target.reason)
      request.socket.destroy()
      return
    }
    const upstream = httpRequest({
      agent: false,
      headers: forwardedHeaders(request.rawHeaders).flat(),
      host: target.address,
      method: request.method,
      path: `${url.pathname}${url.search}`,
      port: url.port || 80,
      setHost: false,
    })
    upstream.once("response", (upstreamResponse) => {
      upstreamResponse.once("error", () => response.destroy())
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.statusMessage, forwardedHeaders(upstreamResponse.rawHeaders).flat())
      upstreamResponse.pipe(response)
    })
    upstream.once("error", () => {
      if (response.headersSent) response.destroy()
      else response.writeHead(502).end()
    })
    response.once("close", () => upstream.destroy())
    request.pipe(upstream)
  }

  /**
   * Opens a TCP connection to the checked address of `url` and pipes it to `socket`. `reply` goes to the client first,
   * such as the `200` of a `CONNECT`, and `prelude` goes to the server first, such as the head of an upgrade request.
   */
  async function tunnel(url: URL, port: number, label: string, socket: Duplex, head: Buffer, { prelude = "", refuse, reply = "" }: { prelude?: string, refuse: () => void, reply?: string }): Promise<void> {
    const target = await checkedAddress(url)
    if (socket.destroyed) return
    if ("reason" in target) {
      block(label, target.reason)
      refuse()
      return
    }
    const upstream = connect({ host: target.address, port })
    track(upstream)
    let connected = false
    upstream.once("connect", () => {
      connected = true
      if (reply) socket.write(reply)
      if (prelude) upstream.write(prelude)
      if (head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.once("error", () => {
      if (!connected && reply) socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")
      else socket.destroy()
    })
    socket.once("close", () => upstream.destroy())
  }

  const server = createServer((request, response) => {
    void forward(request, response).catch(() => request.socket.destroy())
  })
  server.on("connection", (socket) => {
    track(socket)
    socket.on("error", () => socket.destroy())
  })
  server.on("connect", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const authority = /^(\[[\da-f:.]+\]|[^:/@[\]]+):(\d{1,5})$/i.exec(request.url ?? "")
    const url = authority && readUrl(`https://${authority[1]}/`)
    const port = Number(authority?.[2])
    if (!url || port < 1 || port > 65_535) {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n")
      return
    }
    void tunnel(url, port, request.url!, socket, head, {
      refuse: () => socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"),
      reply: "HTTP/1.1 200 Connection Established\r\n\r\n",
    }).catch(() => socket.destroy())
  })
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = readUrl(request.url)
    if (!url || url.protocol !== "http:") {
      socket.end("HTTP/1.1 400 Bad Request\r\n\r\n")
      return
    }
    const lines = forwardedHeaders(request.rawHeaders, true).map(([name, value]) => `${name}: ${value}\r\n`).join("")
    void tunnel(url, Number(url.port) || 80, url.href, socket, head, {
      prelude: `${request.method} ${url.pathname}${url.search} HTTP/1.1\r\n${lines}\r\n`,
      refuse: () => socket.destroy(),
    }).catch(() => socket.destroy())
  })
  server.on("clientError", (_error, socket) => socket.destroy())

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  return {
    async close() {
      addressCache.clear()
      for (const socket of sockets) socket.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
    onBlocked(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    ref() {
      server.ref()
    },
    unref() {
      server.unref()
    },
    url: `http://127.0.0.1:${port}`,
  }
}

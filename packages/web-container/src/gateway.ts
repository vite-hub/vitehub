/**
 * The gateway that gives code in a reader's WebContainer the connections that the site's admin named. It runs on the
 * site's server. Published code is not trusted: it picks a connection name, never a host, and never sees a header that
 * the connection adds.
 *
 * Invariants:
 * - A request reaches an upstream only with a grant from `authorize()` that names the connection, has not expired, and
 *   matches the request's `Origin`. A WebSocket must send an `Origin`. A browser request without one must come from the
 *   grant's origin, so the gateway must be on it.
 * - The upstream URL is the connection URL plus path segments that cannot leave it: no `.` or `..`, no encoded `/` or
 *   `\`, and no empty segment before the last one.
 * - The caller's cookies, credentials, forwarding and hop-by-hop headers never reach the upstream, except
 *   `Authorization` on a connection with `forwardAuthorization`. The connection's own headers always win. Upstream
 *   cookies, CORS and caching headers never reach the reader.
 * - Headers that a proxy sets for the app behind it, such as who signed in and the original URL, never reach the
 *   upstream, also with `_` for `-`, which some servers read as the same header.
 * - A name that the grant does not include gets the same answer whether it is defined or not.
 * - Redirects are not followed. A redirect inside the connection becomes a gateway path; any other one is refused
 *   without its target.
 * - Responses, close reasons and logs name the connection and an error code, never a URL or a header value.
 *
 * It does not open TCP connections, cache responses, or keep a grant after its `expiresAt`.
 */
import { isObject } from "@vite-hub/internal/object"
import { errorCode, logFailure } from "@vite-hub/internal/runtime/request-log"
import { createWebSocketProxy, setWebSocketHooks, type Hooks, type Peer } from "crossws"

import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"

/** A header value, or a function that the gateway calls for each request, so a token can rotate. */
export type WebContainerGatewayValue = string | (() => string | Promise<string>)

/** An HTTP API. A WebSocket upgrade to the same address goes to the URL with `ws:` or `wss:`. */
export interface WebContainerHttpConnection {
  type: "http"
  /** The base URL, such as `https://api.example.com/v1`. A request for `<name>/users` goes to `https://api.example.com/v1/users`. */
  url: string
  /** Headers that the gateway sets on each upstream request and WebSocket handshake. The caller cannot replace them. */
  headers?: Readonly<Record<string, WebContainerGatewayValue>>
  /**
   * Sends the caller's `Authorization` header to the upstream, for an API whose users sign in with their own token.
   * Default `false`. Set it only when the grant travels in a cookie, or the upstream gets the grant. A WebSocket
   * handshake never carries the header.
   */
  forwardAuthorization?: boolean
}

/** A connection that the gateway offers under its name. */
export type WebContainerConnection = WebContainerHttpConnection

/** What `authorize()` lets one request use. */
export interface WebContainerGatewayGrant {
  /** The grant, such as a session or token id. `limits.sockets` counts the open WebSockets of each id. */
  id: string
  /** The origin of the page that runs the container, such as `https://app-1.example.com`. Requests from another origin are refused. */
  origin: string
  /** The names of the connections that the request can use. */
  connections: readonly string[]
  /** When the grant ends, in milliseconds since the epoch. Open WebSockets close then. */
  expiresAt: number
}

export interface WebContainerGatewayLimits {
  /** Open WebSockets for each grant `id`, in this process. Default 16. */
  sockets?: number
  /** The largest WebSocket message in bytes, in each direction. Default 1 MiB. */
  messageBytes?: number
}

export interface WebContainerGatewayOptions {
  /** The connections, keyed by the name that the container uses, such as `api`. */
  connections: Readonly<Record<string, WebContainerConnection>>
  /** Reads the request, such as a cookie or a bearer token, and returns its grant, or `undefined` to refuse it. */
  authorize(request: Request): WebContainerGatewayGrant | undefined | Promise<WebContainerGatewayGrant | undefined>
  /** The path where the gateway answers, such as `/_gateway`. Default `/`. */
  base?: string
  limits?: WebContainerGatewayLimits
}

export interface WebContainerGateway {
  /**
   * Answers a request for `<base>/<name>/<path>`. For a WebSocket upgrade the response carries crossws hooks, which
   * Nitro, h3 and `crossws/server` use to open the socket.
   */
  fetch(request: Request): Promise<Response>
}

const hopByHop = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]
const droppedRequestHeaders = new Set([...hopByHop, "accept-encoding", "content-length", "cookie", "expect", "forwarded", "host", "origin", "referer", "true-client-ip", "x-client-ip", "x-real-ip"])
const droppedRequestPrefixes = ["cf-", "remote-", "sec-", "x-auth-request-", "x-forwarded-", "x-original-", "x-remote-", "x-rewrite-", "x-webauth-"]
const droppedResponseHeaders = new Set([...hopByHop, "age", "alt-svc", "cache-control", "clear-site-data", "content-encoding", "content-length", "content-security-policy", "content-security-policy-report-only", "expires", "location", "pragma", "set-cookie", "set-cookie2", "strict-transport-security", "surrogate-control", "vary"])
const droppedResponsePattern = /^access-control-|cdn-cache-control$/
const reservedConnectionHeaders = new Set([...hopByHop, "content-length", "host"])
const token = /^[!#$%&'*+\-.^`|~\w]+$/
const namePattern = /^[a-z0-9][a-z0-9_-]{0,63}$/
const refusedMethods = new Set(["CONNECT", "TRACE", "TRACK"])
const maxTimer = 2 ** 31 - 1

function invalid(problem: string): Error {
  return webContainerErrorDiagnostics.WEB_CONTAINER_GATEWAY_OPTIONS_INVALID({ problem })
}

interface Entry {
  connection: WebContainerConnection
  origin: string
  path: string
  url: URL
}

function connectionEntry(name: string, connection: WebContainerConnection): Entry {
  if (connection.type !== "http") throw invalid(`connection "${name}" has the type ${JSON.stringify(connection.type)}. Use "http".`)
  const url = URL.parse(connection.url)
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) throw invalid(`the url of connection "${name}" is not an http: or https: URL.`)
  if (url.username || url.password) throw invalid(`the url of connection "${name}" has a user name or password. Put credentials in headers.`)
  if (url.search || url.hash) throw invalid(`the url of connection "${name}" has a query or a fragment.`)
  for (const header of Object.keys(connection.headers ?? {})) {
    if (!token.test(header) || reservedConnectionHeaders.has(header.toLowerCase()))
      throw invalid(`connection "${name}" sets the header ${JSON.stringify(header)}, which is not a header that a connection can set.`)
  }
  return { connection, origin: url.origin, path: url.pathname.replace(/\/+$/, ""), url }
}

function positive(value: number | undefined, fallback: number, option: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) throw invalid(`limits.${option} must be a whole number above 0.`)
  return value
}

function pathSegments(path: string): string[] | undefined {
  const segments = path.split("/")
  for (const [index, segment] of segments.entries()) {
    if (!segment && index < segments.length - 1) return undefined
    let decoded: string
    try {
      decoded = decodeURIComponent(segment)
    }
    catch {
      return undefined
    }
    const head = decoded.split(";", 1)[0]
    if (head === "." || head === ".." || /[/\\\p{Cc}]/u.test(decoded)) return undefined
  }
  return segments
}

function text(status: number, body: string, headers?: Record<string, string>): Response {
  return new Response(body, { status, headers: { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8", ...headers } })
}

function refuseUpgrade(request: Request, response: Response): Response {
  const hooks: Partial<Hooks> = { upgrade: () => response }
  setWebSocketHooks(request, hooks)
  return Object.assign(response.clone(), { crossws: hooks })
}

function inside(path: string, base: string): boolean {
  return path === (base || "/") || path.startsWith(`${base}/`)
}

function validOrigin(origin: string | null): origin is string {
  return !!origin && origin !== "null" && URL.parse(origin)?.origin === origin
}

/** Creates a gateway that offers the named `connections` to the requests that `authorize` lets in. */
export function createWebContainerGateway(options: WebContainerGatewayOptions): WebContainerGateway {
  const base = `${(options.base ?? "/").replace(/\/+$/, "")}/`
  if (!base.startsWith("/")) throw invalid(`base must start with "/".`)
  const connections = new Map<string, Entry>()
  for (const [name, connection] of Object.entries(options.connections)) {
    if (!namePattern.test(name)) throw invalid(`the connection name ${JSON.stringify(name)} must be lowercase letters, digits, "-" or "_".`)
    connections.set(name, connectionEntry(name, connection))
  }
  const sockets = positive(options.limits?.sockets, 16, "sockets")
  const messageBytes = positive(options.limits?.messageBytes, 2 ** 20, "messageBytes")
  const openSockets = new Map<string, Set<Peer>>()

  function logged(name: string, step: string, error: unknown, request: Request): void {
    const cause = (isObject(error) ? error.cause : undefined) ?? error
    logFailure({ field: "webContainerGateway", message: "A web container gateway request failed.", fields: { connection: name, step }, error: cause, request }, () => {
      console.warn(`[web-container gateway] connection "${name}": ${step} failed${errorCode(cause) ? ` (${errorCode(cause)})` : ""}.`)
    })
  }

  async function connectionHeaders(connection: WebContainerConnection): Promise<Headers> {
    const headers = new Headers()
    for (const [name, value] of Object.entries(connection.headers ?? {}))
      headers.set(name, typeof value === "string" ? value : await value())
    return headers
  }

  function preflight(request: Request): Response {
    const origin = request.headers.get("origin")
    const method = request.headers.get("access-control-request-method") ?? ""
    const requested = (request.headers.get("access-control-request-headers") ?? "").split(",").map(name => name.trim()).filter(Boolean)
    if (!validOrigin(origin) || !token.test(method) || refusedMethods.has(method.toUpperCase()) || !requested.every(name => token.test(name)))
      return text(403, "The preflight is not valid.")
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-credentials": "true",
        "access-control-allow-headers": requested.join(", "),
        "access-control-allow-methods": method,
        "access-control-allow-origin": origin,
        "access-control-max-age": "600",
        "cache-control": "no-store",
        "vary": "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
      },
    })
  }

  async function forward(request: Request, name: string, target: URL, entry: Entry, grant: WebContainerGatewayGrant, cors: Record<string, string>): Promise<Response> {
    let headers: Headers
    try {
      headers = await connectionHeaders(entry.connection)
    }
    catch (error) {
      logged(name, "headers", error, request)
      return text(502, "The connection is not available.", cors)
    }
    const own = new Set([...headers.keys()].map(header => header.replaceAll("_", "-")))
    const listed = new Set((request.headers.get("connection") ?? "").split(",").map(value => value.trim().toLowerCase()))
    for (const [header, value] of request.headers) {
      const dashed = header.replaceAll("_", "-")
      const dropped = dashed === "authorization" ? header !== dashed || !entry.connection.forwardAuthorization : droppedRequestHeaders.has(dashed)
      if (dropped || own.has(dashed) || listed.has(header) || droppedRequestPrefixes.some(prefix => dashed.startsWith(prefix))) continue
      headers.set(header, value)
    }
    const left = grant.expiresAt - Date.now()
    if (left <= 0) return text(401, "The request has no valid grant.", cors)
    const signal = left < maxTimer ? AbortSignal.any([request.signal, AbortSignal.timeout(left)]) : request.signal
    let upstream: Response
    try {
      const body = request.method === "GET" || request.method === "HEAD" ? undefined : request.body
      upstream = await fetch(target, { method: request.method, headers, body, redirect: "manual", signal, ...(body ? { duplex: "half" } : {}) })
    }
    catch (error) {
      if (!signal.aborted) logged(name, "request", error, request)
      return text(502, "The upstream did not answer.", cors)
    }
    const location = upstream.headers.get("location")
    let gatewayLocation: string | undefined
    if (upstream.status >= 300 && upstream.status < 400 && location !== null) {
      const next = URL.parse(location, target.href)
      if (!next || next.origin !== entry.origin || !inside(next.pathname, entry.path) || !pathSegments(next.pathname.slice(entry.path.length + 1))) {
        await upstream.body?.cancel()
        return text(502, "The upstream redirected outside the connection.", cors)
      }
      gatewayLocation = `${base}${name}${next.pathname.slice(entry.path.length)}${next.search}`
    }
    const out = new Headers()
    for (const [header, value] of upstream.headers) {
      if (droppedResponseHeaders.has(header) || droppedResponsePattern.test(header)) continue
      out.append(header, value)
    }
    const exposed = [...new Set(out.keys())].join(", ")
    for (const [header, value] of Object.entries(cors)) out.set(header, value)
    if (exposed) out.set("access-control-expose-headers", exposed)
    if (gatewayLocation) out.set("location", gatewayLocation)
    out.set("cache-control", "no-store")
    out.set("content-security-policy", "sandbox; default-src 'none'")
    out.set("x-content-type-options", "nosniff")
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out })
  }

  function release(grantId: string, peer: Peer): void {
    const open = openSockets.get(grantId)
    if (!open?.delete(peer) || open.size) return
    openSockets.delete(grantId)
  }

  async function socket(request: Request, name: string, target: URL, entry: Entry, grant: WebContainerGatewayGrant): Promise<Response> {
    if ((openSockets.get(grant.id)?.size ?? 0) >= sockets) return refuseUpgrade(request, text(429, "The grant has too many open WebSockets."))
    let headers: Headers
    try {
      headers = await connectionHeaders(entry.connection)
    }
    catch (error) {
      logged(name, "headers", error, request)
      return refuseUpgrade(request, text(502, "The connection is not available."))
    }
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:"
    const proxy = createWebSocketProxy({
      target,
      headers: Object.fromEntries(headers),
      webSocketOptions: { followRedirects: false, maxPayload: messageBytes },
      maxBufferSize: messageBytes,
      onUpstreamClose: (_peer, details) => {
        if (details.error !== undefined) logged(name, "websocket", details.error, request)
      },
    })
    const timers = new WeakMap<Peer, ReturnType<typeof setTimeout>>()
    const finish = (peer: Peer, details: { code?: number, reason?: string }) => {
      clearTimeout(timers.get(peer))
      release(grant.id, peer)
      return proxy.close?.(peer, details)
    }
    const end = (peer: Peer, code: number, reason: string) => {
      peer.close(code, reason)
      void finish(peer, { code, reason })
    }
    const expire = (peer: Peer) => {
      const left = grant.expiresAt - Date.now()
      if (left <= 0) return end(peer, 1008, "The grant expired.")
      timers.set(peer, setTimeout(expire, Math.min(left, maxTimer), peer))
    }
    const hooks: Partial<Hooks> = {
      ...proxy,
      open(peer) {
        if (grant.expiresAt <= Date.now()) return peer.close(1008, "The grant expired.")
        const open = openSockets.get(grant.id) ?? new Set()
        openSockets.set(grant.id, open)
        if (open.size >= sockets) return peer.close(1008, "The grant has too many open WebSockets.")
        open.add(peer)
        expire(peer)
        return proxy.open?.(peer)
      },
      message(peer, message) {
        if (message.uint8Array().byteLength > messageBytes) return end(peer, 1009, "The message is too large.")
        return proxy.message?.(peer, message)
      },
      close: finish,
      error(peer, error) {
        clearTimeout(timers.get(peer))
        release(grant.id, peer)
        return proxy.error?.(peer, error)
      },
    }
    setWebSocketHooks(request, hooks)
    return Object.assign(new Response(null, { status: 426 }), { crossws: hooks })
  }

  return {
    async fetch(request) {
      const upgrade = request.headers.get("upgrade")?.toLowerCase() === "websocket"
      const refuse = (status: number, body: string, headers?: Record<string, string>) => upgrade ? refuseUpgrade(request, text(status, body, headers)) : text(status, body, headers)
      const url = new URL(request.url)
      if (!url.pathname.startsWith(base)) return refuse(404, "Not found.")
      if (request.method === "OPTIONS" && request.headers.has("access-control-request-method")) return preflight(request)
      if (refusedMethods.has(request.method)) return refuse(405, "The method is not allowed.")
      const [name = "", ...rest] = url.pathname.slice(base.length).split("/")
      const segments = pathSegments(rest.join("/"))
      if (!segments) return refuse(400, "The path leaves the connection.")
      let grant: WebContainerGatewayGrant | undefined
      try {
        grant = await options.authorize(request)
      }
      catch (error) {
        logged(name, "authorize", error, request)
        return refuse(500, "The gateway could not check the request.")
      }
      if (!grant || grant.expiresAt <= Date.now()) return refuse(401, "The request has no valid grant.")
      const origin = request.headers.get("origin")
      const site = request.headers.get("sec-fetch-site")
      const sameOrigin = site === null || (site === "same-origin" && url.host === URL.parse(grant.origin)?.host)
      if (origin === null ? upgrade || !sameOrigin : origin !== grant.origin)
        return refuse(403, "The request comes from another origin.")
      const cors = { "access-control-allow-credentials": "true", "access-control-allow-origin": grant.origin, "vary": "Origin" }
      if (!grant.connections.includes(name)) return refuse(403, "The grant does not include this connection.", cors)
      const entry = connections.get(name)
      if (!entry) return refuse(404, "The connection does not exist.", cors)
      const target = new URL(entry.url)
      target.pathname = rest.length ? `${entry.path}/${segments.join("/")}` : entry.path || "/"
      target.search = url.search
      if (target.origin !== entry.origin || !inside(target.pathname, entry.path)) return refuse(400, "The path leaves the connection.", cors)
      return upgrade ? socket(request, name, target, entry, grant) : forward(request, name, target, entry, grant, cors)
    },
  }
}

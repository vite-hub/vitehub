import { once } from "node:events"
import { request as httpRequest, createServer, type IncomingHttpHeaders } from "node:http"
import type { AddressInfo } from "node:net"
import { posix } from "node:path"
import { defineHooks, type Hooks, type Peer } from "crossws"
import nodeAdapter from "crossws/adapters/node"
import { serve } from "crossws/server"
import NodeWebSocketBase from "crossws/websocket"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { createWebContainerGateway, type WebContainerGatewayGrant, type WebContainerGatewayOptions } from "../src/gateway.ts"

const NodeWebSocket = NodeWebSocketBase as unknown as new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocket
const origin = "https://app-1.apps.example"
const secret = "sk-live-0123456789"
const seen: { method: string, url: string, headers: IncomingHttpHeaders, body: string }[] = []
const handshakes: IncomingHttpHeaders[] = []
const upstreamSockets = new Set<{ close(): void }>()
let release: () => void = () => {}

const upstreamWs = nodeAdapter({
  hooks: defineHooks({
    upgrade: request => ({ headers: request.headers.get("sec-websocket-protocol") ? { "sec-websocket-protocol": "chat" } : {} }),
    open(peer) {
      handshakes.push(Object.fromEntries(peer.request.headers))
      upstreamSockets.add(peer)
    },
    message(peer, message) {
      peer.send(typeof message.rawData === "string" ? `echo:${message.rawData}` : message.uint8Array())
    },
    close(peer) {
      upstreamSockets.delete(peer)
    },
  }),
})

const upstream = createServer(async (req, res) => {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk as Buffer)
  seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() })
  const path = posix.normalize(decodeURIComponent(new URL(req.url!, "http://upstream").pathname).replace(/\\/g, "/").replace(/;[^/]*/g, ""))
  if (!path.startsWith("/v1/") && path !== "/v1") return res.writeHead(200).end("LEAK")
  if (path === "/v1/inside") return res.writeHead(302, { location: "/v1/landing?from=inside" }).end()
  if (path === "/v1/outside") return res.writeHead(302, { location: `https://user:${secret}@evil.example/steal?key=${secret}` }).end()
  if (path === "/v1/sibling") return res.writeHead(302, { location: "/v1-other/x" }).end()
  if (path === "/v1/headers") {
    return res.writeHead(200, {
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=3600",
      "clear-site-data": "\"cookies\"",
      "content-type": "application/json",
      "set-cookie": ["session=upstream; Path=/", "other=1"],
      "x-total": "3",
    }).end("{}")
  }
  if (path === "/v1/stream") {
    res.writeHead(200, { "content-type": "text/plain" })
    res.write("first;")
    await new Promise<void>(resolve => (release = resolve))
    return res.end("second")
  }
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ path, body: Buffer.concat(chunks).toString() }))
})
upstream.on("upgrade", (req, socket, head) => upstreamWs.handleUpgrade(req, socket, head))

const grants = new Map<string, WebContainerGatewayGrant>()
let upstreamUrl = ""
let gatewayUrl = ""
let rotation = 0
let gateway: Awaited<ReturnType<typeof start>>

function grant(token: string, overrides: Partial<WebContainerGatewayGrant> = {}): string {
  grants.set(token, { id: token, origin, connections: ["api"], expiresAt: Date.now() + 60_000, ...overrides })
  return `grant=${token}`
}

async function start(options: Partial<WebContainerGatewayOptions> = {}) {
  const handler = createWebContainerGateway({
    base: "/gw",
    connections: {
      api: { type: "http", url: `${upstreamUrl}/v1/`, headers: { "X-Api-Key": secret, "x-rotating": () => `token-${++rotation}` } },
      other: { type: "http", url: `${upstreamUrl}/v1` },
      people: { type: "http", url: `${upstreamUrl}/v1`, forwardAuthorization: true },
      service: { type: "http", url: `${upstreamUrl}/v1`, headers: { authorization: secret }, forwardAuthorization: true },
    },
    authorize: request => grants.get(/(?:^|;\s*)grant=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? ""),
    ...options,
  })
  const server = serve({ fetch: handler.fetch, websocket: {}, port: 0, hostname: "127.0.0.1", silent: true })
  await server.ready()
  return server
}

function raw(path: string, headers: Record<string, string> = {}, method = "GET", body?: string) {
  const url = new URL(gatewayUrl)
  return new Promise<{ status: number, headers: IncomingHttpHeaders, body: string }>((resolve, reject) => {
    const req = httpRequest({ host: url.hostname, port: url.port, path, method, headers }, async (res) => {
      const chunks: Buffer[] = []
      for await (const chunk of res) chunks.push(chunk as Buffer)
      resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks).toString() })
    })
    req.on("error", reject)
    req.end(body)
  })
}

function socket(path: string, headers: Record<string, string>, protocols: string[] = []) {
  const ws = new NodeWebSocket(`${gatewayUrl.replace("http", "ws")}${path}`, protocols, { headers })
  ws.binaryType = "arraybuffer"
  const messages: unknown[] = []
  ws.addEventListener("message", event => messages.push(event.data))
  const opened = new Promise<boolean>((resolve) => {
    ws.addEventListener("open", () => resolve(true))
    ws.addEventListener("error", () => resolve(false))
  })
  const closed = new Promise<{ code: number, reason: string }>(resolve => ws.addEventListener("close", event => resolve({ code: event.code, reason: event.reason })))
  return { ws, messages, opened, closed }
}

async function until(check: () => boolean) {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 3000, interval: 10 })
}

beforeAll(async () => {
  upstream.listen(0, "127.0.0.1")
  await once(upstream, "listening")
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`
  gateway = await start()
  gatewayUrl = gateway.url!.replace(/\/$/, "")
})

afterEach(() => {
  seen.length = 0
  handshakes.length = 0
  grants.clear()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await gateway.close(true)
  for (const peer of upstreamSockets) peer.close()
  upstream.closeAllConnections()
  upstream.close()
})

describe("HTTP", () => {
  it("forwards a request to the connection with its headers and streams the body both ways", async () => {
    const cookie = grant("good")
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ === 3) return controller.close()
        controller.enqueue(new TextEncoder().encode(`part${sent};`))
      },
    })
    const response = await fetch(`${gatewayUrl}/gw/api/items?q=1`, { method: "POST", body, duplex: "half", headers: { cookie, origin } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ path: "/v1/items", body: "part1;part2;part3;" })
    expect(seen[0]).toMatchObject({ method: "POST", url: "/v1/items?q=1" })
    expect(seen[0]!.headers["x-api-key"]).toBe(secret)

    const stream = await fetch(`${gatewayUrl}/gw/api/stream`, { headers: { cookie, origin } })
    const reader = stream.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first;")
    release()
    let rest = ""
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += new TextDecoder().decode(chunk.value)
    expect(rest).toBe("second")
  })

  it("ends a streamed response when its grant expires", async () => {
    const response = await fetch(`${gatewayUrl}/gw/api/stream`, { headers: { cookie: grant("short", { expiresAt: Date.now() + 300 }), origin } })
    const reader = response.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first;")
    await expect(reader.read()).rejects.toThrow()
    release()
  })

  it.each([
    ["/gw/api/..%2f..%2fsecret", 400],
    ["/gw/api/%2e%2e%2fsecret", 400],
    ["/gw/api/x%2F..%2F..%2Fsecret", 400],
    ["/gw/api/..%5csecret", 400],
    ["/gw/api/..\\..\\secret", 404],
    ["/gw/api/..;/secret", 400],
    ["/gw/api/a%00b", 400],
    ["/gw/api/%2e;x/secret", 400],
    ["/gw/api//127.0.0.1/secret", 400],
    ["/gw/api/http://127.0.0.1/secret", 400],
    ["/gw/api/http:%2f%2f127.0.0.1%2fsecret", 400],
    ["/gw/api/../../secret", 404],
    ["/gw/api/%2e%2e/%2e%2e/secret", 404],
  ])("keeps %s inside the connection", async (path, status) => {
    const response = await raw(path, { cookie: grant("good"), origin })
    expect(response.status).toBe(status)
    expect(response.body).not.toContain("LEAK")
    expect(seen).toEqual([])
  })

  it("refuses an unknown name and a name that the grant does not include", async () => {
    const cookie = grant("good", { connections: ["api", "__proto__", "missing"] })
    expect((await raw("/gw/__proto__/x", { cookie, origin })).status).toBe(404)
    expect((await raw("/gw/missing/x", { cookie, origin })).status).toBe(404)
    expect((await raw("/gw/other/x", { cookie, origin })).status).toBe(403)
    expect((await raw("/gw/undefined/x", { cookie, origin })).status).toBe(403)
    expect(seen).toEqual([])
  })

  it("refuses a request without a grant or with an expired grant", async () => {
    expect((await raw("/gw/api/x", { origin })).status).toBe(401)
    expect((await raw("/gw/api/x", { cookie: grant("old", { expiresAt: Date.now() - 1 }), origin })).status).toBe(401)
    expect(seen).toEqual([])
  })

  it("refuses a foreign origin and a cross-site request without an origin", async () => {
    const cookie = grant("good")
    expect((await raw("/gw/api/x", { cookie, origin: "https://app-2.apps.example" })).status).toBe(403)
    expect((await raw("/gw/api/x", { cookie, "sec-fetch-site": "same-site" })).status).toBe(403)
    expect((await raw("/gw/api/x", { cookie, "sec-fetch-site": "same-origin" })).status).toBe(403)
    expect(seen).toEqual([])
    expect((await raw("/gw/api/x", { cookie, "host": new URL(origin).host, "sec-fetch-site": "same-origin" })).status).toBe(200)
  })

  it("keeps the caller's cookie, credentials, forwarding and hop-by-hop headers from the upstream", async () => {
    const response = await raw("/gw/api/x", {
      "authorization": "Bearer reader",
      "connection": "keep-alive, x-hop",
      "cookie": grant("good"),
      "forwarded": "for=1.2.3.4",
      origin,
      "proxy-authorization": "Basic cmVhZGVy",
      "x-forwarded-for": "1.2.3.4",
      "x-hop": "1",
      "x-kept": "yes",
      "remote-user": "admin",
      "x-auth-request-user": "admin",
      "x-original-url": "/admin",
      "x-remote-user": "admin",
      "x-rewrite-url": "/admin",
      "x-webauth-user": "admin",
      "x_forwarded_user": "admin",
    })
    expect(response.status).toBe(200)
    const headers = seen[0]!.headers
    for (const name of ["authorization", "cookie", "forwarded", "origin", "proxy-authorization", "x-forwarded-for", "x-hop", "remote-user", "x-auth-request-user", "x-original-url", "x-remote-user", "x-rewrite-url", "x-webauth-user", "x_forwarded_user"]) expect(headers[name], name).toBeUndefined()
    expect(headers["x-kept"]).toBe("yes")
  })

  it("sends the caller's Authorization only on a connection that forwards it and does not set its own", async () => {
    const cookie = grant("good", { connections: ["api", "people", "service"] })
    for (const name of ["api", "people", "service"]) await raw(`/gw/${name}/x`, { authorization: "Bearer reader", cookie, origin })
    expect(seen.map(request => request.headers.authorization)).toEqual([undefined, "Bearer reader", secret])
    expect(seen[1]!.headers.cookie).toBeUndefined()
  })

  it("keeps the headers of the connection when the caller sends the same names", async () => {
    await raw("/gw/api/x", { "cookie": grant("good"), origin, "x-api-key": "forged", "X-Rotating": "forged", "x_api_key": "forged" })
    await raw("/gw/api/x", { cookie: grant("good"), origin })
    expect(seen[0]!.headers["x-api-key"]).toBe(secret)
    expect(seen[0]!.headers.x_api_key).toBeUndefined()
    expect(seen[0]!.headers["x-rotating"]).toMatch(/^token-\d+$/)
    expect(seen[1]!.headers["x-rotating"]).not.toBe(seen[0]!.headers["x-rotating"])
  })

  it("keeps upstream cookies, CORS and caching headers from the reader", async () => {
    const response = await raw("/gw/api/headers", { cookie: grant("good"), origin })
    expect(response.headers["set-cookie"]).toBeUndefined()
    expect(response.headers["clear-site-data"]).toBeUndefined()
    expect(response.headers["access-control-allow-origin"]).toBe(origin)
    expect(response.headers["access-control-allow-credentials"]).toBe("true")
    expect(response.headers["access-control-expose-headers"]).toBe("content-type, date, x-total")
    expect(response.headers["cache-control"]).toBe("no-store")
    expect(response.headers["x-total"]).toBe("3")
  })

  it("rewrites a redirect inside the connection and refuses one that leaves it without its target", async () => {
    const inside = await raw("/gw/api/inside", { cookie: grant("good"), origin })
    expect(inside.status).toBe(302)
    expect(inside.headers.location).toBe("/gw/api/landing?from=inside")
    for (const path of ["/gw/api/outside", "/gw/api/sibling"]) {
      const outside = await raw(path, { cookie: grant("good"), origin })
      expect(outside.status).toBe(502)
      expect(outside.headers.location).toBeUndefined()
      expect(JSON.stringify(outside)).not.toMatch(/evil|v1-other|sk-live/)
    }
    expect(seen.map(request => request.url)).toEqual(["/v1/inside", "/v1/outside", "/v1/sibling"])
  })

  it("answers a preflight with the exact origin and never with a wildcard", async () => {
    const response = await raw("/gw/api/x", { "access-control-request-headers": "content-type, x-custom", "access-control-request-method": "PUT", origin }, "OPTIONS")
    expect(response.status).toBe(204)
    expect(response.headers).toMatchObject({
      "access-control-allow-credentials": "true",
      "access-control-allow-headers": "content-type, x-custom",
      "access-control-allow-methods": "PUT",
      "access-control-allow-origin": origin,
    })
    expect((await raw("/gw/api/x", { "access-control-request-method": "PUT", "origin": "null" }, "OPTIONS")).status).toBe(403)
    expect((await raw("/gw/api/x", { "access-control-request-method": "PUT", "origin": "*" }, "OPTIONS")).status).toBe(403)
    expect(seen).toEqual([])
  })

  it("sends nothing when the grant expires while a header resolves", async () => {
    const slow = await start({
      connections: { api: { type: "http", url: upstreamUrl, headers: { "x-slow": () => new Promise(resolve => setTimeout(resolve, 60, "late")) } } },
      authorize: () => ({ id: "slow", origin, connections: ["api"], expiresAt: Date.now() + 20 }),
    })
    try {
      expect((await fetch(`${slow.url}gw/api/x`, { headers: { origin } })).status).toBe(401)
      expect(seen).toEqual([])
    }
    finally {
      await slow.close(true)
    }
  })

  it("does not echo a credential in a response or a log", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const closed = createServer()
    closed.listen(0, "127.0.0.1")
    await once(closed, "listening")
    const deadUrl = `http://127.0.0.1:${(closed.address() as AddressInfo).port}/hooks/${secret}`
    closed.close()
    const failing = await start({
      connections: {
        dead: { type: "http", url: deadUrl, headers: { authorization: `Bearer ${secret}` } },
        broken: { type: "http", url: upstreamUrl, headers: { authorization: () => Promise.reject(new Error(`token ${secret} was revoked`)) } },
      },
      authorize: () => ({ id: "g", origin, connections: ["dead", "broken"], expiresAt: Date.now() + 60_000 }),
    })
    try {
      const base = failing.url!.replace(/\/$/, "")
      const responses = await Promise.all(["/gw/dead/x", "/gw/broken/x"].map(async (path) => {
        const response = await fetch(`${base}${path}`, { headers: { origin } })
        return { status: response.status, headers: [...response.headers], body: await response.text() }
      }))
      expect(responses.map(response => response.status)).toEqual([502, 502])
      expect(warn).toHaveBeenCalledTimes(2)
      expect(JSON.stringify([responses, warn.mock.calls])).not.toContain(secret)
      expect(warn.mock.calls.flat().join("\n")).toContain("connection \"dead\": request failed (ECONNREFUSED)")
    }
    finally {
      await failing.close(true)
    }
  })
})

describe("WebSocket", () => {
  it("connects to the connection with its headers, without the caller's cookie", async () => {
    const client = socket("/gw/api/live?room=1", { cookie: grant("good"), origin }, ["chat"])
    expect(await client.opened).toBe(true)
    expect(client.ws.protocol).toBe("chat")
    client.ws.send("hi")
    client.ws.send(new Uint8Array([200, 201]))
    await until(() => client.messages.length === 2)
    expect(client.messages[0]).toBe("echo:hi")
    expect([...new Uint8Array(client.messages[1] as ArrayBuffer)]).toEqual([200, 201])
    expect(handshakes[0]).toMatchObject({ "x-api-key": secret })
    expect(handshakes[0]!.cookie).toBeUndefined()
    expect(handshakes[0]!.origin).toBeUndefined()
    client.ws.close()
    await client.closed
  })

  it("refuses a socket without an origin or from a foreign origin", async () => {
    const variants: Record<string, string>[] = [{ cookie: grant("good") }, { cookie: grant("good"), origin: "https://app-2.apps.example" }]
    for (const headers of variants) {
      const client = socket("/gw/api/live", headers)
      expect(await client.opened).toBe(false)
    }
    expect(handshakes).toEqual([])
  })

  it("refuses an expired grant, and closes an open socket when its grant expires", async () => {
    expect(await socket("/gw/api/live", { cookie: grant("old", { expiresAt: Date.now() - 1 }), origin }).opened).toBe(false)
    const client = socket("/gw/api/live", { cookie: grant("short", { expiresAt: Date.now() + 400 }), origin })
    expect(await client.opened).toBe(true)
    await until(() => upstreamSockets.size === 1)
    expect(await client.closed).toEqual({ code: 1008, reason: "The grant expired." })
    await until(() => upstreamSockets.size === 0)
  })

  it("limits open sockets per grant and message size", async () => {
    const limited = await start({ limits: { sockets: 2, messageBytes: 1024 } })
    const base = limited.url!.replace(/\/$/, "").replace("http", "ws")
    const open = (cookie: string) => {
      const ws = new NodeWebSocket(`${base}/gw/api/live`, [], { headers: { cookie, origin } })
      return {
        ws,
        opened: new Promise<boolean>(resolve => (ws.addEventListener("open", () => resolve(true)), ws.addEventListener("error", () => resolve(false)))),
        closed: new Promise<number>(resolve => ws.addEventListener("close", event => resolve(event.code))),
      }
    }
    try {
      const cookie = grant("many")
      const [first, second] = [open(cookie), open(cookie)]
      expect([await first.opened, await second.opened]).toEqual([true, true])
      expect(await open(cookie).opened).toBe(false)
      const another = open(grant("another"))
      expect(await another.opened).toBe(true)

      await until(() => handshakes.length === 3)
      first.ws.send("x".repeat(2000))
      expect(await first.closed).toBe(1009)
      const fourth = open(cookie)
      expect(await fourth.opened).toBe(true)
      for (const { ws } of [second, another, fourth]) ws.close()
      await until(() => upstreamSockets.size === 0)
    }
    finally {
      await limited.close(true)
    }
  })

  it("counts sockets whose upgrades passed the limit at the same time", async () => {
    const limited = createWebContainerGateway({
      connections: { api: { type: "http", url: `${upstreamUrl}/v1` } },
      authorize: () => ({ id: "race", origin, connections: ["api"], expiresAt: Date.now() + 60_000 }),
      limits: { sockets: 1 },
    })
    const request = () => new Request(`${gatewayUrl}/api/live`, { headers: { origin, upgrade: "websocket" } })
    const [first, second] = await Promise.all([limited.fetch(request()), limited.fetch(request())]) as (Response & { crossws: Partial<Hooks> })[]
    const peer = (id: string) => ({ id, request: request(), close: vi.fn(), send: vi.fn() }) as unknown as Peer & { close: ReturnType<typeof vi.fn> }
    const [a, b] = [peer("a"), peer("b")]
    await first!.crossws.open!(a)
    await second!.crossws.open!(b)
    expect(b.close).toHaveBeenCalledWith(1008, "The grant has too many open WebSockets.")
    expect(a.close).not.toHaveBeenCalled()
    await until(() => upstreamSockets.size === 1)
    await first!.crossws.close!(a, { code: 1000 })
    await until(() => upstreamSockets.size === 0)
  })

  it("opens no upstream socket when the grant expires during the upgrade", async () => {
    const late = createWebContainerGateway({
      connections: { api: { type: "http", url: `${upstreamUrl}/v1` } },
      authorize: () => ({ id: "late", origin, connections: ["api"], expiresAt: Date.now() + 20 }),
    })
    const request = new Request(`${gatewayUrl}/api/live`, { headers: { origin, upgrade: "websocket" } })
    const { crossws } = await late.fetch(request) as Response & { crossws: Partial<Hooks> }
    await new Promise(resolve => setTimeout(resolve, 40))
    const peer = { id: "late", request, close: vi.fn(), send: vi.fn() }
    await crossws.open!(peer as unknown as Peer)
    expect(peer.close).toHaveBeenCalledWith(1008, "The grant expired.")
    expect(upstreamSockets.size).toBe(0)
  })

  it("does not echo a credential when the upstream refuses the handshake", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const refusing = createServer((_req, res) => res.writeHead(401).end(`bad key ${secret}`))
    refusing.on("upgrade", (_req, socket) => socket.end(`HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\nx-echo: ${secret}\r\n\r\n`))
    refusing.listen(0, "127.0.0.1")
    await once(refusing, "listening")
    const proxy = await start({
      connections: { api: { type: "http", url: `http://127.0.0.1:${(refusing.address() as AddressInfo).port}/${secret}`, headers: { authorization: secret } } },
    })
    try {
      const ws = new NodeWebSocket(`${proxy.url!.replace("http", "ws")}gw/api/live`, [], { headers: { cookie: grant("good"), origin } })
      const closed = await new Promise<{ code: number, reason: string }>(resolve => ws.addEventListener("close", event => resolve({ code: event.code, reason: event.reason })))
      expect(closed.code).toBe(1011)
      expect(JSON.stringify([closed, warn.mock.calls])).not.toContain(secret)
    }
    finally {
      await proxy.close(true)
      refusing.close()
    }
  })
})

describe("options", () => {
  const authorize = () => undefined
  it.each([
    [{ "Api": { type: "http", url: "https://api.example" } }, "lowercase"],
    [{ api: { type: "http", url: `https://user:${secret}@api.example` } }, "user name or password"],
    [{ api: { type: "http", url: "https://api.example/?key=1" } }, "query"],
    [{ api: { type: "http", url: "ftp://api.example" } }, "http: or https:"],
    [{ api: { type: "http", url: "https://api.example", headers: { host: "other" } } }, "header \"host\""],
  ] as const)("refuses connections %j", (connections, problem) => {
    expect(() => createWebContainerGateway({ connections, authorize })).toThrow(expect.objectContaining({
      code: "WEB_CONTAINER_GATEWAY_OPTIONS_INVALID",
      message: expect.not.stringContaining(secret),
    }))
    expect(() => createWebContainerGateway({ connections, authorize })).toThrow(problem)
  })

  it("refuses a base without a leading slash and a limit that is not a whole number", () => {
    expect(() => createWebContainerGateway({ connections: {}, authorize, base: "gw" })).toThrow("base must start")
    expect(() => createWebContainerGateway({ connections: {}, authorize, limits: { sockets: 0.5 } })).toThrow("limits.sockets")
  })
})

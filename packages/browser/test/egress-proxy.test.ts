import { createServer, request, setGlobalProxyFromEnv } from "node:http"

import { privateAddressRange } from "@vite-hub/runtime/internal/egress"
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { startEgressProxy } from "../src/internal/egress-proxy.ts"

import type { LookupAddress } from "node:dns"
import type { IncomingMessage, Server } from "node:http"
import type { AddressInfo, Socket } from "node:net"
import type { EgressBlock, EgressProxy, EgressProxyOptions } from "../src/internal/egress-proxy.ts"

const answers: Record<string, string[]> = {
  "forwarded.test": ["127.0.0.1"],
  "mixed.test": ["127.0.0.1", "10.0.0.1"],
  "private.test": ["10.0.0.5"],
  "public.test": ["127.0.0.1"],
}
const lookups: string[] = []
const options: EgressProxyOptions = {
  addressRange: address => address === "127.0.0.1" ? undefined : privateAddressRange(address),
  lookup(hostname, _options, callback) {
    lookups.push(hostname)
    const addresses: LookupAddress[] = (answers[hostname] ?? []).map(address => ({ address, family: 4 }))
    if (!addresses.length) return callback(Object.assign(new Error(`${hostname} not found`), { code: "ENOTFOUND" }), [])
    callback(null, addresses)
  },
}

let server: Server
let port: number
let proxy: EgressProxy
const seen: string[] = []
const blocked: EgressBlock[] = []
let abortOrigin: (() => void) | undefined

beforeAll(async () => {
  server = createServer((incoming, response) => {
    seen.push(`${incoming.headers.host} ${incoming.url} ${incoming.headers["proxy-connection"] ?? "-"}`)
    if (incoming.url === "/truncated") {
      abortOrigin = () => response.destroy()
      response.writeHead(200, { "content-length": 20 }).write("partial")
      return
    }
    response.writeHead(200, { "content-type": "text/plain" }).end("ok")
  })
  server.on("upgrade", (incoming: IncomingMessage, socket: Socket) => {
    seen.push(`upgrade ${incoming.headers.host} ${incoming.url}`)
    socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  port = (server.address() as AddressInfo).port
  proxy = await startEgressProxy(options)
  proxy.onBlocked(block => blocked.push(block))
})

afterEach(() => {
  abortOrigin = undefined
  seen.length = 0
  blocked.length = 0
  lookups.length = 0
})

afterAll(async () => {
  await proxy.close()
  await new Promise(resolve => server.close(resolve))
})

function proxyRequest(init: { headers?: Record<string, string>, method?: string, path: string }) {
  const { port: proxyPort } = new URL(proxy.url)
  const host = URL.canParse(init.path) ? new URL(init.path).host : init.path
  return request({ agent: false, headers: { host, ...init.headers }, host: "127.0.0.1", method: init.method ?? "GET", path: init.path, port: proxyPort })
}

function get(url: string): Promise<{ body: string, status: number } | { error: string }> {
  return new Promise((resolve) => {
    const outgoing = proxyRequest({ headers: { "proxy-connection": "keep-alive" }, path: url })
    outgoing.once("response", (response) => {
      let body = ""
      response.on("data", (chunk: Buffer) => { body += chunk.toString() })
      response.once("end", () => resolve({ body, status: response.statusCode ?? 0 }))
    })
    outgoing.once("error", error => resolve({ error: error.message }))
    outgoing.end()
  })
}

it("keeps HTTP on the checked connection when Node has a global proxy", async () => {
  const restore = setGlobalProxyFromEnv({ http_proxy: "http://127.0.0.1:1" })
  try {
    expect(await get(`http://public.test:${port}/direct`)).toEqual({ body: "ok", status: 200 })
    expect(seen).toEqual([`public.test:${port} /direct -`])
  }
  finally {
    restore()
  }
})

it("closes the client connection when the origin aborts its response body", async () => {
  const complete = await new Promise<boolean>((resolve, reject) => {
    const outgoing = proxyRequest({ path: `http://public.test:${port}/truncated` })
    outgoing.setTimeout(1500, () => {
      reject(new Error("The proxy left the truncated response open"))
      outgoing.destroy()
    })
    outgoing.once("error", reject)
    outgoing.once("response", (response) => {
      response.once("error", () => resolve(response.complete))
      response.once("end", () => resolve(response.complete))
      response.once("data", () => abortOrigin?.())
      response.resume()
    })
    outgoing.end()
  })
  expect(complete).toBe(false)
})

function tunnel(authority: string): Promise<{ socket?: Socket, status: number }> {
  return new Promise((resolve, reject) => {
    const outgoing = proxyRequest({ method: "CONNECT", path: authority })
    outgoing.once("connect", (response, socket: Socket) => {
      if (response.statusCode !== 200) socket.destroy()
      resolve({ socket: response.statusCode === 200 ? socket : undefined, status: response.statusCode ?? 0 })
    })
    outgoing.once("error", reject)
    outgoing.end()
  })
}

function upgrade(url: string): Promise<number | string> {
  return new Promise((resolve) => {
    const outgoing = proxyRequest({ headers: { connection: "Upgrade", upgrade: "websocket" }, path: url })
    outgoing.once("upgrade", (response, socket: Socket) => {
      socket.destroy()
      resolve(response.statusCode ?? 0)
    })
    outgoing.once("response", response => resolve(response.statusCode ?? 0))
    outgoing.once("error", error => resolve(error.message))
    outgoing.end()
  })
}

describe("startEgressProxy()", () => {
  it("forwards a plain HTTP request to the checked address and keeps the Host header", async () => {
    expect(await get(`http://forwarded.test:${port}/page?q=1`)).toEqual({ body: "ok", status: 200 })
    expect(seen).toEqual([`forwarded.test:${port} /page?q=1 -`])
    expect(lookups).toEqual(["forwarded.test"])
  })

  it.each([
    ["a name whose DNS answer is private", "private.test", "private.test resolves to 10.0.0.5, a private address"],
    ["a name with one private answer", "mixed.test", "mixed.test resolves to 10.0.0.1, a private address"],
    ["a loopback address", "127.0.0.1", "is a loopback address"],
    ["a local name", "localhost", "is a local name"],
    ["a name that does not resolve", "missing.test", "could not resolve missing.test"],
  ])("refuses a plain HTTP request to %s without a response", async (_label, host, reason) => {
    expect(await get(`http://${host}:${port}/secret`)).toEqual({ error: expect.stringMatching(/socket hang up|ECONNRESET/) })
    expect(seen).toEqual([])
    expect(blocked).toEqual([{ reason: expect.stringContaining(reason), url: `http://${host}:${port}/secret` }])
  })

  it("tunnels CONNECT to the checked address", async () => {
    const { socket, status } = await tunnel(`public.test:${port}`)
    expect(status).toBe(200)
    const reply = await new Promise<string>((resolve) => {
      let text = ""
      socket!.on("data", (chunk: Buffer) => { text += chunk.toString() })
      socket!.once("end", () => resolve(text))
      socket!.end(`GET /tunneled HTTP/1.1\r\nHost: public.test\r\nConnection: close\r\n\r\n`)
    })
    expect(reply).toMatch(/^HTTP\/1\.1 200/)
    expect(seen).toEqual(["public.test /tunneled -"])
  })

  it.each([`127.0.0.1:${0}`, "private.test:443", "[::1]:443", "169.254.169.254:80"])("refuses CONNECT %s with 403", async (authority) => {
    const { status } = await tunnel(authority.replace(":0", `:${port}`))
    expect(status).toBe(403)
    expect(seen).toEqual([])
    expect(blocked).toHaveLength(1)
  })

  it("refuses a CONNECT without a port", async () => {
    expect((await tunnel("public.test")).status).toBe(400)
    expect(lookups).toEqual([])
  })

  it("passes a WebSocket upgrade to a public host and refuses one to a private host", async () => {
    expect(await upgrade(`http://public.test:${port}/socket`)).toBe(101)
    expect(seen).toEqual([`upgrade public.test:${port} /socket`])
    seen.length = 0
    expect(await upgrade(`http://127.0.0.1:${port}/socket`)).toEqual(expect.stringMatching(/socket hang up|ECONNRESET/))
    expect(seen).toEqual([])
    expect(blocked).toEqual([{ reason: expect.stringContaining("loopback"), url: `http://127.0.0.1:${port}/socket` }])
  })

  it("answers a request that is not in absolute form with 400", async () => {
    expect(await get("/relative")).toEqual({ body: "", status: 400 })
  })

  it("caches verified public addresses per proxy within TTL, never caches blocked hosts, and catches rebinding after TTL", async () => {
    let rebindAddress = "127.0.0.1"
    const isolatedLookups: string[] = []
    const isolatedBlocks: EgressBlock[] = []
    const isolated = await startEgressProxy({
      addressRange: address => address === "127.0.0.1" ? undefined : privateAddressRange(address),
      lookup(hostname, _options, callback) {
        isolatedLookups.push(hostname)
        if (hostname === "rebind-ttl.test") return callback(null, [{ address: rebindAddress, family: 4 }])
        if (hostname === "always-private.test") return callback(null, [{ address: "10.0.0.5", family: 4 }])
        return callback(null, [{ address: "127.0.0.1", family: 4 }])
      },
    })
    isolated.onBlocked(block => isolatedBlocks.push(block))
    const isolatedPort = Number(new URL(isolated.url).port)
    const isolatedGet = (url: string) => new Promise<{ body: string, status: number } | { error: string }>((resolve) => {
      const outgoing = request({ agent: false, headers: { host: new URL(url).host }, host: "127.0.0.1", method: "GET", path: url, port: isolatedPort })
      outgoing.once("response", (response) => {
        let body = ""
        response.on("data", (chunk: Buffer) => { body += chunk.toString() })
        response.once("end", () => resolve({ body, status: response.statusCode ?? 0 }))
      })
      outgoing.once("error", error => resolve({ error: error.message }))
      outgoing.end()
    })

    try {
      const batch = await Promise.all(Array.from({ length: 5 }, (_, i) => isolatedGet(`http://rebind-ttl.test:${port}/a-${i}`)))
      expect(batch).toEqual(Array.from({ length: 5 }, () => ({ body: "ok", status: 200 })))
      expect(await isolatedGet(`http://rebind-ttl.test:${port}/a-later`)).toEqual({ body: "ok", status: 200 })
      expect(isolatedLookups).toEqual(["rebind-ttl.test"])

      expect(await isolatedGet(`http://always-private.test:${port}/1`)).toEqual({ error: expect.stringMatching(/socket hang up|ECONNRESET/) })
      expect(await isolatedGet(`http://always-private.test:${port}/2`)).toEqual({ error: expect.stringMatching(/socket hang up|ECONNRESET/) })
      expect(isolatedLookups.filter(host => host === "always-private.test")).toHaveLength(2)

      const now = Date.now()
      const nowSpy = vi.spyOn(Date, "now").mockReturnValue(now + 5_001)
      try {
        rebindAddress = "10.0.0.9"
        expect(await isolatedGet(`http://rebind-ttl.test:${port}/after-rebind`)).toEqual({ error: expect.stringMatching(/socket hang up|ECONNRESET/) })
        expect(isolatedLookups.filter(host => host === "rebind-ttl.test")).toHaveLength(2)
        expect(isolatedBlocks).toContainEqual({
          reason: "rebind-ttl.test resolves to 10.0.0.9, a private address",
          url: `http://rebind-ttl.test:${port}/after-rebind`,
        })
      }
      finally {
        nowSpy.mockRestore()
      }
    }
    finally {
      await isolated.close()
    }
  })
})

import { createServer } from "node:http"

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { publicFetch as webPublicFetch } from "../src/fetch.ts"
import { privateAddressRange } from "../src/internal/egress.ts"
import { createPublicFetch } from "../src/internal/public-fetch.ts"
import { createNodeTransport } from "../src/internal/public-fetch-node.ts"

import type { LookupAddress } from "node:dns"
import type { IncomingMessage, Server } from "node:http"
import type { AddressInfo } from "node:net"

const dnsAnswers = new Map<string, string>()

function fakeLookup(hostname: string, _options: object, callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) {
  const address = dnsAnswers.get(hostname)
  if (!address) return callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" }), [])
  callback(null, [{ address, family: address.includes(":") ? 6 : 4 }])
}

const publicFetch = createPublicFetch(createNodeTransport({
  addressRange: address => address === "127.0.0.1" ? undefined : privateAddressRange(address),
  lookup: fakeLookup,
}))

let server: Server
let port: number
const seen: IncomingMessage[] = []
interface Route { status: number, headers?: Record<string, string>, body?: string }
const routes = new Map<string, (request: IncomingMessage) => Route>()

describe("publicFetch() on Node.js", () => {
  beforeAll(async () => {
    server = createServer((request, response) => {
      seen.push(request)
      let body = ""
      request.on("data", (chunk: Buffer) => body += chunk.toString())
      request.on("end", () => {
        const route = routes.get(request.url ?? "/") ?? ((): Route => ({ status: 200, body: `${request.method} ${request.headers.host} ${body}` }))
        const { status, headers, body: payload } = route(request)
        response.writeHead(status, headers).end(payload)
      })
    })
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve))
    port = (server.address() as AddressInfo).port
  })

  afterAll(() => new Promise<void>(resolve => server.close(() => resolve())))

  afterEach(() => {
    dnsAnswers.clear()
    routes.clear()
    seen.length = 0
  })

  it("fetches a public name and connects to the address that it checked", async () => {
    dnsAnswers.set("public.test", "127.0.0.1")
    const response = await publicFetch(`http://public.test:${port}/hello`)
    expect(response).toBeInstanceOf(Response)
    expect(await response.text()).toBe(`GET public.test:${port} `)
    expect(response.url).toBe(`http://public.test:${port}/hello`)
    expect(response.redirected).toBe(false)
  })

  it("refuses a public name whose DNS answer is a private address, before it connects", async () => {
    dnsAnswers.set("metadata.test", "169.254.169.254")
    await expect(publicFetch(`http://metadata.test:${port}/`)).rejects.toMatchObject({
      code: "RUNTIME_FETCH_BLOCKED",
      message: expect.stringContaining("metadata.test resolves to 169.254.169.254, a link-local address"),
    })
  })

  it("refuses a redirect to a private IP address and never sends that hop", async () => {
    dnsAnswers.set("public.test", "127.0.0.1")
    routes.set("/go", () => ({ status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }))
    await expect(publicFetch(`http://public.test:${port}/go`)).rejects.toMatchObject({
      code: "RUNTIME_FETCH_BLOCKED",
      message: expect.stringContaining("the host 169.254.169.254 is a link-local address"),
    })
    expect(seen.map(request => request.url)).toEqual(["/go"])
  })

  it("refuses a redirect to a name that resolves to a private address", async () => {
    dnsAnswers.set("public.test", "127.0.0.1")
    dnsAnswers.set("db.test", "172.18.0.2")
    routes.set("/go", () => ({ status: 307, headers: { location: `http://db.test:${port}/` } }))
    await expect(publicFetch(`http://public.test:${port}/go`)).rejects.toMatchObject({ code: "RUNTIME_FETCH_BLOCKED" })
    expect(seen).toHaveLength(1)
  })

  it("follows public redirects and reports the final URL", async () => {
    dnsAnswers.set("public.test", "127.0.0.1")
    dnsAnswers.set("other.test", "127.0.0.1")
    routes.set("/start", () => ({ status: 301, headers: { location: "/next" } }))
    routes.set("/next", () => ({ status: 302, headers: { location: `http://other.test:${port}/end` } }))
    const response = await publicFetch(`http://public.test:${port}/start`, { headers: { authorization: "Bearer secret" } })
    expect(await response.text()).toBe(`GET other.test:${port} `)
    expect(response.url).toBe(`http://other.test:${port}/end`)
    expect(response.redirected).toBe(true)
    expect(seen.map(request => request.headers.authorization)).toEqual(["Bearer secret", "Bearer secret", undefined])
  })

  it("keeps the method and body on a 307 and turns a POST into a GET on a 303", async () => {
    dnsAnswers.set("public.test", "127.0.0.1")
    routes.set("/keep", () => ({ status: 307, headers: { location: "/echo" } }))
    routes.set("/see-other", () => ({ status: 303, headers: { location: "/echo" } }))
    expect(await (await publicFetch(`http://public.test:${port}/keep`, { method: "POST", body: "hi" })).text()).toBe(`POST public.test:${port} hi`)
    expect(await (await publicFetch(`http://public.test:${port}/see-other`, { method: "POST", body: "hi" })).text()).toBe(`GET public.test:${port} `)
  })

  it("stops after 10 redirects", async () => {
    dnsAnswers.set("public.test", "127.0.0.1")
    routes.set("/loop", () => ({ status: 302, headers: { location: "/loop" } }))
    await expect(publicFetch(`http://public.test:${port}/loop`)).rejects.toMatchObject({ code: "RUNTIME_FETCH_TOO_MANY_REDIRECTS" })
    expect(seen).toHaveLength(11)
  })

  it("returns the redirect itself with redirect: \"manual\"", async () => {
    dnsAnswers.set("public.test", "127.0.0.1")
    routes.set("/go", () => ({ status: 302, headers: { location: "http://169.254.169.254/" } }))
    const response = await publicFetch(`http://public.test:${port}/go`, { redirect: "manual" })
    expect(response.status).toBe(302)
    expect(response.headers.get("location")).toBe("http://169.254.169.254/")
  })

  it.each(["http://localhost/", "http://2130706433/", "http://[::ffff:127.0.0.1]/", "file:///etc/passwd"])("refuses %s without a request", async (url) => {
    await expect(publicFetch(url)).rejects.toMatchObject({ code: "RUNTIME_FETCH_BLOCKED" })
    expect(seen).toHaveLength(0)
  })
})

describe("publicFetch() without DNS access", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("rejects integrity metadata from a Request or init before sending", async () => {
    const url = "https://public.example/"
    const init = { method: "GET", integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }
    const hostFetch = vi.fn(async () => new Response("unchecked"))
    vi.stubGlobal("fetch", hostFetch)

    await expect(webPublicFetch(new Request(url, init))).rejects.toMatchObject({ code: "RUNTIME_FETCH_INTEGRITY_UNSUPPORTED" })
    await expect(webPublicFetch(url, init)).rejects.toMatchObject({ code: "RUNTIME_FETCH_INTEGRITY_UNSUPPORTED" })
    expect(hostFetch).not.toHaveBeenCalled()
  })

  it("passes the cache option to the host on every hop", async () => {
    const url = "https://public.example/start"
    const hostFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/end" } }))
      .mockResolvedValueOnce(new Response("ok"))
    vi.stubGlobal("fetch", hostFetch)

    await webPublicFetch(new Request(url, { cache: "no-store" }))

    expect(hostFetch).toHaveBeenNthCalledWith(1, url, expect.objectContaining({ cache: "no-store" }))
    expect(hostFetch).toHaveBeenNthCalledWith(2, "https://public.example/end", expect.objectContaining({ cache: "no-store" }))
  })

  it("checks every redirect hop before it calls the host fetch", async () => {
    const hostFetch = vi.fn(async (url: string | URL | Request, _init?: RequestInit) => String(url) === "https://short.example/x"
      ? new Response(null, { status: 302, headers: { location: "http://[::ffff:a9fe:a9fe]/latest/meta-data/" } })
      : new Response("secret"))
    vi.stubGlobal("fetch", hostFetch)
    await expect(webPublicFetch("https://short.example/x")).rejects.toMatchObject({
      code: "RUNTIME_FETCH_BLOCKED",
      message: expect.stringContaining("link-local"),
    })
    expect(hostFetch).toHaveBeenCalledTimes(1)
    expect(hostFetch.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" })
  })
})

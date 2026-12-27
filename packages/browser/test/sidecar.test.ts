import dns from "node:dns/promises"
import { createServer } from "node:http"
import { syncBuiltinESMExports } from "node:module"

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest"

import { privateAddressRange } from "@vite-hub/runtime/internal/egress"

import { createBrowser } from "../src/client.ts"
import { cdpBrowser } from "../src/drivers/cdp.ts"
import { findChromiumExecutable } from "../src/drivers/local.ts"
import { hostBrowserDriver } from "../src/internal/host-driver.ts"
import { defineBrowser, executeBrowserDefinition } from "../src/runtime.ts"
import { startBrowserSidecarWithEgress } from "../src/sidecar.ts"
import { ok } from "./result.ts"

import type { LookupAddress, LookupAllOptions } from "node:dns"
import type { Server } from "node:http"
import type { BrowserSidecar } from "../src/sidecar.ts"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  syncBuiltinESMExports()
})

function stubSocket() {
  const endpoints: string[] = []
  class Socket extends EventTarget {
    readyState = 0
    constructor(readonly endpoint: string) {
      super()
      endpoints.push(endpoint)
      queueMicrotask(() => {
        this.readyState = 1
        this.dispatchEvent(new Event("open"))
      })
    }

    close() {
      this.readyState = 3
      this.dispatchEvent(new Event("close"))
    }

    send(text: string) {
      const { id, method }: { id: number, method: string } = JSON.parse(text)
      const result = method === "Target.createBrowserContext" ? { browserContextId: "context-1" }
        : method === "Target.createTarget" ? { targetId: "target-1" }
          : method === "Target.getBrowserContexts" ? { browserContextIds: ["context-1"] }
            : {}
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id, result }) }))
    }
  }
  vi.stubGlobal("WebSocket", Socket)
  return endpoints
}

describe("cdpBrowser({ egress: \"vitehub-sidecar\" })", () => {
  it("checks each connection after the sidecar confirms its egress proxy", async () => {
    const endpoints = stubSocket()
    const fetch = vi.fn(async (input: URL | string, _init?: RequestInit) => new URL(input).pathname === "/vitehub/sidecar"
      ? Response.json({ browser: "/devtools/browser/abc", egress: "connections" })
      : Response.json({ webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/browser/abc" }))
    vi.stubGlobal("fetch", fetch)
    const driver = cdpBrowser({ egress: "vitehub-sidecar", token: "secret", url: "http://127.0.0.1:9222" })
    expect(driver.capabilities.publicNetwork).toEqual(["connections"])

    const session = await driver.open({ network: "public" })

    expect(session.networkEnforcement).toBe("connections")
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual(["http://127.0.0.1:9222/vitehub/sidecar"])
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ headers: { authorization: "Bearer secret" }, redirect: "manual" })
    expect(endpoints).toEqual(["ws://127.0.0.1:9222/devtools/browser/abc"])
    await session.close()
  })

  it("preserves HTTPS upgrade and query parameters from the sidecar handshake without fetching /json/version", async () => {
    const endpoints = stubSocket()
    const fetch = vi.fn(async (_input: URL | string) => Response.json({ browser: "/devtools/browser/abc", egress: "connections" }))
    vi.stubGlobal("fetch", fetch)

    const session = await cdpBrowser({ egress: "vitehub-sidecar", url: "https://sidecar.example/prefix?token=fixture#frag" }).open({ network: "public" })

    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual(["https://sidecar.example/prefix/vitehub/sidecar?token=fixture#frag"])
    expect(endpoints).toEqual(["wss://sidecar.example/devtools/browser/abc?token=fixture"])
    await session.close()
  })

  it("asks a WebSocket URL for the handshake on its HTTP origin", async () => {
    stubSocket()
    const fetch = vi.fn(async (_input: URL | string) => Response.json({ browser: "/devtools/browser/abc", egress: "connections" }))
    vi.stubGlobal("fetch", fetch)
    const session = await cdpBrowser({ egress: "vitehub-sidecar", url: "wss://browser.example/devtools/browser/abc" }).open({ network: "public" })
    expect(String(fetch.mock.calls[0]?.[0])).toBe("https://browser.example/vitehub/sidecar")
    await session.close()
  })

  it.each([
    ["a 404", () => new Response(null, { status: 404 }), "HTTP 404"],
    ["a redirect", () => new Response(null, { headers: { location: "http://other:9222/vitehub/sidecar" }, status: 302 }), "HTTP 302"],
    ["another answer", () => Response.json({ egress: "none" }), "unexpected answer"],
    ["no browser", () => Response.json({ egress: "connections" }), "unexpected answer"],
  ])("refuses network: \"public\" when the browser answers with %s", async (_name, answer, reason) => {
    const endpoints = stubSocket()
    vi.stubGlobal("fetch", vi.fn(async () => answer()))
    await expect(cdpBrowser({ egress: "vitehub-sidecar", url: "http://browser:9222" }).open({ network: "public" })).rejects.toMatchObject({
      code: "BROWSER_SIDECAR_UNAVAILABLE",
      message: expect.stringContaining(reason),
    })
    expect(endpoints).toEqual([])
  })

  it("refuses a handshake that names another browser than the endpoint", async () => {
    const endpoints = stubSocket()
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ browser: "/devtools/browser/other", egress: "connections" })))
    await expect(cdpBrowser({ egress: "vitehub-sidecar", url: "ws://127.0.0.1:9222/devtools/browser/abc" }).open({ network: "public" })).rejects.toMatchObject({
      code: "BROWSER_SIDECAR_UNAVAILABLE",
      message: expect.stringContaining("another browser"),
    })
    expect(endpoints).toEqual([])
  })

  it("refuses a sidecar handshake whose browser path escapes /devtools/", async () => {
    const endpoints = stubSocket()
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ browser: "/devtools/browser/../../other", egress: "connections" })))
    await expect(cdpBrowser({ egress: "vitehub-sidecar", url: "http://127.0.0.1:9222" }).open({ network: "public" })).rejects.toMatchObject({
      code: "BROWSER_SIDECAR_UNAVAILABLE",
      message: expect.stringContaining("another browser"),
    })
    expect(endpoints).toEqual([])
  })

  it.each([
    ["redirects", () => new Response(null, { headers: { location: "http://other:9222/vitehub/sidecar" }, status: 302 })],
    ["refuses the host", () => new Response("Host header is specified and is not an IP address or localhost.", { status: 500 })],
  ])("fails closed when sidecar handshake %s without DNS fallback or /json/version (#6604)", async (_name, handshake) => {
    const endpoints = stubSocket()
    const lookup = vi.spyOn(dns, "lookup").mockRejectedValue(new Error("Unexpected DNS fallback"))
    syncBuiltinESMExports()
    const fetch = vi.fn(async () => handshake())
    vi.stubGlobal("fetch", fetch)

    await expect(cdpBrowser({ egress: "vitehub-sidecar", url: "http://browser:9222" }).open({ network: "public" })).rejects.toMatchObject({
      code: "BROWSER_SIDECAR_UNAVAILABLE",
    })
    expect(fetch).toHaveBeenCalledExactlyOnceWith(new URL("http://browser:9222/vitehub/sidecar"), expect.objectContaining({ redirect: "manual" }))
    expect(lookup).not.toHaveBeenCalled()
    expect(endpoints).toEqual([])
  })

  it("does not ask for the handshake without network: \"public\"", async () => {
    stubSocket()
    const fetch = vi.fn(async () => Response.json({ webSocketDebuggerUrl: "ws://127.0.0.1:9222/devtools/browser/abc" }))
    vi.stubGlobal("fetch", fetch)
    const session = await cdpBrowser({ egress: "vitehub-sidecar", url: "http://127.0.0.1:9222" }).open()
    expect(session.networkEnforcement).toBeUndefined()
    expect(fetch).toHaveBeenCalledOnce()
    await session.close()
  })

  it("reads BROWSER_CDP_EGRESS on a Node host", () => {
    const env = { BROWSER_CDP_URL: "http://browser:9222" }
    expect(hostBrowserDriver("local", { ...env, BROWSER_CDP_EGRESS: "vitehub-sidecar" }).capabilities.publicNetwork).toEqual(["connections"])
    expect(hostBrowserDriver("local", env).capabilities.publicNetwork).toEqual(["requests"])
    expect(() => hostBrowserDriver("local", { ...env, BROWSER_CDP_EGRESS: "proxy" })).toThrow(expect.objectContaining({ code: "BROWSER_CDP_EGRESS_INVALID" }))
  })
})

describe("startBrowserSidecar without a token", () => {
  it.each([{}, { host: "10.0.0.2", token: " " }])("refuses to listen beyond loopback with %o", async (options) => {
    await expect(startBrowserSidecarWithEgress(options, {})).rejects.toMatchObject({ code: "BROWSER_SIDECAR_TOKEN_REQUIRED" })
  })
})

describe.skipIf(!findChromiumExecutable())("startBrowserSidecar", () => {
  const seen: string[] = []
  const token = "sidecar-token"
  let port: number
  let site: Server
  let publicSite: Server
  let sidecar: BrowserSidecar

  beforeAll(async () => {
    site = createServer((request, response) => {
      seen.push(`${request.headers.host?.split(":")[0]} ${request.url}`)
      if (request.url === "/page") {
        response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><img src="http://127.0.0.1:${port}/private-img">`)
        return
      }
      response.writeHead(200, { "content-type": "text/plain" }).end("ok")
    })
    await new Promise<void>(resolve => site.listen(0, "127.0.0.1", resolve))
    const address = site.address()
    port = typeof address === "object" && address ? address.port : 0
    publicSite = createServer((request, response) => site.emit("request", request, response))
    await new Promise<void>(resolve => publicSite.listen(port, "127.0.0.2", resolve))
    sidecar = await startBrowserSidecarWithEgress({ host: "127.0.0.1", port: 0, sandbox: false, startupTimeout: "45s", token }, {
      addressRange: address => address === "127.0.0.2" ? undefined : privateAddressRange(address),
      lookup: (hostname, _options, callback) => {
        if (hostname === "public.test") callback(null, [{ address: "127.0.0.2", family: 4 }])
        else callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" }), [])
      },
    })
  }, 60_000)

  afterAll(async () => {
    await sidecar?.close()
    for (const server of [site, publicSite]) await new Promise(resolve => server?.close(resolve))
  })

  it("refuses a request without the token, and confirms its egress proxy with it", async () => {
    expect((await fetch(`${sidecar.url}/vitehub/sidecar`)).status).toBe(401)
    const handshake = await fetch(`${sidecar.url}/vitehub/sidecar`, { headers: { authorization: `Bearer ${token}` } })
    expect(await handshake.json()).toEqual({ browser: expect.stringMatching(/^\/devtools\/browser\//), egress: "connections" })
    expect((await fetch(`${sidecar.url}/json/list`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(404)
  })

  it("loads a public page and never requests a private address", async () => {
    const promises: { lookup: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> } = dns
    const lookup = promises.lookup
    vi.spyOn(promises, "lookup").mockImplementation(async (hostname, options) => hostname === "public.test" ? [{ address: "1.1.1.1", family: 4 }] : await lookup(hostname, options))
    syncBuiltinESMExports()
    const client = createBrowser({ driver: cdpBrowser({ egress: "vitehub-sidecar", token, url: sidecar.url }) })
    const load = defineBrowser({
      network: "public",
      run: async (url: string, { browser }) => {
        const { page } = await ok(browser.open())
        await page.goto(url)
        await new Promise(resolve => setTimeout(resolve, 500))
      },
    })
    await executeBrowserDefinition(load, `http://public.test:${port}/page`, { client })
    expect(seen).toContain("public.test /page")
    expect(seen.filter(request => request.includes("private"))).toEqual([])
  }, 60_000)
})

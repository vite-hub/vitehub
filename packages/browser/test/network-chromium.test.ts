import dns from "node:dns/promises"
import { createServer } from "node:http"
import { syncBuiltinESMExports } from "node:module"

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ok } from "./result.ts"

import { privateAddressRange } from "@vite-hub/runtime/internal/egress"

import { createBrowser } from "../src/client.ts"
import { findChromiumExecutable, localBrowserWithEgress } from "../src/drivers/local.ts"
import { defineBrowser, executeBrowserDefinition } from "../src/runtime.ts"

import type { AddressInfo, Socket } from "node:net"
import type { LookupAddress, LookupAllOptions } from "node:dns"
import type { IncomingMessage, Server } from "node:http"
import type { EgressBlock } from "../src/internal/egress-proxy.ts"

const checkedAnswer = "1.1.1.1"
const connectAnswers: Record<string, string> = { "frame.test": "127.0.0.2", "public.test": "127.0.0.2", "rebind.test": "127.0.0.1" }
const resolverRules = `--host-resolver-rules=${Object.entries(connectAnswers).map(([host, address]) => `MAP ${host} ${address}`).join(", ")}`

describe.skipIf(!findChromiumExecutable())("network: \"public\" in local Chromium", () => {
  const servers: Server[] = []
  let port: number
  const seen: string[] = []

  beforeAll(async () => {
    const server = createServer((request, response) => {
      const path = request.url ?? "/"
      seen.push(`${request.headers.host?.split(":")[0]} ${path}`)
      const html = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><body>${body}</body>`)
      if (path === "/page") return html(`<img src="http://127.0.0.1:${port}/private-img"><iframe src="http://frame.test:${port}/frame"></iframe>`)
      if (path === "/frame") return html(`<img src="http://localhost:${port}/private-frame-img">`)
      if (path === "/sockets") return html(`<script>new WebSocket("ws://public.test:${port}/public-ws"); new WebSocket("ws://127.0.0.1:${port}/private-ws")</script>`)
      if (path === "/go") return response.writeHead(302, { location: `http://127.0.0.1:${port}/private-redirect` }).end()
      if (path === "/go-rebind") return response.writeHead(302, { location: `http://rebind.test:${port}/private-rebind-redirect` }).end()
      response.writeHead(200, { "content-type": "text/plain" }).end("ok")
    })
    server.on("upgrade", (request: IncomingMessage, socket: Socket) => {
      seen.push(`${request.headers.host?.split(":")[0]} ${request.url}`)
      socket.destroy()
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    port = (server.address() as AddressInfo).port
    const publicSite = createServer((request, response) => server.emit("request", request, response))
    publicSite.on("upgrade", (request: IncomingMessage, socket: Socket, head: Buffer) => server.emit("upgrade", request, socket, head))
    await new Promise<void>(resolve => publicSite.listen(port, "127.0.0.2", resolve))
    servers.push(server, publicSite)
  })

  beforeEach(() => {
    seen.length = 0
    const promises: { lookup: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> } = dns
    const lookup = promises.lookup
    vi.spyOn(promises, "lookup").mockImplementation(async (hostname, options) => {
      if (connectAnswers[hostname]) return [{ address: checkedAnswer, family: 4 }]
      return await lookup(hostname, options)
    })
    syncBuiltinESMExports()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    syncBuiltinESMExports()
  })

  afterAll(async () => {
    for (const server of servers) await new Promise(resolve => server.close(resolve))
  })

  function client(onProxyBlock?: (block: EgressBlock) => void) {
    const driver = localBrowserWithEgress({ args: [resolverRules], sandbox: false, startupTimeout: "45s" }, {
      addressRange: address => address === "127.0.0.2" ? undefined : privateAddressRange(address),
      lookup: (hostname, _options, callback) => {
        const address = connectAnswers[hostname]
        if (address) callback(null, [{ address, family: 4 }])
        else callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: "ENOTFOUND" }), [])
      },
    })
    return createBrowser({
      driver: {
        ...driver,
        async open(options) {
          const session = await driver.open(options)
          if (onProxyBlock) session.connection.onNetworkBlocked?.(onProxyBlock)
          return session
        },
      },
    })
  }

  const load = (network: "any" | "public", settle = 0) => defineBrowser({
    network,
    run: async (url: string, { browser }) => {
      const { page } = await ok(browser.open())
      await page.goto(url)
      await new Promise(resolve => setTimeout(resolve, settle))
    },
  })

  it("loads the page and its public frame, and never requests a private address", async () => {
    await executeBrowserDefinition(load("public"), `http://public.test:${port}/page`, { client: client() })
    expect(seen).toContain("public.test /page")
    expect(seen).toContain("frame.test /frame")
    expect(seen.filter(request => request.includes("/private"))).toEqual([])
  }, 60_000)

  it("requests the same private addresses without the policy", async () => {
    await executeBrowserDefinition(load("any"), `http://public.test:${port}/page`, { client: client() })
    await expect.poll(() => seen).toEqual(expect.arrayContaining(["127.0.0.1 /private-img", "localhost /private-frame-img"]))
  }, 60_000)

  it("refuses a private page URL", async () => {
    await expect(executeBrowserDefinition(load("public"), `http://127.0.0.1:${port}/`, { client: client() })).rejects.toMatchObject({ code: "BROWSER_NETWORK_BLOCKED" })
    expect(seen).toEqual([])
  }, 60_000)

  it("refuses a host whose DNS answer turns private after the check", async () => {
    const url = `http://rebind.test:${port}/private-rebind`
    const blocks: EgressBlock[] = []
    await expect(executeBrowserDefinition(load("public"), url, { client: client(block => blocks.push(block)) })).rejects.toMatchObject({ code: "BROWSER_NETWORK_BLOCKED" })
    expect(blocks).toContainEqual({
      reason: "rebind.test resolves to 127.0.0.1, a loopback address",
      url,
    })
    expect(seen).toEqual([])
  }, 60_000)

  it("refuses a redirect to a private address", async () => {
    await expect(executeBrowserDefinition(load("public"), `http://public.test:${port}/go`, { client: client() })).rejects.toMatchObject({
      code: "BROWSER_NETWORK_BLOCKED",
      why: expect.stringContaining("127.0.0.1"),
    })
    expect(seen).toEqual(["public.test /go"])
  }, 60_000)

  it("refuses a redirect to a host whose DNS answer turns private", async () => {
    const blocks: EgressBlock[] = []
    await expect(executeBrowserDefinition(load("public"), `http://public.test:${port}/go-rebind`, { client: client(block => blocks.push(block)) })).rejects.toMatchObject({ code: "BROWSER_NETWORK_BLOCKED" })
    expect(blocks).toContainEqual({
      reason: "rebind.test resolves to 127.0.0.1, a loopback address",
      url: `http://rebind.test:${port}/private-rebind-redirect`,
    })
    expect(seen).toEqual(["public.test /go-rebind"])
  }, 60_000)

  it("opens a WebSocket to a public host and refuses one to 127.0.0.1", async () => {
    await executeBrowserDefinition(load("public", 1_000), `http://public.test:${port}/sockets`, { client: client() })
    expect(seen).toContain("public.test /public-ws")
    expect(seen.filter(request => request.includes("/private"))).toEqual([])
  }, 60_000)
})

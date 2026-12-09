import dns from "node:dns/promises"
import { createServer } from "node:http"
import { syncBuiltinESMExports } from "node:module"

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ok } from "./result.ts"

import { createBrowser } from "../src/client.ts"
import { findChromiumExecutable, localBrowser } from "../src/drivers/local.ts"
import { defineBrowser, executeBrowserDefinition } from "../src/runtime.ts"

import type { AddressInfo } from "node:net"
import type { LookupAddress, LookupAllOptions } from "node:dns"
import type { Server } from "node:http"

describe.skipIf(!findChromiumExecutable())("network: \"public\" in local Chromium", () => {
  let server: Server
  let port: number
  const seen: string[] = []

  beforeAll(async () => {
    server = createServer((request, response) => {
      const path = request.url ?? "/"
      seen.push(`${request.headers.host?.split(":")[0]} ${path}`)
      const html = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><body>${body}</body>`)
      if (path === "/page") return html(`<img src="http://127.0.0.1:${port}/private-img"><iframe src="http://frame.test:${port}/frame"></iframe>`)
      if (path === "/frame") return html(`<img src="http://localhost:${port}/private-frame-img">`)
      if (path === "/go") return response.writeHead(302, { location: `http://127.0.0.1:${port}/private-redirect` }).end()
      response.writeHead(200, { "content-type": "text/plain" }).end("ok")
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    port = (server.address() as AddressInfo).port
  })

  beforeEach(() => {
    seen.length = 0
    const dnsAll: { lookup: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> } = dns
    const lookup = dnsAll.lookup
    vi.spyOn(dnsAll, "lookup").mockImplementation(async (hostname, options) => {
      if (hostname === "public.test" || hostname === "frame.test") return [{ address: "1.1.1.1", family: 4 }]
      return await lookup(hostname, options)
    })
    syncBuiltinESMExports()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    syncBuiltinESMExports()
  })

  afterAll(async () => {
    await new Promise(resolve => server.close(resolve))
  })

  function client() {
    return createBrowser({
      driver: localBrowser({
        args: ["--host-resolver-rules=MAP public.test 127.0.0.1, MAP frame.test 127.0.0.1"],
        sandbox: false,
        startupTimeout: "45s",
      }),
    })
  }

  const load = (network: "any" | "public") => defineBrowser({
    network,
    run: async (url: string, { browser }) => {
      const { page } = await ok(browser.open())
      await page.goto(url)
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

  it("refuses a redirect to a private address", async () => {
    await expect(executeBrowserDefinition(load("public"), `http://public.test:${port}/go`, { client: client() })).rejects.toMatchObject({
      code: "BROWSER_NETWORK_BLOCKED",
      message: expect.stringContaining(`http://127.0.0.1:${port}/private-redirect`),
    })
    expect(seen).toEqual(["public.test /go"])
  }, 60_000)
})

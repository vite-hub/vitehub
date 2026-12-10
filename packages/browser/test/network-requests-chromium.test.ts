import { execFileSync } from "node:child_process"
import dns from "node:dns/promises"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { createServer as createSecureServer } from "node:https"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ok } from "./result.ts"

import { createBrowser } from "../src/client.ts"
import { cdpBrowser } from "../src/drivers/cdp.ts"
import { findChromiumExecutable, localBrowser } from "../src/drivers/local.ts"
import { defineBrowser, executeBrowserDefinition } from "../src/runtime.ts"

import type { LookupAddress, LookupAllOptions } from "node:dns"
import type { IncomingMessage, RequestListener, Server } from "node:http"
import type { Socket } from "node:net"
import type { BrowserDriverSession, BrowserPage } from "../src/types.ts"
import type { CDPBrowserConnection } from "../src/internal/connections.ts"

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => server.listen(0, "0.0.0.0", () => {
    const address = server.address()
    if (address && typeof address === "object") resolve(address.port)
    else reject(new TypeError("Expected a TCP address"))
  }))
}

describe.skipIf(!findChromiumExecutable())("network: \"public\" with request checks in a remote Chromium", () => {
  const servers: Server[] = []
  const seen: string[] = []
  let port: number
  let securePort: number
  let certificates: string
  let chromium: BrowserDriverSession<CDPBrowserConnection>

  beforeAll(async () => {
    const privateUrl = (name: string, scheme = "http") => `${scheme}://127.0.0.1:${port}/private-${name}`
    const handle: RequestListener = (request, response) => {
      const path = request.url ?? "/"
      seen.push(`${request.headers.host?.split(":")[0]} ${path}`)
      const html = (body: string) => response.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><body>${body}</body>`)
      if (path === "/sockets") return html(`<script>new WebSocket("ws://public.test:${port}/public-ws"); new WebSocket(${JSON.stringify(privateUrl("ws", "ws"))})</script>`)
      if (path === "/worker") return html(`<script>navigator.serviceWorker.register("/worker.js")</script>`)
      if (path === "/worker.js") return response.writeHead(200, { "content-type": "text/javascript" }).end(`fetch(${JSON.stringify(privateUrl("worker"))})`)
      if (path === "/popup") return html(`<a href=${JSON.stringify(privateUrl("popup"))} target="_blank">open</a>`)
      response.writeHead(200, { "content-type": "text/plain" }).end("ok")
    }
    certificates = await mkdtemp(join(tmpdir(), "vitehub-browser-tls-"))
    const key = join(certificates, "key.pem")
    const cert = join(certificates, "cert.pem")
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=public.test"], { stdio: "ignore" })
    const server = createServer(handle)
    const secureServer = createSecureServer({ cert: await readFile(cert), key: await readFile(key) }, handle)
    server.on("upgrade", (request: IncomingMessage, socket: Socket) => {
      seen.push(`${request.headers.host?.split(":")[0]} ${request.url}`)
      socket.destroy()
    })
    servers.push(server, secureServer)
    port = await listen(server)
    securePort = await listen(secureServer)
    chromium = await localBrowser({
      args: [
        "--host-resolver-rules=MAP public.test 127.0.0.2",
        `--ip-address-space-overrides=127.0.0.2:${port}=public`,
        "--ignore-certificate-errors",
        "--disable-popup-blocking",
      ],
      sandbox: false,
      startupTimeout: "45s",
    }).open()
  }, 60_000)

  beforeEach(() => {
    seen.length = 0
    const promises: { lookup: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> } = dns
    const lookup = promises.lookup
    vi.spyOn(promises, "lookup").mockImplementation(async (hostname, options) => {
      if (hostname === "public.test") return [{ address: "1.1.1.1", family: 4 }]
      return await lookup(hostname, options)
    })
    syncBuiltinESMExports()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    syncBuiltinESMExports()
  })

  afterAll(async () => {
    await chromium?.close()
    for (const server of servers) await new Promise(resolve => server.close(resolve))
    if (certificates) await rm(certificates, { force: true, recursive: true })
  })

  const run = <TResult>(url: string, step: (page: BrowserPage) => Promise<TResult>) => executeBrowserDefinition(defineBrowser({
    network: { access: "public", enforce: "requests" },
    run: async (_input: undefined, { browser }) => {
      const { page } = await ok(browser.open())
      await page.goto(url)
      return await step(page)
    },
  }), undefined, { client: createBrowser({ driver: cdpBrowser({ url: chromium.connection.endpoint }) }) })

  const settle = () => new Promise(resolve => setTimeout(resolve, 1_000))

  it("opens a WebSocket from a public page to a public host, and Chromium refuses one to a private address", async () => {
    await run(`http://public.test:${port}/sockets`, settle)
    expect(seen).toContain("public.test /public-ws")
    expect(seen.filter(request => request.includes("/private"))).toEqual([])
  }, 60_000)

  it("never activates a service worker", async () => {
    const active = await run(`https://public.test:${securePort}/worker`, async (page) => {
      await settle()
      return await page.evaluate("navigator.serviceWorker.getRegistrations().then(registrations => registrations.filter(registration => registration.active).length)")
    })
    expect(active).toBe(0)
    expect(seen).toEqual(expect.arrayContaining(["public.test /worker"]))
    expect(seen.filter(request => request.includes("/private"))).toEqual([])
  }, 60_000)

  it("checks the first request of a new window", async () => {
    await run(`http://public.test:${port}/popup`, async (page) => {
      await page.locator("a").click()
      await settle()
    })
    expect(seen).toContain("public.test /popup")
    expect(seen.filter(request => request.includes("/private"))).toEqual([])
  }, 60_000)
})

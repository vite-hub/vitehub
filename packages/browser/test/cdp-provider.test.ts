import { createServer } from "node:http"
import { once } from "node:events"

import { afterEach, describe, expect, it, vi } from "vitest"
import { ok } from "./result.ts"

import { createBrowser } from "../src/client.ts"
import { cdp } from "../src/controllers/cdp.ts"
import { attachCDPPage } from "../src/internal/cdp-page.ts"
import { hostBrowserDriver } from "../src/internal/host-driver.ts"
import { cdpBrowser } from "../src/drivers/cdp.ts"
import { findChromiumExecutable, localBrowser } from "../src/drivers/local.ts"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function stubSocket() {
  const sockets: Socket[] = []
  const commands: { method: string, params: object }[] = []
  const dispose = vi.fn<() => "fail" | "stall" | undefined>()
  class Socket extends EventTarget {
    readyState = 0
    constructor(readonly endpoint: string) {
      super()
      sockets.push(this)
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
      const { id, method, params }: { id: number, method: string, params: object } = JSON.parse(text)
      commands.push({ method, params })
      const result = method === "Target.createBrowserContext" ? { browserContextId: "context-1" }
        : method === "Target.createTarget" ? { targetId: "target-1" }
          : method === "Target.getBrowserContexts" ? { browserContextIds: ["context-1"] }
            : {}
      const outcome = method === "Target.disposeBrowserContext" ? dispose() : undefined
      if (outcome === "stall") return
      const response = outcome === "fail" ? { id, error: { message: "Temporary failure" } } : { id, result }
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(response) }))
    }
  }
  vi.stubGlobal("WebSocket", Socket)
  return { commands, dispose, sockets }
}

describe("cdpBrowser", () => {
  it("uses the HTTPS proxy authority and query for the browser socket and reuses it across sessions", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { commands, sockets } = stubSocket()
    const fetch = vi.fn(async () => Response.json({ webSocketDebuggerUrl: "ws://localhost:9222/devtools/browser/abc" }))
    vi.stubGlobal("fetch", fetch)
    const driver = cdpBrowser({ url: "https://chromium.example?token=fixture" })
    const session = await driver.open()
    expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ href: "https://chromium.example/json/version?token=fixture" }), { signal: expect.any(AbortSignal) })
    expect(session.connection.endpoint).toBe("wss://chromium.example/devtools/browser/abc?token=fixture")
    expect(session.connection.preferredTargetId).toBe("target-1")
    await session.close()
    await session.close()
    expect(sockets).toHaveLength(1)
    expect(sockets[0]?.readyState).toBe(1)

    const second = await driver.open()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(sockets).toHaveLength(1)
    await second.close()

    await vi.advanceTimersByTimeAsync(5_000)
    expect(sockets[0]?.readyState).toBe(3)
    expect(commands).toEqual([
      { method: "Target.createBrowserContext", params: { disposeOnDetach: true } },
      { method: "Target.createTarget", params: { browserContextId: "context-1", url: "about:blank" } },
      { method: "Target.disposeBrowserContext", params: { browserContextId: "context-1" } },
      { method: "Target.createBrowserContext", params: { disposeOnDetach: true } },
      { method: "Target.createTarget", params: { browserContextId: "context-1", url: "about:blank" } },
      { method: "Target.disposeBrowserContext", params: { browserContextId: "context-1" } },
    ])
  })

  it("auto-reconnects after an unexpected browser WebSocket disconnect", async () => {
    const { sockets } = stubSocket()
    const driver = cdpBrowser({ url: "wss://chromium.example?token=fixture" })
    const first = await driver.open()
    await first.close()
    expect(sockets).toHaveLength(1)

    sockets[0]!.close()

    const second = await driver.open()
    expect(sockets).toHaveLength(2)
    expect(sockets[1]?.readyState).toBe(1)
    await second.close()
  })

  it("connects by IP address when Chromium refuses the host name of the URL", async () => {
    stubSocket()
    const lookup = vi.fn(async () => [{ address: "10.0.0.7", family: 4 }])
    vi.doMock("node:dns/promises", () => ({ lookup }))
    const fetch = vi.fn(async (url: URL) => url.hostname === "browser"
      ? new Response("Host header is specified and is not an IP address or localhost.", { status: 500 })
      : Response.json({ webSocketDebuggerUrl: "ws://localhost:9222/devtools/browser/abc" }))
    vi.stubGlobal("fetch", fetch)
    try {
      const session = await cdpBrowser({ url: "http://browser:9222" }).open()
      expect(lookup).toHaveBeenCalledExactlyOnceWith("browser", { all: true })
      expect(fetch.mock.calls.map(([url]) => url.href)).toEqual(["http://browser:9222/json/version", "http://10.0.0.7:9222/json/version"])
      expect(session.connection.endpoint).toBe("ws://10.0.0.7:9222/devtools/browser/abc")
      await session.close()
    }
    finally {
      vi.doUnmock("node:dns/promises")
    }
  })

  it("tries the next address when a resolved address does not answer", async () => {
    stubSocket()
    vi.doMock("node:dns/promises", () => ({ lookup: vi.fn(async () => [{ address: "fd00::7", family: 6 }, { address: "10.0.0.7", family: 4 }]) }))
    const fetch = vi.fn(async (url: URL) => {
      if (url.hostname === "browser") return new Response("Host header is specified and is not an IP address or localhost.", { status: 500 })
      if (url.hostname === "[fd00::7]") throw new TypeError("fetch failed")
      return Response.json({ webSocketDebuggerUrl: "ws://localhost:9222/devtools/browser/abc" })
    })
    vi.stubGlobal("fetch", fetch)
    try {
      const session = await cdpBrowser({ url: "http://browser:9222" }).open()
      expect(fetch.mock.calls.map(([url]) => url.href)).toEqual(["http://browser:9222/json/version", "http://[fd00::7]:9222/json/version", "http://10.0.0.7:9222/json/version"])
      expect(session.connection.endpoint).toBe("ws://10.0.0.7:9222/devtools/browser/abc")
      await session.close()
    }
    finally {
      vi.doUnmock("node:dns/promises")
    }
  })

  it("keeps the host name when an endpoint fails for another reason", async () => {
    const lookup = vi.fn()
    vi.doMock("node:dns/promises", () => ({ lookup }))
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Internal error", { status: 500 })))
    try {
      await expect(cdpBrowser({ url: "http://browser:9222" }).open()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      expect(lookup).not.toHaveBeenCalled()
    }
    finally {
      vi.doUnmock("node:dns/promises")
    }
  })

  it("bounds discovery through response parsing", async () => {
    vi.useFakeTimers()
    vi.stubGlobal("fetch", vi.fn(async () => new Response(new ReadableStream())))
    const rejection = expect(cdpBrowser({ url: "https://chromium.example" }).open()).rejects.toThrow("read the CDP version endpoint")
    await vi.advanceTimersByTimeAsync(30_000)
    await rejection
  })

  it("keeps the same WebSocket for control and retries rejected or stalled cleanup", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const { sockets, dispose } = stubSocket()
    dispose.mockReturnValueOnce("fail").mockReturnValueOnce("stall")
    const session = await ok(createBrowser({ driver: cdpBrowser({ url: "wss://chromium.example?token=fixture" }) }).open())
    const control = await ok(session.attach(cdp()))
    expect(control.client.preferredTargetId).toBe("target-1")
    await control.release()
    expect(sockets).toHaveLength(1)
    expect(sockets[0]?.readyState).toBe(1)
    await expect(session.close()).rejects.toThrow("Temporary failure")
    const closing = expect(session.close()).rejects.toThrow("Target.disposeBrowserContext")
    await vi.advanceTimersByTimeAsync(30_000)
    await closing
    await session.close()
    expect(sockets[0]?.readyState).toBe(1)
    expect(dispose).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sockets[0]?.readyState).toBe(3)
  })

  it("names the fix for an invalid URL without exposing the URL", () => {
    expect(() => cdpBrowser({ url: "ftp://token@host" })).toThrow(expect.objectContaining({
      code: "BROWSER_CDP_URL_INVALID",
      message: expect.not.stringContaining("token"),
    }))
  })

  it("reports an endpoint that does not answer as a provider error", async () => {
    await expect(cdpBrowser({ url: "http://127.0.0.1:1" }).open()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
  })
})

describe.skipIf(!findChromiumExecutable())("shared Chromium", () => {
  it.each(["HTTP", "WebSocket"])("isolates storage and targets over %s", async (endpointType) => {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "text/html")
      response.end("<!doctype html><title>Remote session</title>")
    })
    server.listen(0, "127.0.0.1")
    await once(server, "listening")
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new TypeError("Expected a TCP address")
      const url = `http://127.0.0.1:${address.port}`
      const chromium = await localBrowser({ sandbox: false, startupTimeout: "45s" }).open()
      try {
        const socket = new URL(chromium.connection.endpoint)
        const driver = cdpBrowser({ url: endpointType === "HTTP" ? `http://${socket.host}` : socket.href })
        const browser = createBrowser({ driver })
        const first = await ok(browser.open())
        const firstControl = await ok(first.attach(cdp()))
        try {
          const firstPage = await attachCDPPage(firstControl.client)
          await firstPage.page.goto(url)
          await firstPage.send("Runtime.evaluate", { expression: "document.cookie = 'session=first'" })
          {
            const second = await ok(browser.open())
            const secondControl = await ok(second.attach(cdp()))
            try {
              expect(secondControl.client.preferredTargetId).not.toBe(firstControl.client.preferredTargetId)
              const secondPage = await attachCDPPage(secondControl.client)
              await secondPage.page.goto(url)
              await expect(secondPage.send("Runtime.evaluate", { expression: "document.cookie", returnByValue: true }))
                .resolves.toMatchObject({ result: { value: "" } })
              await secondPage.page.goto("data:text/html,<title>Second session</title>")
            }
            finally {
              await secondControl.release()
              await second.close()
            }
          }
          await expect(firstPage.page.title()).resolves.toBe("Remote session")
        }
        finally {
          await firstControl.release()
          await first.close()
        }
      }
      finally {
        await chromium.close()
      }
    }
    finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  }, 60_000)
})

describe("hostBrowserDriver", () => {
  it("connects to BROWSER_CDP_URL on every Node.js host", () => {
    expect(hostBrowserDriver("local", { BROWSER_CDP_URL: "ws://127.0.0.1:3000" }).name).toBe("cdp")
    expect(hostBrowserDriver("cdp", { BROWSER_CDP_URL: "ws://127.0.0.1:3000" }).name).toBe("cdp")
  })

  it("starts a local Chromium without BROWSER_CDP_URL", () => {
    expect(hostBrowserDriver("local", {}).name).toBe("local")
  })

  it("names BROWSER_CDP_URL when a remote-only host has none", () => {
    expect(() => hostBrowserDriver("cdp", {})).toThrow(expect.objectContaining({
      code: "BROWSER_CDP_URL_REQUIRED",
      fix: expect.stringContaining("BROWSER_CDP_URL"),
    }))
  })
})

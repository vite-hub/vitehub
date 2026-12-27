import dns from "node:dns/promises"
import { syncBuiltinESMExports } from "node:module"

import { describe, expect, it, vi } from "vitest"

import { cdpBrowserCapabilities } from "../src/capabilities.ts"
import { createBrowser } from "../src/client.ts"
import { cdpBrowser } from "../src/drivers/cdp.ts"
import { localBrowser } from "../src/drivers/local.ts"
import { cloudflareBrowserCapabilities, localBrowserCapabilities } from "../src/internal/capabilities.ts"
import { attachCDPPage } from "../src/internal/cdp-page.ts"
import { attachManagedCDP } from "../src/internal/connections.ts"
import { hostBrowserDriver } from "../src/internal/host-driver.ts"
import { leaseManagedPage } from "../src/internal/managed-cdp.ts"
import { blockedBrowserUrl, createPublicHostCache, guardPublicNetwork } from "../src/internal/network-guard.ts"
import { defineBrowser } from "../src/runtime.ts"

import type { LookupAddress, LookupAllOptions } from "node:dns"
import type { CDPClient } from "../src/controllers/cdp.ts"
import type { BrowserCapabilities } from "../src/capabilities.ts"
import type { CDPBrowserConnection } from "../src/internal/connections.ts"
import type { BrowserDriver, BrowserDriverOpenOptions, BrowserNetworkEnforcement } from "../src/types.ts"

type Navigate = () => Promise<{ errorText?: string, loaderId?: string }>

function fakeClient(engine?: CDPClient["engine"], navigate: Navigate = async () => ({ loaderId: "document-loader" }), unsupportedSession?: string) {
  const listeners = new Map<string, Set<(params: unknown, sessionId?: string) => void>>()
  const send = vi.fn(async (method: string, _params?: object, _sessionId?: string): Promise<unknown> => {
    if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
    if (method === "Target.attachToTarget") return { sessionId: "page-session" }
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
    if (method === "Page.navigate") return await navigate()
    if (method === "Fetch.enable" && _sessionId && _sessionId === unsupportedSession) throw new Error("Fetch.enable wasn't found")
    if (method === "Runtime.evaluate") return { result: { value: "complete" } }
    return {}
  })
  const client: CDPClient = {
    ...(engine ? { engine } : {}),
    on(method, listener) {
      const methodListeners = listeners.get(method) ?? new Set()
      methodListeners.add(listener)
      listeners.set(method, methodListeners)
      return () => methodListeners.delete(listener)
    },
    send: send as CDPClient["send"],
  }
  return {
    client,
    emit(method: string, params: unknown, sessionId: string | null = "page-session") {
      for (const listener of listeners.get(method) ?? []) listener(params, sessionId ?? undefined)
    },
    sent(method: string) {
      return send.mock.calls.filter(([name]) => name === method).map(([, params, sessionId]) => ({ params, sessionId }))
    },
  }
}

it("keeps pooled popup interception and proxy subscriptions scoped to the owning lease", async () => {
  const fake = fakeClient()
  const stop = vi.fn()
  const first = leaseManagedPage(fake.client, "local", "first", () => stop)
  const second = leaseManagedPage(fake.client, "local", "second")
  first.client.onNetworkBlocked?.(vi.fn())
  await guardPublicNetwork(first.client, { sessionId: "a", targetId: "first" }, vi.fn(), vi.fn())
  await guardPublicNetwork(second.client, { sessionId: "b", targetId: "second" }, vi.fn(), vi.fn())
  fake.emit("Target.attachedToTarget", { sessionId: "popup", targetInfo: { openerId: "second", targetId: "child", type: "page" } }, null)
  await vi.waitFor(() => expect(fake.sent("Runtime.runIfWaitingForDebugger")).toEqual([{ params: {}, sessionId: "popup" }]))
  expect(fake.sent("Target.detachFromTarget")).toEqual([])
  await first.release()
  expect(stop).toHaveBeenCalledOnce()
  await second.release()
})

describe("blockedBrowserUrl()", () => {
  it.each([
    "http://127.0.0.1/",
    "http://localhost:3000/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://[::ffff:10.0.0.1]/",
    "http://0x7f.1/",
    "file:///etc/passwd",
    "ws://127.0.0.1/",
    "not a url",
  ])("refuses %s", async (url) => {
    expect(await blockedBrowserUrl(url)).toEqual(expect.any(String))
  })

  it.each(["about:blank", "data:text/html,hi", "blob:https://example.com/1", "https://1.1.1.1/", "http://[2606:4700:4700::1111]/"])("allows %s", async (url) => {
    expect(await blockedBrowserUrl(url)).toBeUndefined()
  })
})

describe("network: \"public\" on a CDP page", () => {
  it("intercepts the requests of the page and of each child target", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client, { network: "public" })
    expect(fake.sent("Fetch.enable")).toEqual([{ params: { patterns: [{ urlPattern: "*" }] }, sessionId: "page-session" }])
    expect(fake.sent("Target.setAutoAttach")).toEqual([
      { params: { autoAttach: true, flatten: true, waitForDebuggerOnStart: true }, sessionId: "page-session" },
      { params: { autoAttach: true, filter: [{ type: "page" }], flatten: true, waitForDebuggerOnStart: true }, sessionId: undefined },
    ])

    fake.emit("Target.attachedToTarget", { sessionId: "frame-session" })
    await vi.waitFor(() => expect(fake.sent("Runtime.runIfWaitingForDebugger")).toEqual([{ params: {}, sessionId: "frame-session" }]))
    expect(fake.sent("Fetch.enable").map(call => call.sessionId)).toEqual(["page-session", "frame-session"])

    fake.emit("Fetch.requestPaused", { requestId: "private", request: { url: "http://10.0.0.5/admin" } }, "frame-session")
    fake.emit("Fetch.requestPaused", { requestId: "public", request: { url: "https://1.1.1.1/" } })
    await vi.waitFor(() => {
      expect(fake.sent("Fetch.failRequest")).toEqual([{ params: { errorReason: "BlockedByClient", requestId: "private" }, sessionId: "frame-session" }])
      expect(fake.sent("Fetch.continueRequest")).toEqual([{ params: { requestId: "public" }, sessionId: "page-session" }])
    })
  })

  it("checks a window that the page opens before it runs, and leaves other pages alone", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client, { network: "public" })
    fake.emit("Target.attachedToTarget", { sessionId: "popup-session", targetInfo: { openerId: "page", targetId: "popup", type: "page" } }, null)
    fake.emit("Target.attachedToTarget", { sessionId: "other-session", targetInfo: { targetId: "other", type: "page" } }, null)
    await vi.waitFor(() => expect(fake.sent("Runtime.runIfWaitingForDebugger")).toEqual([{ params: {}, sessionId: "popup-session" }]))
    expect(fake.sent("Fetch.enable").map(call => call.sessionId)).toEqual(["page-session", "popup-session"])
    expect(fake.sent("Target.detachFromTarget")).toEqual([{ params: { sessionId: "other-session" }, sessionId: undefined }])

    fake.emit("Fetch.requestPaused", { requestId: "popup", request: { url: "http://10.0.0.5/" } }, "popup-session")
    await vi.waitFor(() => expect(fake.sent("Fetch.failRequest")).toEqual([{ params: { errorReason: "BlockedByClient", requestId: "popup" }, sessionId: "popup-session" }]))
  })

  it("checks a window that a guarded frame opens", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client, { network: "public" })
    fake.emit("Target.attachedToTarget", { sessionId: "frame-session", targetInfo: { targetId: "fenced", type: "iframe" } })
    fake.emit("Target.attachedToTarget", { sessionId: "popup-session", targetInfo: { openerId: "fenced", targetId: "popup", type: "page" } }, null)
    await vi.waitFor(() => expect(fake.sent("Runtime.runIfWaitingForDebugger").map(call => call.sessionId)).toEqual(["frame-session", "popup-session"]))
    expect(fake.sent("Target.detachFromTarget")).toEqual([])
  })

  it("never resumes a service worker and fails each of its requests", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client, { network: "public" })
    fake.emit("Target.attachedToTarget", { sessionId: "worker-session", targetInfo: { type: "service_worker" } })
    await vi.waitFor(() => expect(fake.sent("Fetch.enable").map(call => call.sessionId)).toEqual(["page-session", "worker-session"]))
    fake.emit("Fetch.requestPaused", { requestId: "script", request: { url: "https://1.1.1.1/worker.js" } }, "worker-session")
    await vi.waitFor(() => expect(fake.sent("Fetch.failRequest")).toEqual([{ params: { errorReason: "BlockedByClient", requestId: "script" }, sessionId: "worker-session" }]))
    expect(fake.sent("Runtime.runIfWaitingForDebugger")).toEqual([])
  })

  it("ignores requests of sessions that it does not guard", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client, { network: "public" })
    fake.emit("Fetch.requestPaused", { requestId: "other", request: { url: "http://10.0.0.5/" } }, "other-session")
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(fake.sent("Fetch.failRequest")).toEqual([])
  })

  it("refuses a private page URL before it navigates", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client, { network: "public" })
    await expect(page.goto("http://169.254.169.254/")).rejects.toMatchObject({
      code: "BROWSER_NETWORK_BLOCKED",
      message: expect.stringContaining("link-local"),
    })
    expect(fake.sent("Page.navigate")).toEqual([])
  })

  it("refuses paused requests and navigation when Node cannot resolve the host", async () => {
    const lookup = vi.spyOn(dns, "lookup").mockRejectedValue(new Error("resolver unavailable"))
    syncBuiltinESMExports()
    try {
      const fake = fakeClient()
      const { page } = await attachCDPPage(fake.client, { network: "public" })
      const url = "https://missing.invalid/"
      fake.emit("Fetch.requestPaused", { requestId: "unresolved", request: { url } })
      await vi.waitFor(() => expect(fake.sent("Fetch.failRequest")).toEqual([
        { params: { errorReason: "BlockedByClient", requestId: "unresolved" }, sessionId: "page-session" },
      ]))
      expect(fake.sent("Fetch.continueRequest")).toEqual([])
      await expect(page.goto(url)).rejects.toMatchObject({
        code: "BROWSER_NETWORK_BLOCKED",
        message: expect.stringContaining("could not verify DNS answers for missing.invalid"),
      })
      expect(fake.sent("Page.navigate")).toEqual([])
    }
    finally {
      lookup.mockRestore()
      syncBuiltinESMExports()
    }
  })

  it("fails pending and later page operations without resuming an uninterceptable worker", async () => {
    const fake = fakeClient(undefined, async () => {
      fake.emit("Target.attachedToTarget", { sessionId: "worker-session", targetInfo: { type: "worker" } })
      return { loaderId: "document-loader" }
    }, "worker-session")
    const { page } = await attachCDPPage(fake.client, { network: "public" })
    const failure = { code: "BROWSER_NETWORK_UNSUPPORTED", message: expect.stringContaining("worker") }
    await expect(page.goto("about:blank", { timeout: "200ms" })).rejects.toMatchObject(failure)
    await expect(page.title()).rejects.toMatchObject(failure)
    expect(fake.sent("Runtime.runIfWaitingForDebugger")).toEqual([])
  })

  it("names the blocked redirect when the navigation fails", async () => {
    const fake = fakeClient(undefined, async () => {
      fake.emit("Fetch.requestPaused", { requestId: "hop", request: { url: "http://127.0.0.1/secret" } })
      await vi.waitFor(() => expect(fake.sent("Fetch.failRequest")).toHaveLength(1))
      return { errorText: "net::ERR_BLOCKED_BY_CLIENT" }
    })
    const { page } = await attachCDPPage(fake.client, { network: "public" })
    await expect(page.goto("https://1.1.1.1/go")).rejects.toMatchObject({
      code: "BROWSER_NETWORK_BLOCKED",
      message: expect.stringContaining("http://127.0.0.1/secret"),
    })
  })

  it("does not intercept without the policy", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client)
    expect(fake.sent("Fetch.enable")).toEqual([])
  })

  it("fails clearly on Kitesurf, which cannot intercept requests", async () => {
    await expect(attachCDPPage(fakeClient("kitesurf").client, { network: "public" })).rejects.toMatchObject({ code: "BROWSER_NETWORK_UNSUPPORTED" })
  })

  it("caches verified public host lookups per session and coalesces concurrent requests", async () => {
    const promises: { lookup: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> } = dns
    const lookup = vi.spyOn(promises, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }])
    syncBuiltinESMExports()
    try {
      const first = fakeClient()
      await attachCDPPage(first.client, { network: "public" })
      for (let i = 0; i < 5; i++) {
        first.emit("Fetch.requestPaused", { request: { url: `https://cdn.example.test/asset-${i}.js` }, requestId: `r-${i}` })
      }
      await vi.waitFor(() => expect(first.sent("Fetch.continueRequest")).toHaveLength(5))
      expect(lookup).toHaveBeenCalledTimes(1)

      first.emit("Fetch.requestPaused", { request: { url: "https://cdn.example.test/later.js" }, requestId: "r-later" })
      await vi.waitFor(() => expect(first.sent("Fetch.continueRequest")).toHaveLength(6))
      expect(lookup).toHaveBeenCalledTimes(1)

      const second = fakeClient()
      await attachCDPPage(second.client, { network: "public" })
      second.emit("Fetch.requestPaused", { request: { url: "https://cdn.example.test/fresh.js" }, requestId: "r-second" })
      await vi.waitFor(() => expect(second.sent("Fetch.continueRequest")).toHaveLength(1))
      expect(lookup).toHaveBeenCalledTimes(2)
    }
    finally {
      lookup.mockRestore()
      syncBuiltinESMExports()
    }
  })

  it("never caches private or failed host lookups and re-checks after TTL expiry", async () => {
    vi.useFakeTimers()
    try {
      let answer: string | undefined
      const resolveHost = vi.fn(async () => answer)
      const cache = createPublicHostCache(resolveHost, 5_000, 2)

      expect(await cache("rebind.test")).toBeUndefined()
      expect(await cache("rebind.test")).toBeUndefined()
      expect(resolveHost).toHaveBeenCalledTimes(1)

      answer = "rebind.test resolves to 127.0.0.1, a loopback address"
      vi.advanceTimersByTime(5_001)
      expect(await cache("rebind.test")).toBe(answer)
      expect(resolveHost).toHaveBeenCalledTimes(2)

      expect(await cache("rebind.test")).toBe(answer)
      expect(resolveHost).toHaveBeenCalledTimes(3)

      answer = undefined
      expect(await cache("a.test")).toBeUndefined()
      expect(await cache("b.test")).toBeUndefined()
      expect(await cache("c.test")).toBeUndefined()
      expect(resolveHost).toHaveBeenCalledTimes(6)
      expect(await cache("b.test")).toBeUndefined()
      expect(await cache("c.test")).toBeUndefined()
      expect(resolveHost).toHaveBeenCalledTimes(6)
      expect(await cache("a.test")).toBeUndefined()
      expect(resolveHost).toHaveBeenCalledTimes(7)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("skips redundant per-request DNS checks when an in-process egress proxy enforces connections", async () => {
    const promises: { lookup: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> } = dns
    const lookup = vi.spyOn(promises, "lookup").mockResolvedValue([{ address: "93.184.216.34", family: 4 }])
    syncBuiltinESMExports()
    try {
      const fake = fakeClient()
      const clientWithProxy: CDPClient = {
        ...fake.client,
        onNetworkBlocked: () => () => {},
      }
      await attachCDPPage(clientWithProxy, { network: "public" })

      fake.emit("Fetch.requestPaused", { request: { url: "https://cdn.example.test/app.js" }, requestId: "pub-1" })
      fake.emit("Fetch.requestPaused", { request: { url: "http://127.0.0.1/secret" }, requestId: "priv-1" })
      fake.emit("Fetch.requestPaused", { request: { url: "file:///etc/passwd" }, requestId: "file-1" })
      fake.emit("Target.attachedToTarget", { sessionId: "sw-1", targetInfo: { type: "service_worker" } })
      fake.emit("Fetch.requestPaused", { request: { url: "https://cdn.example.test/sw.js" }, requestId: "sw-req" }, "sw-1")

      await vi.waitFor(() => {
        expect(fake.sent("Fetch.continueRequest")).toEqual([{ params: { requestId: "pub-1" }, sessionId: "page-session" }])
        expect(fake.sent("Fetch.failRequest")).toHaveLength(3)
      })
      expect(lookup).not.toHaveBeenCalled()
    }
    finally {
      lookup.mockRestore()
      syncBuiltinESMExports()
    }
  })
})

describe("defineBrowser({ network })", () => {
  it("accepts \"public\" and \"any\" and refuses other values", () => {
    const run = async () => undefined
    expect(defineBrowser({ network: "public", run }).network).toBe("public")
    expect(defineBrowser({ network: "any", run }).network).toBe("any")
    // @ts-expect-error network accepts only "any" and "public"
    expect(() => defineBrowser({ network: "intranet", run })).toThrow("`network` must be")
  })
})

describe("network: \"public\" per driver", () => {
  const url = "ws://127.0.0.1:9222/devtools/browser/abc"

  function fakeDriver(capabilities: BrowserCapabilities, enforcement?: BrowserNetworkEnforcement, fake = fakeClient()) {
    const opened: BrowserDriverOpenOptions[] = []
    const connection: CDPBrowserConnection = {
      [attachManagedCDP]: () => ({ client: fake.client, release() {} }),
      endpoint: url,
      kind: "cdp",
    }
    const driver: BrowserDriver<CDPBrowserConnection> = {
      capabilities,
      features: { liveHandoff: false },
      isolation: "provider",
      name: "fake",
      open(options = {}) {
        opened.push(options)
        return { close() {}, connection, id: "fake-1", ...(options.network === "public" && enforcement ? { networkEnforcement: enforcement } : {}) }
      },
    }
    return { driver, opened }
  }

  it("fails before it opens a session on a driver that cannot enforce the policy", async () => {
    const { driver, opened } = fakeDriver(cdpBrowserCapabilities)
    const [error] = await createBrowser({ driver }).open({ network: "public" })
    expect(error).toMatchObject({
      code: "BROWSER_OPERATION_UNSUPPORTED",
      data: { driver: "cdp", operation: "publicNetwork", reason: expect.stringContaining("enforce: \"requests\"") },
      status: 501,
    })
    expect(opened).toEqual([])
  })

  it("passes the policy to the driver and shows the enforcement in inspect()", async () => {
    const { driver, opened } = fakeDriver(localBrowserCapabilities, "connections")
    const [error, session] = await createBrowser({ driver }).open({ network: "public" })
    expect(error).toBeUndefined()
    expect(opened).toEqual([expect.objectContaining({ network: "public" })])
    expect(session!.inspect().networkEnforcement).toBe("connections")
  })

  it.each([cdpBrowserCapabilities, cloudflareBrowserCapabilities])("refuses raw sessions but checks requests on managed Definition pages that accept them", async (capabilities) => {
    const fake = fakeClient()
    const { driver, opened } = fakeDriver(capabilities, undefined, fake)
    const client = createBrowser({ driver })
    expect(await client.open({ network: "public" })).toEqual([
      expect.objectContaining({ code: "BROWSER_OPERATION_UNSUPPORTED" }), undefined,
    ])
    expect(opened).toEqual([])

    const definition = defineBrowser({
      network: { access: "public", enforce: "requests" },
      async run(_input: undefined, { browser }) {
        const [error, session] = await browser.open({ network: "any" })
        if (error) throw error
        expect(fake.sent("Fetch.enable").map(call => call.sessionId)).toEqual(["page-session"])
        return session.inspect().networkEnforcement
      },
    })
    expect(await client.run(definition)).toEqual([undefined, "requests"])
    expect(opened).toStrictEqual([{ idleTimeout: undefined, require: ["fullChromium"] }])
  })

  it.each([
    ["remote CDP", cdpBrowserCapabilities, "public"],
    ["Cloudflare", cloudflareBrowserCapabilities, "public"],
    ["remote CDP", cdpBrowserCapabilities, { access: "public", enforce: "connections" }],
    ["Cloudflare", cloudflareBrowserCapabilities, { access: "public" }],
  ] as const)("fails a Definition that needs per-connection checks on %s with network %j", async (_name, capabilities, network) => {
    const { driver, opened } = fakeDriver(capabilities)
    const definition = defineBrowser({
      network,
      async run(_input: undefined, { browser }) {
        const [error] = await browser.open()
        return error
      },
    })
    const [runError, error] = await createBrowser({ driver }).run(definition)
    expect(runError).toBeUndefined()
    expect(error).toMatchObject({ code: "BROWSER_OPERATION_UNSUPPORTED", data: { operation: "publicNetwork", reason: expect.stringContaining("needs a check of each connection") } })
    expect(error).toMatchObject({ data: { reason: expect.stringContaining("localBrowser()") } })
    expect(error).toMatchObject({ data: { reason: expect.stringContaining("network: { access: \"public\", enforce: \"requests\" }") } })
    expect(opened).toEqual([])
  })

  it("runs a Definition that needs per-connection checks on local Chromium", async () => {
    const { driver, opened } = fakeDriver(localBrowserCapabilities, "connections")
    const definition = defineBrowser({
      network: { access: "public", enforce: "connections" },
      async run(_input: undefined, { browser }) {
        const [error, session] = await browser.open()
        if (error) throw error
        return session.inspect().networkEnforcement
      },
    })
    expect(await createBrowser({ driver }).run(definition)).toEqual([undefined, "connections"])
    expect(opened).toEqual([expect.objectContaining({ network: "public" })])
  })

  it("rejects an unknown network shape", () => {
    // @ts-expect-error enforce accepts "connections" or "requests"
    expect(() => defineBrowser({ network: { access: "public", enforce: "dns" }, run() {} })).toThrow(/network/)
    // @ts-expect-error access accepts only "public"
    expect(() => defineBrowser({ network: { access: "any" }, run() {} })).toThrow(/network/)
  })

  it("enforces every connection on local Chromium, and reports request checks only on remote CDP, whatever the environment", () => {
    expect(localBrowser().capabilities.publicNetwork).toEqual(["connections"])
    expect(cdpBrowser({ url }).capabilities.publicNetwork).toEqual(["requests"])
    expect(hostBrowserDriver("cdp", { BROWSER_CDP_URL: url }).capabilities.publicNetwork).toEqual(["requests"])
    expect(hostBrowserDriver("local", { BROWSER_CDP_PUBLIC_NETWORK: "requests", BROWSER_CDP_URL: url }).capabilities.publicNetwork).toEqual(["requests"])
  })

  it("refuses local Chromium switches that would route around the egress proxy", async () => {
    const driver = localBrowser({ args: ["--proxy-server=direct://"], executablePath: "/nonexistent/chromium" })
    await expect(Promise.resolve().then(() => driver.open({ network: "public" }))).rejects.toMatchObject({
      code: "BROWSER_NETWORK_UNSUPPORTED",
      message: expect.stringContaining("--proxy-server"),
    })
  })
})

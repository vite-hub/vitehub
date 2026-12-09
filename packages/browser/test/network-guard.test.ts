import dns from "node:dns/promises"
import { syncBuiltinESMExports } from "node:module"

import { describe, expect, it, vi } from "vitest"

import { attachCDPPage } from "../src/internal/cdp-page.ts"
import { blockedBrowserUrl } from "../src/internal/network-guard.ts"
import { defineBrowser } from "../src/runtime.ts"

import type { CDPClient } from "../src/controllers/cdp.ts"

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
    emit(method: string, params: unknown, sessionId = "page-session") {
      for (const listener of listeners.get(method) ?? []) listener(params, sessionId)
    },
    sent(method: string) {
      return send.mock.calls.filter(([name]) => name === method).map(([, params, sessionId]) => ({ params, sessionId }))
    },
  }
}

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
    expect(fake.sent("Target.setAutoAttach")).toEqual([{ params: { autoAttach: true, flatten: true, waitForDebuggerOnStart: true }, sessionId: "page-session" }])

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

import { getEventListeners } from "node:events"
import { setImmediate } from "node:timers/promises"

import { describe, expect, it, vi } from "vitest"
import { ok, testCapabilities } from "./result.ts"
import { ViteHubError } from "@vite-hub/runtime"

import { cdp } from "../src/controllers/cdp.ts"
import { createBrowser } from "../src/index.ts"

class FakeSocket extends EventTarget {
  readyState = 1
  accept = vi.fn()
  close = vi.fn(() => {
    this.readyState = 3
    this.dispatchEvent(new Event("close"))
  })

  send(value: string) {
    const request = JSON.parse(value) as { id: number, method: string }
    this.dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ id: request.id, result: { method: request.method } }),
    }))
  }

  emit(method: string, params: unknown) {
    this.dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ method, params, sessionId: "page-session" }),
    }))
  }
}

describe("cdp controller", () => {
  it.each(["complete", "reject", "pending"])("cancels a failed Cloudflare upgrade body when cancellation is %s", async (behavior) => {
    const cancel = vi.fn(() => {
      if (behavior === "reject") return Promise.reject(new Error("cleanup failed"))
      if (behavior === "pending") return new Promise<void>(() => {})
    })
    const response = new Response(new ReadableStream({ cancel }), { status: 503 })
    const connecting = cdp().attach({
      binding: { fetch: async () => response },
      kind: "cloudflare-binding",
      sessionId: "provider-session",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "provider", name: "cloudflare" },
      sessionId: "public-id",
    })

    await expect(Promise.race([connecting, setImmediate().then(() => "pending")])).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
      details: { status: 503 },
    })
    expect(cancel).toHaveBeenCalledOnce()
    expect(response.bodyUsed).toBe(true)
  })

  it.each([
    ["closing", 2],
    ["closed", 3],
  ] as const)("rejects new commands when the socket is %s", async (_state, readyState) => {
    const socket = new FakeSocket()
    const send = vi.spyOn(socket, "send").mockImplementation(() => {})
    const attached = await cdp({ connect: async () => socket }).attach({
      endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
      kind: "cdp",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "trusted-host", name: "local" },
      sessionId: "public-id",
    })
    socket.readyState = readyState
    if (readyState === 3) socket.dispatchEvent(new Event("close"))

    try {
      const command = attached.client.send("Target.getTargets")
      await expect(Promise.race([command, setImmediate().then(() => "pending")])).rejects.toMatchObject({
        code: "BROWSER_PROVIDER_ERROR",
        details: { operation: "send a command without an open connection" },
      })
      expect(send).not.toHaveBeenCalled()
    }
    finally {
      socket.close()
      await attached.release()
    }
  })

  it("times out when a local CDP socket never opens and removes setup listeners", async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    socket.readyState = 0
    function PendingSocket() {
      return socket
    }
    vi.stubGlobal("WebSocket", PendingSocket)

    const connecting = cdp().attach({
      endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
      kind: "cdp",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "trusted-host", name: "local" },
      sessionId: "public-id",
    })

    const removeEventListener = vi.spyOn(socket, "removeEventListener")
    const result = expect(connecting).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
      details: { operation: "connect to the browser" },
    })
    await vi.advanceTimersByTimeAsync(30_000)
    await result
    expect(socket.close).toHaveBeenCalledTimes(1)
    expect(removeEventListener.mock.calls.map(([type]) => type)).toEqual(["open", "error", "close"])
    expect(vi.getTimerCount()).toBe(0)

    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it("keeps the timeout error and attaches a failed socket close as its cause", async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    socket.readyState = 0
    const failure = new Error("WebSocket close failed")
    socket.close.mockImplementationOnce(() => { throw failure })
    function PendingSocket() {
      return socket
    }
    vi.stubGlobal("WebSocket", PendingSocket)

    try {
      const connecting = cdp().attach({
        endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
        kind: "cdp",
      }, {
        driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "trusted-host", name: "local" },
        sessionId: "public-id",
      })
      const result = expect(connecting).rejects.toMatchObject({
        cause: failure,
        code: "BROWSER_PROVIDER_ERROR",
        details: { operation: "connect to the browser" },
      })
      await vi.advanceTimersByTimeAsync(30_000)
      await result
    }
    finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it.each(["error", "close"])("rejects a local socket %s before opening and cleans up setup", async (event) => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    socket.readyState = 0
    function PendingSocket() {
      return socket
    }
    vi.stubGlobal("WebSocket", PendingSocket)

    try {
      const connecting = cdp().attach({
        endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
        kind: "cdp",
      }, {
        driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "trusted-host", name: "local" },
        sessionId: "public-id",
      })
      socket.dispatchEvent(new Event(event))
      await expect(connecting).rejects.toBeInstanceOf(ViteHubError)
      await expect(connecting).rejects.toMatchObject({
        code: "BROWSER_PROVIDER_ERROR",
        details: { operation: "connect to the browser", provider: "cdp" },
        message: "[vitehub:browser] cdp could not connect to the browser.",
      })
      const failure = await Promise.resolve(connecting).catch((error: unknown) => error)
      for (const type of ["open", "error", "close"]) {
        expect(getEventListeners(socket, type)).toHaveLength(0)
        socket.dispatchEvent(new Event(type))
      }
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(30_000)
      await expect(connecting).rejects.toBe(failure)
      expect(socket.close).not.toHaveBeenCalled()
    }
    finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it("opens a local socket and removes setup listeners before later events", async () => {
    vi.useFakeTimers()
    const socket = new FakeSocket()
    socket.readyState = 0
    function PendingSocket() {
      return socket
    }
    vi.stubGlobal("WebSocket", PendingSocket)

    try {
      const connecting = cdp().attach({
        endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
        kind: "cdp",
      }, {
        driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "trusted-host", name: "local" },
        sessionId: "public-id",
      })
      socket.readyState = 1
      socket.dispatchEvent(new Event("open"))
      for (const type of ["open", "error", "close"]) {
        expect(getEventListeners(socket, type)).toHaveLength(0)
        socket.dispatchEvent(new Event(type))
      }
      expect(vi.getTimerCount()).toBe(0)
      const attached = await connecting
      await vi.advanceTimersByTimeAsync(30_000)
      expect(socket.close).not.toHaveBeenCalled()
      await expect(attached.client.send("Target.getTargets")).resolves.toEqual({ method: "Target.getTargets" })
      await attached.release()
      expect(socket.close).toHaveBeenCalledOnce()
    }
    finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it("retains public session ownership until the socket closes after a failed release", async () => {
    const socket = new FakeSocket()
    const failure = new Error("WebSocket close failed")
    socket.close.mockImplementationOnce(() => { throw failure }).mockImplementationOnce(() => { socket.readyState = 2 })
    const controller = cdp({ connect: async () => socket })
    const providerClose = vi.fn()
    const session = await ok(createBrowser({
      driver: {
        capabilities: testCapabilities({ liveHandoff: true }),
        features: { liveHandoff: true },
        isolation: "provider",
        name: "cloudflare",
        open: () => ({
          close: providerClose,
          connection: { binding: {}, kind: "cloudflare-binding" as const, sessionId: "provider-session" },
          id: "provider-session",
        }),
      },
    }).open())
    const control = await ok(session.attach(controller))

    await expect(control.release()).rejects.toBe(failure)
    expect(session.inspect().state).toBe("controlled")
    await expect(ok(session.handoff({ audience: "next-run", mode: "live" }))).rejects.toMatchObject({ code: "BROWSER_SESSION_STATE" })
    const first = control.release()
    const second = control.release()
    await vi.waitFor(() => expect(socket.close).toHaveBeenCalledTimes(2))
    expect(session.inspect().state).toBe("controlled")
    await expect(control.client.send("Target.getTargets")).rejects.toThrow("after release")

    socket.readyState = 3
    socket.dispatchEvent(new Event("close"))
    await Promise.all([first, second])
    await control.release()
    expect(socket.close).toHaveBeenCalledTimes(2)
    expect(session.inspect().state).toBe("released")
    expect(providerClose).not.toHaveBeenCalled()
    await session.close()
  })

  it("waits for an already closing socket before releasing its lease", async () => {
    const socket = new FakeSocket()
    const attached = await cdp({ connect: async () => socket }).attach({
      endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
      kind: "cdp",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: true }), features: { liveHandoff: true }, isolation: "trusted-host", name: "local" },
      sessionId: "public-id",
    })
    socket.readyState = 2
    const complete = vi.fn()
    const first = Promise.resolve(attached.release()).then(complete)
    const second = Promise.resolve(attached.release()).then(complete)
    await setImmediate()
    expect(complete).not.toHaveBeenCalled()
    expect(socket.close).not.toHaveBeenCalled()

    socket.readyState = 3
    socket.dispatchEvent(new Event("close"))
    await Promise.all([first, second])
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it("connects to Kitesurf without a persistent session id", async () => {
    const socket = new FakeSocket()
    const fetch = vi.fn(async (_input: unknown) => ({ webSocket: socket }))
    const attached = await cdp().attach({
      binding: { fetch },
      engine: "kitesurf",
      kind: "cloudflare-binding",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "provider", name: "cloudflare" },
      sessionId: "public-id",
    })

    expect(String(fetch.mock.calls[0]![0])).toBe("http://fake.host/v1/devtools/browser?browser=kitesurf")
    expect(attached.client.engine).toBe("kitesurf")
    await attached.release()
  })

  it("runs commands and detaches without terminating the provider session", async () => {
    const socket = new FakeSocket()
    const controller = cdp({ connect: async () => socket })
    const attached = await controller.attach({
      binding: { fetch: vi.fn() },
      kind: "cloudflare-binding",
      sessionId: "provider-secret",
    }, {
      driver: {
        capabilities: testCapabilities({ liveHandoff: true }),
        features: { liveHandoff: true },
        isolation: "provider",
        name: "cloudflare",
      },
      sessionId: "public-id",
    })

    await expect(attached.client.send("Target.getTargets")).resolves.toEqual({ method: "Target.getTargets" })
    expect(attached.preservesSessionOnRelease).toBe(true)
    await attached.release()
    expect(socket.close).toHaveBeenCalledOnce()
    await expect(attached.client.send("Target.getTargets")).rejects.toThrow("after release")
  })

  it.each([
    ["invalid JSON", "not-json"],
    ["an empty object", JSON.stringify({})],
    ["a non-numeric response id", JSON.stringify({ id: "1", result: {} })],
    ["a response id not yet issued", JSON.stringify({ id: 2, result: {} })],
    ["a response id never issued", JSON.stringify({ id: 0, result: {} })],
    ["a response without a result or error", JSON.stringify({ id: 1 })],
    ["a response with both result and error", JSON.stringify({ error: { message: "failed" }, id: 1, result: {} })],
    ["a null command result", JSON.stringify({ id: 1, result: null })],
    ["an array command result", JSON.stringify({ id: 1, result: [] })],
    ["a scalar command result", JSON.stringify({ id: 1, result: "invalid" })],
    ["null event parameters", JSON.stringify({ method: "Page.lifecycleEvent", params: null })],
    ["array event parameters", JSON.stringify({ method: "Page.lifecycleEvent", params: [] })],
    ["scalar event parameters", JSON.stringify({ method: "Page.lifecycleEvent", params: 42 })],
  ] as const)("rejects pending commands when the provider sends malformed protocol data (%s)", async (_name, data) => {
    const socket = new FakeSocket()
    vi.spyOn(socket, "send").mockImplementation(() => {})
    const attached = await cdp({ connect: async () => socket }).attach({
      endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
      kind: "cdp",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "trusted-host", name: "local" },
      sessionId: "public-id",
    })

    const listener = vi.fn()
    attached.client.on("Page.lifecycleEvent", listener)
    const command = attached.client.send("Target.getTargets")
    socket.dispatchEvent(new MessageEvent("message", { data }))

    await expect(Promise.race([command, setImmediate().then(() => "pending")])).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
      details: { operation: "parse a protocol message" },
    })
    expect(listener).not.toHaveBeenCalled()
    await attached.release()
  })

  it("forwards protocol events to subscribers", async () => {
    const socket = new FakeSocket()
    const attached = await cdp({ connect: async () => socket }).attach({
      binding: { fetch: vi.fn() },
      kind: "cloudflare-binding",
      sessionId: "provider-secret",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: true }), features: { liveHandoff: true }, isolation: "provider", name: "cloudflare" },
      sessionId: "public-id",
    })
    const listener = vi.fn()
    const stop = attached.client.on("Page.lifecycleEvent", listener)

    socket.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })

    expect(listener).toHaveBeenCalledWith(
      { loaderId: "document-loader", name: "load" },
      "page-session",
    )
    stop()
    socket.emit("Page.lifecycleEvent", { loaderId: "ignored", name: "load" })
    expect(listener).toHaveBeenCalledOnce()
    await attached.release()
  })

  it.each([false, true])("keeps newer subscriptions after repeated cleanup with a retained event group: %s", async (retainGroup) => {
    const socket = new FakeSocket()
    const attached = await cdp({ connect: async () => socket }).attach({
      endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
      kind: "cdp",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "trusted-host", name: "local" },
      sessionId: "public-id",
    })
    try {
      const listener = vi.fn()
      const newerListener = vi.fn()
      const retainedListener = vi.fn()
      const stop = attached.client.on("Page.lifecycleEvent", listener)
      if (retainGroup) attached.client.on("Page.lifecycleEvent", retainedListener)
      stop()
      const stopResubscribed = attached.client.on("Page.lifecycleEvent", listener)
      const stopNewer = attached.client.on("Page.lifecycleEvent", newerListener)
      stop()

      socket.emit("Page.lifecycleEvent", { name: "load" })
      expect(listener).toHaveBeenCalledExactlyOnceWith({ name: "load" }, "page-session")
      expect(newerListener).toHaveBeenCalledExactlyOnceWith({ name: "load" }, "page-session")
      expect(retainedListener).toHaveBeenCalledTimes(retainGroup ? 1 : 0)

      stopResubscribed()
      stopNewer()
      socket.emit("Page.lifecycleEvent", { name: "load" })
      expect(listener).toHaveBeenCalledOnce()
      expect(newerListener).toHaveBeenCalledOnce()
    }
    finally {
      await attached.release()
    }
  })

  it("allows protocol events with omitted parameters", async () => {
    const socket = new FakeSocket()
    const attached = await cdp({ connect: async () => socket }).attach({
      endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
      kind: "cdp",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "trusted-host", name: "local" },
      sessionId: "public-id",
    })
    const listener = vi.fn()
    attached.client.on("Debugger.resumed", listener)

    socket.emit("Debugger.resumed", undefined)

    expect(listener).toHaveBeenCalledWith(undefined, "page-session")
    await expect(attached.client.send("Target.getTargets")).resolves.toEqual({ method: "Target.getTargets" })
    await attached.release()
  })

  it("ignores late responses to rejected commands while a newer command is pending", async () => {
    const socket = new FakeSocket()
    vi.spyOn(socket, "send").mockImplementation(() => {})
    const attached = await cdp({ connect: async () => socket }).attach({
      endpoint: "ws://127.0.0.1:9222/devtools/browser/id",
      kind: "cdp",
    }, {
      driver: { capabilities: testCapabilities({ liveHandoff: false }), features: { liveHandoff: false }, isolation: "trusted-host", name: "local" },
      sessionId: "public-id",
    })
    const first = attached.client.send("Target.getTargets")
    socket.dispatchEvent(new MessageEvent("message", { data: "{}" }))
    await expect(first).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
    const second = attached.client.send("Target.getTargets")

    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: 1, result: {} }) }))

    await expect(Promise.race([second, setImmediate().then(() => "pending")])).resolves.toBe("pending")
    socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: 2, result: { targetInfos: [] } }) }))
    await expect(second).resolves.toEqual({ targetInfos: [] })
    await attached.release()
  })
})

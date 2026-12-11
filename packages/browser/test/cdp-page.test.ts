import { runInNewContext } from "node:vm"

import { describe, expect, it, vi } from "vitest"

import { browserProviderError } from "../src/errors.ts"
import { attachCDPPage } from "../src/internal/cdp-page.ts"

import type { CDPClient } from "../src/controllers/cdp.ts"
import type { BrowserPage } from "../src/types.ts"

function fakeClient(engine?: CDPClient["engine"]) {
  const listeners = new Map<string, Set<(params: unknown, sessionId?: string) => void>>()
  const send = vi.fn(async (method: string, params?: { expression?: string, source?: string, type?: string, width?: number, height?: number }): Promise<unknown> => {
    if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
    if (method === "Target.attachToTarget") return { sessionId: "page-session" }
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
    if (method === "Page.navigate") return { loaderId: "document-loader" }
    if (method !== "Runtime.evaluate") return {}
    if (params?.expression?.includes('"count" === "count"')) return { result: { value: 1 } }
    if (params?.expression?.includes('"visible" === "visible"')) return { result: { value: true } }
    if (params?.expression?.includes('"inputValue" === "inputValue"')) return { result: { value: "typescript" } }
    if (params?.expression?.includes('"click" === "click"')) return { result: { value: { x: 10, y: 20 } } }
    return { result: { value: true } }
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
    send,
    listenerCount(method: string) {
      return listeners.get(method)?.size ?? 0
    },
  }
}

describe("CDP page", () => {
  it("waits for a rendered frame after the pointer moves in hover", async () => {
    const fake = fakeClient("kitesurf")
    const { page } = await attachCDPPage(fake.client)
    fake.send.mockClear()
    await page.locator("button").hover()
    const methods = fake.send.mock.calls.map(([method]) => method)
    const move = methods.indexOf("Input.dispatchMouseEvent")
    expect(move).toBeGreaterThan(-1)
    expect(fake.send.mock.calls.slice(move + 1).some(([method, params]) => method === "Runtime.evaluate" && params?.expression?.includes("requestAnimationFrame"))).toBe(true)
  })

  it("rejects hover when the frame probe throws", async () => {
    const fake = fakeClient("kitesurf")
    const { page } = await attachCDPPage(fake.client)
    fake.send.mockResolvedValueOnce({ result: { value: { x: 10, y: 20 } } })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ exceptionDetails: { text: "Frame probe failed" } })

    await expect(page.locator("button").hover()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
  })

  it("bounds hover when no frame arrives", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient("kitesurf")
      const { page } = await attachCDPPage(fake.client)
      fake.send.mockResolvedValueOnce({ result: { value: { x: 10, y: 20 } } })
        .mockResolvedValueOnce({})
        .mockImplementationOnce(() => new Promise(() => {}))

      const result = expect(page.locator("button").hover()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)
      await result
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("rejects a PDF provider error even when fallback bytes are returned", async () => {
    const fake = fakeClient("kitesurf")
    const { page } = await attachCDPPage(fake.client)
    fake.send.mockResolvedValueOnce({ data: btoa("%PDF-1.4"), error: "Render failed" })

    await expect(page.pdf()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR", cause: "Render failed" })
  })

  it("bounds waitForLoad by its timeout while an earlier page operation runs", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      const { page } = await attachCDPPage(fake.client)
      fake.send.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({ result: { value: 1 } }), 100)))
      const slow = page.evaluate("slow")
      const result = expect(page.waitForLoad({ timeout: "20ms" })).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(20)
      await result

      await vi.advanceTimersByTimeAsync(80)
      await slow
      await expect(page.evaluate("true")).resolves.toBe(true)
      expect(fake.send).not.toHaveBeenCalledWith("Runtime.evaluate", expect.objectContaining({ expression: "document.readyState" }), "page-session")
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("creates a page target when the browser opens empty", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [] }
      if (method === "Target.createTarget") return { targetId: "created-page" }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      return {}
    })

    await attachCDPPage(fake.client)

    expect(fake.send).toHaveBeenCalledWith("Target.createTarget", { url: "about:blank" })
    expect(fake.send).toHaveBeenCalledWith(
      "Target.attachToTarget",
      { flatten: true, targetId: "created-page" },
    )
  })

  it("attaches to the page target that the connection names", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "other", type: "page" }, { targetId: "mine", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      return {}
    })

    await attachCDPPage({ ...fake.client, preferredTargetId: "mine" })

    expect(fake.send).toHaveBeenCalledWith("Target.attachToTarget", { flatten: true, targetId: "mine" })
    await expect(attachCDPPage({ ...fake.client, preferredTargetId: "gone" })).rejects.toThrow("find the browser page target")
  })

  it("reads the page title and HTML", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string, params?: { expression?: string }) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      if (method !== "Runtime.evaluate") return {}
      if (params?.expression === "document.title") return { result: { value: "Docs" } }
      return { result: { value: "<!DOCTYPE html><html></html>" } }
    })
    const { page } = await attachCDPPage(fake.client)

    await expect(page.title()).resolves.toBe("Docs")
    await expect(page.content()).resolves.toBe("<!DOCTYPE html><html></html>")
    expect(fake.send).toHaveBeenCalledWith("Runtime.evaluate", { awaitPromise: true, expression: "document.title", returnByValue: true }, "page-session")
  })

  it("rejects a non-string result for page text", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    await expect(page.title()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
    await expect(page.content()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
  })

  it("bounds page setup", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      fake.send.mockImplementation(async () => await new Promise(() => {}))

      const attached = attachCDPPage(fake.client)
      const result = expect(attached).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_100)
      await result
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("rejects an invalid navigation timeout without sending Page.navigate", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    await expect(page.goto("https://example.com/", { timeout: "-1s" })).rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    expect(fake.send).not.toHaveBeenCalledWith("Page.navigate", expect.anything(), "page-session")
  })

  it("navigates and interacts with locators", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    const navigation = page.goto("https://ray.so/")
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith(
      "Page.navigate",
      { url: "https://ray.so/" },
      "page-session",
    ))
    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await navigation
    const editor = page.locator("textarea")
    await editor.waitFor()
    expect(await editor.count()).toBe(1)
    await editor.fill("const answer = 42")
    expect(await editor.inputValue()).toBe("typescript")
    const fill = fake.send.mock.calls.find((call) => {
      return call[0] === "Runtime.evaluate" && String(call[1]?.expression).includes('new Event("input"')
    })
    expect(fill).toBeDefined()
    expect(String(fill?.[1]?.expression)).toContain("element.focus()")

    await page.locator("button", { hasText: "Export Image" }).click()
    expect(fake.send).toHaveBeenCalledWith(
      "Input.dispatchMouseEvent",
      { button: "left", clickCount: 1, type: "mousePressed", x: 10, y: 20 },
      "page-session",
    )
    const clickEvaluation = fake.send.mock.calls.find((call) => {
      return call[0] === "Runtime.evaluate" && String(call[1]?.expression).includes('"click" === "click"')
    })
    expect(String(clickEvaluation?.[1]?.expression)).toContain("element.scrollIntoView")
    expect(String(clickEvaluation?.[1]?.expression)).toContain("element.getClientRects")
    expect(String(clickEvaluation?.[1]?.expression)).toContain("document.elementFromPoint")
    expect(String(clickEvaluation?.[1]?.expression)).toContain("for (const rect of rects)")
    expect(fake.send).toHaveBeenCalledWith(
      "Input.dispatchMouseEvent",
      { button: "left", clickCount: 1, type: "mouseReleased", x: 10, y: 20 },
      "page-session",
    )
    expect(fake.send).toHaveBeenCalledWith("Page.navigate", { url: "https://ray.so/" }, "page-session")
  })

  it("bounds page navigation", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.navigate") return await new Promise(() => {})
      return {}
    })
    const { page } = await attachCDPPage(fake.client)

    await expect(page.goto("https://example.com", { timeout: "1ms" })).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
    })
    await expect(page.locator("main").count()).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
    })
    expect(fake.send).not.toHaveBeenCalledWith("Runtime.evaluate", expect.anything(), "page-session")
  })

  it("treats visible SVG elements as locator matches", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    await page.locator("svg").waitFor()

    expect(fake.send).toHaveBeenCalledWith(
      "Runtime.evaluate",
      expect.objectContaining({ expression: expect.stringContaining("element instanceof Element") }),
      "page-session",
    )
  })

  it("does not invalidate a reusable page after a short locator wait timeout", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      let visibleEvaluations = 0
      fake.send.mockImplementation(async (method: string, params?: { expression?: string }) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
        if (method === "Target.attachToTarget") return { sessionId: "page-session" }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
        if (method !== "Runtime.evaluate") return {}
        if (params?.expression?.includes('"visible" === "visible"') && visibleEvaluations++ === 0) {
          return await new Promise(() => {})
        }
        if (params?.expression?.includes('"count" === "count"')) return { result: { value: 1 } }
        return { result: { value: true } }
      })
      const { page } = await attachCDPPage(fake.client)

      const wait = page.locator("main").waitFor({ timeout: "10ms" })
      const result = expect(wait).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(10)
      await result
      await vi.advanceTimersByTimeAsync(30_000)

      await expect(page.locator("main").count()).resolves.toBe(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("allows SVG elements through the pointer click path", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    await page.locator("svg[role=button]").click()

    const clickEvaluation = fake.send.mock.calls.find((call) => {
      return call[0] === "Runtime.evaluate" && String(call[1]?.expression).includes('"click" === "click"')
    })
    expect(String(clickEvaluation?.[1]?.expression)).toContain("element instanceof Element")
    expect(String(clickEvaluation?.[1]?.expression).indexOf("element instanceof Element"))
      .toBeLessThan(String(clickEvaluation?.[1]?.expression).indexOf("element instanceof HTMLElement"))
  })

  it("serializes overlapping page navigations", async () => {
    const fake = fakeClient()
    let navigation = 0
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.navigate") return { loaderId: `loader-${++navigation}` }
      return {}
    })
    const { page } = await attachCDPPage(fake.client)
    const first = page.goto("https://example.com/first")
    const second = page.goto("https://example.com/second")
    await vi.waitFor(() => expect(navigation).toBe(1))
    fake.emit("Page.lifecycleEvent", { loaderId: "loader-1", name: "load" })
    await first
    await vi.waitFor(() => expect(navigation).toBe(2))
    fake.emit("Page.lifecycleEvent", { loaderId: "loader-2", name: "load" })
    await second
  })

  it("waits for load and network idle of the navigation with waitUntil networkidle", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)
    let done = false

    const navigation = page.goto("https://example.com/", { waitUntil: "networkidle" }).then(() => {
      done = true
    })
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith("Page.navigate", { url: "https://example.com/" }, "page-session"))
    fake.emit("Page.lifecycleEvent", { loaderId: "older-loader", name: "networkIdle" })
    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(done).toBe(false)

    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "networkIdle" })
    await navigation
    expect(fake.listenerCount("Page.lifecycleEvent")).toBe(0)
  })

  it("accepts network idle before load, as Chromium can send them in either order", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    const navigation = page.goto("https://example.com/", { waitUntil: "networkidle" })
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith("Page.navigate", { url: "https://example.com/" }, "page-session"))
    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "networkIdle" })
    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await navigation
  })

  it("rejects an unknown waitUntil before it navigates", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)
    fake.send.mockClear()

    await expect(page.goto("https://example.com/", { waitUntil: "networkidle0" } as unknown as Parameters<typeof page.goto>[1])).rejects.toMatchObject({
      code: "BROWSER_GOTO_OPTIONS_INVALID",
    })
    expect(fake.send).not.toHaveBeenCalledWith("Page.navigate", expect.anything(), expect.anything())
  })

  it("serializes locator clicks behind explicit navigation", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    const navigation = page.goto("https://example.com/first")
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith(
      "Page.navigate",
      { url: "https://example.com/first" },
      "page-session",
    ))
    const click = page.locator("a.next").click()
    await Promise.resolve()
    expect(fake.send).not.toHaveBeenCalledWith(
      "Runtime.evaluate",
      expect.objectContaining({ expression: expect.stringContaining('"click" === "click"') }),
      "page-session",
    )

    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await navigation
    await click

    expect(fake.send).toHaveBeenCalledWith(
      "Runtime.evaluate",
      expect.objectContaining({ expression: expect.stringContaining('"click" === "click"') }),
      "page-session",
    )
  })

  it("serializes locator evaluation behind explicit navigation", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    const navigation = page.goto("https://example.com/next")
    const count = page.locator("main").count()
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith(
      "Page.navigate",
      { url: "https://example.com/next" },
      "page-session",
    ))
    expect(fake.send).not.toHaveBeenCalledWith(
      "Runtime.evaluate",
      expect.objectContaining({ expression: expect.stringContaining('"count" === "count"') }),
      "page-session",
    )

    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await navigation
    await expect(count).resolves.toBe(1)
  })

  it("keeps later clicks usable when a queued click expires", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      const { page } = await attachCDPPage(fake.client)

      const navigation = page.goto("https://example.com/slow", { timeout: "1m" })
      await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith(
        "Page.navigate",
        { url: "https://example.com/slow" },
        "page-session",
      ))
      const expiredClick = page.locator("a.expired").click()
      const expiredResult = expect(expiredClick).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)
      await expiredResult

      fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
      await navigation
      const currentClick = page.locator("a.current").click()
      await vi.advanceTimersByTimeAsync(0)
      await currentClick

      const clickExpressions = fake.send.mock.calls.filter((call) => {
        return call[0] === "Runtime.evaluate" && String(call[1]?.expression).includes('"click" === "click"')
      })
      expect(clickExpressions).toHaveLength(1)
      expect(String(clickExpressions[0]?.[1]?.expression)).toContain("a.current")
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("waits for navigation requested by a locator click to stop", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      if (method === "Runtime.evaluate") {
        fake.emit("Page.frameRequestedNavigation", { frameId: "main-frame" })
        return { result: { value: true } }
      }
      return {}
    })
    const { page } = await attachCDPPage(fake.client)
    let clicked = false

    const click = page.locator("a").click().then(() => {
      clicked = true
    })
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith(
      "Runtime.evaluate",
      expect.objectContaining({ expression: expect.stringContaining('"click" === "click"') }),
      "page-session",
    ))
    expect(clicked).toBe(false)
    fake.emit("Page.frameStoppedLoading", { frameId: "main-frame" })
    await click
  })

  it("completes locator clicks after same-document navigation", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string, params?: { expression?: string, type?: string }) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      if (method === "Runtime.evaluate") {
        if (params?.expression?.includes('"count" === "count"')) return { result: { value: 1 } }
        fake.emit("Page.frameRequestedNavigation", { frameId: "main-frame" })
        return { result: { value: { x: 10, y: 20 } } }
      }
      if (method === "Input.dispatchMouseEvent") {
        if (params?.type === "mouseReleased") fake.emit("Page.navigatedWithinDocument", { frameId: "main-frame" })
      }
      return {}
    })
    const { page } = await attachCDPPage(fake.client)

    await page.locator("a[href='#main']").click()
    await expect(page.locator("main").count()).resolves.toBe(1)
  })

  it("serializes locator click navigation waits", async () => {
    const fake = fakeClient()
    let evaluations = 0
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      if (method === "Runtime.evaluate") {
        evaluations++
        if (evaluations === 1) fake.emit("Page.frameRequestedNavigation", { frameId: "main-frame" })
        return { result: { value: true } }
      }
      return {}
    })
    const { page } = await attachCDPPage(fake.client)

    const first = page.locator("a:first-child").click()
    const second = page.locator("a:last-child").click()
    await vi.waitFor(() => expect(evaluations).toBe(1))
    fake.emit("Page.frameStoppedLoading", { frameId: "main-frame" })
    await Promise.all([first, second])
    expect(evaluations).toBe(2)
  })

  it("invalidates later clicks after a navigation timeout", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      let evaluations = 0
      fake.send.mockImplementation(async (method: string) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
        if (method === "Target.attachToTarget") return { sessionId: "page-session" }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
        if (method === "Runtime.evaluate") {
          evaluations++
          fake.emit("Page.frameRequestedNavigation", { frameId: "main-frame" })
          return { result: { value: true } }
        }
        return {}
      })
      const { page } = await attachCDPPage(fake.client)

      const first = page.locator("a:first-child").click()
      const firstResult = expect(first).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(0)
      expect(evaluations).toBe(1)
      await vi.advanceTimersByTimeAsync(30_000)
      await firstResult
      await expect(page.locator("a:last-child").click()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await expect(page.locator("main").count()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      fake.emit("Page.frameStoppedLoading", { frameId: "main-frame" })
      await vi.advanceTimersByTimeAsync(0)
      expect(evaluations).toBe(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("invalidates the page after a partial pointer dispatch", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string, params?: { expression?: string, type?: string }) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      if (method === "Runtime.evaluate") return { result: { value: { x: 10, y: 20 } } }
      if (method === "Input.dispatchMouseEvent" && params?.type === "mouseReleased") throw new Error("release failed")
      return {}
    })
    const { page } = await attachCDPPage(fake.client)

    await expect(page.locator("button").click()).rejects.toThrow("release failed")
    await expect(page.locator("main").count()).rejects.toThrow("release failed")
  })

  it("bounds a stalled locator click evaluation", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      fake.send.mockImplementation(async (method: string) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
        if (method === "Target.attachToTarget") return { sessionId: "page-session" }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
        if (method === "Runtime.evaluate") return await new Promise(() => {})
        return {}
      })
      const { page } = await attachCDPPage(fake.client)

      const click = page.locator("button").click()
      const clickResult = expect(click).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)
      await clickResult
      expect(fake.listenerCount("Page.frameRequestedNavigation")).toBe(0)
      expect(fake.listenerCount("Page.frameStoppedLoading")).toBe(0)
      expect(fake.listenerCount("Page.navigatedWithinDocument")).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("removes click navigation listeners when the wait times out", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      fake.send.mockImplementation(async (method: string) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
        if (method === "Target.attachToTarget") return { sessionId: "page-session" }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
        if (method === "Runtime.evaluate") {
          fake.emit("Page.frameRequestedNavigation", { frameId: "main-frame" })
          return { result: { value: { x: 10, y: 20 } } }
        }
        return {}
      })
      const { page } = await attachCDPPage(fake.client)
      const click = page.locator("a").click()
      await vi.waitFor(() => expect(fake.listenerCount("Page.frameRequestedNavigation")).toBe(1))

      const result = expect(click).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)
      await result
      expect(fake.listenerCount("Page.frameRequestedNavigation")).toBe(0)
      expect(fake.listenerCount("Page.frameStoppedLoading")).toBe(0)
      expect(fake.listenerCount("Page.navigatedWithinDocument")).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("removes lifecycle listeners when navigation times out", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      fake.send.mockImplementation(async (method: string) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
        if (method === "Target.attachToTarget") return { sessionId: "page-session" }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
        if (method === "Page.navigate") return { loaderId: "document-loader" }
        return {}
      })
      const { page } = await attachCDPPage(fake.client)
      const navigation = page.goto("https://example.com")
      await vi.waitFor(() => expect(fake.listenerCount("Page.lifecycleEvent")).toBe(1))

      const result = expect(navigation).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)
      await result
      expect(fake.listenerCount("Page.lifecycleEvent")).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("does not advance the click queue after a timed-out evaluation resolves late", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      let evaluations = 0
      let resolveEvaluation!: (value: { result: { value: boolean } }) => void
      fake.send.mockImplementation(async (method: string) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
        if (method === "Target.attachToTarget") return { sessionId: "page-session" }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
        if (method === "Runtime.evaluate") {
          evaluations++
          return await new Promise<{ result: { value: boolean } }>((resolve) => {
            resolveEvaluation = resolve
          })
        }
        return {}
      })
      const { page } = await attachCDPPage(fake.client)

      const first = page.locator("a:first-child").click()
      const firstResult = expect(first).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(10_000)
      const second = page.locator("a:last-child").click()
      const secondResult = expect(second).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(20_000)
      await firstResult
      resolveEvaluation({ result: { value: true } })
      await vi.advanceTimersByTimeAsync(0)
      await secondResult
      expect(evaluations).toBe(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds locator evaluation", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Runtime.evaluate") return await new Promise(() => {})
      return {}
    })
    const { page } = await attachCDPPage(fake.client)

    await expect(page.locator("button").waitFor({ timeout: "1ms" })).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
    })
  })

  it("bounds direct locator evaluation", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      fake.send.mockImplementation(async (method: string) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
        if (method === "Target.attachToTarget") return { sessionId: "page-session" }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
        if (method === "Runtime.evaluate") return await new Promise(() => {})
        return {}
      })
      const { page } = await attachCDPPage(fake.client)

      const count = page.locator("button").count()
      const result = expect(count).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)
      await result
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("invalidates the page after a direct locator timeout", async () => {
    vi.useFakeTimers()
    try {
      let resolveEvaluation!: (value: { result: { value: boolean } }) => void
      const fake = fakeClient()
      fake.send.mockImplementation(async (method: string) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
        if (method === "Target.attachToTarget") return { sessionId: "page-session" }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
        if (method === "Runtime.evaluate") {
          return await new Promise<{ result: { value: boolean } }>(resolve => {
            resolveEvaluation = resolve
          })
        }
        return {}
      })
      const { page } = await attachCDPPage(fake.client)

      const first = page.locator("input").fill("late")
      const firstResult = expect(first).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)
      await firstResult
      await expect(page.locator("input").fill("next")).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      resolveEvaluation({ result: { value: true } })
      await vi.advanceTimersByTimeAsync(0)
      expect(fake.send.mock.calls.filter(([method]) => method === "Runtime.evaluate")).toHaveLength(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds page key dispatches", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeClient()
      fake.send.mockImplementation(async (method: string) => {
        if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
        if (method === "Target.attachToTarget") return { sessionId: "page-session" }
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
        if (method === "Input.dispatchKeyEvent") return await new Promise(() => {})
        return {}
      })
      const { page } = await attachCDPPage(fake.client)

      const press = page.press("Enter")
      const result = expect(press).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)
      await result
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("sends text for printable keys", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      return {}
    })
    const { page } = await attachCDPPage(fake.client)

    await page.press("a")

    expect(fake.send).toHaveBeenCalledWith(
      "Input.dispatchKeyEvent",
      { code: "KeyA", key: "a", nativeVirtualKeyCode: 65, text: "a", type: "keyDown", windowsVirtualKeyCode: 65 },
      "page-session",
    )

    await page.press("Enter")
    expect(fake.send).toHaveBeenCalledWith(
      "Input.dispatchKeyEvent",
      { code: "Enter", key: "Enter", nativeVirtualKeyCode: 13, text: "\r", type: "keyDown", windowsVirtualKeyCode: 13 },
      "page-session",
    )

    await page.press("😀")
    expect(fake.send).toHaveBeenCalledWith(
      "Input.dispatchKeyEvent",
      { key: "😀", text: "😀", type: "keyDown" },
      "page-session",
    )
  })

  it("invalidates the page after a partial key dispatch", async () => {
    const fake = fakeClient()
    let keyEvents = 0
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      if (method === "Input.dispatchKeyEvent" && ++keyEvents === 2) throw new Error("key release failed")
      return {}
    })
    const { page } = await attachCDPPage(fake.client)

    await expect(page.press("Enter")).rejects.toThrow("key release failed")
    await expect(page.locator("main").count()).rejects.toThrow("key release failed")
  })

  it("rejects failed page navigations", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.navigate") return { errorText: "net::ERR_NAME_NOT_RESOLVED" }
      return {}
    })
    const { page } = await attachCDPPage(fake.client)

    await expect(page.goto("https://missing.invalid")).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
    })
    expect(fake.send).not.toHaveBeenCalledWith("Runtime.evaluate", expect.anything(), "page-session")
  })

  it("applies the viewport and user agent before the page is used", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client, { viewport: { width: 1280, height: 800 }, userAgent: "ScreenshotJob/1.0" })

    expect(fake.send).toHaveBeenCalledWith(
      "Emulation.setDeviceMetricsOverride",
      { deviceScaleFactor: 1, height: 800, mobile: false, width: 1280 },
      "page-session",
    )
    expect(fake.send).toHaveBeenCalledWith("Emulation.setUserAgentOverride", { userAgent: "ScreenshotJob/1.0" }, "page-session")
  })

  it("takes a scaled screenshot of the viewport and returns its bytes", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Runtime.evaluate") return { result: { value: { fullHeight: 2400, fullWidth: 1280, height: 800, width: 1280, x: 0, y: 100 } } }
      if (method === "Page.captureScreenshot") return { data: btoa("\xFF\xD8\xFF") }
      return {}
    })

    await expect(page.screenshot({ type: "jpeg", quality: 60, scale: 0.5 })).resolves.toEqual(new Uint8Array([0xFF, 0xD8, 0xFF]))
    expect(fake.send).toHaveBeenCalledWith("Page.captureScreenshot", {
      captureBeyondViewport: false,
      clip: { height: 800, scale: 0.5, width: 1280, x: 0, y: 100 },
      format: "jpeg",
      quality: 60,
    }, "page-session")
  })

  it.each([
    { scale: undefined, width: 1265, height: 2500, expectedWidth: 1280, expectedHeight: 2500 },
    { scale: 0.5, width: 1265, height: 2500, expectedWidth: 1280, expectedHeight: 2500 },
    { scale: 0.5, width: 1600, height: 785, expectedWidth: 1600, expectedHeight: 800 },
  ])("keeps full-page bounds at least as large as the viewport ($width × $height at $scale)", async ({ scale, width, height, expectedWidth, expectedHeight }) => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Page.getLayoutMetrics") return { cssContentSize: { height, width, x: 0, y: 0 } }
      if (method === "Runtime.evaluate") return { result: { value: { width: 1280, height: 800, x: 0, y: 100 } } }
      return { data: "" }
    })

    await page.screenshot({ fullPage: true, ...(scale === undefined ? {} : { scale }) })
    expect(fake.send).toHaveBeenCalledWith("Page.captureScreenshot", {
      captureBeyondViewport: true,
      clip: { height: expectedHeight, scale: scale ?? 1, width: expectedWidth, x: 0, y: 0 },
      format: "png",
    }, "page-session")
  })

  it("rejects Kitesurf screenshot options that the engine cannot honor", async () => {
    const fake = fakeClient("kitesurf")
    const { page } = await attachCDPPage(fake.client, { viewport: { width: 1280, height: 800 } })
    for (const options of [{ scale: 0.5 }, { type: "jpeg", quality: 0 }] as const) {
      await expect(page.screenshot(options)).rejects.toMatchObject({
        code: "BROWSER_SCREENSHOT_OPTIONS_INVALID",
        message: expect.stringContaining("Kitesurf"),
      })
    }
    expect(fake.send).not.toHaveBeenCalledWith("Page.captureScreenshot", expect.anything(), "page-session")

    fake.send.mockResolvedValue({ data: "AQ==" })
    await expect(page.screenshot({ type: "jpeg", quality: 1, scale: 1 })).resolves.toEqual(Uint8Array.of(1))
    expect(fake.send).toHaveBeenCalledWith("Page.captureScreenshot", {
      captureBeyondViewport: false, format: "jpeg", quality: 1,
    }, "page-session")
  })

  it("applies a Kitesurf viewport that the engine keeps until the first navigation", async () => {
    const fake = fakeClient("kitesurf")
    let requested = { width: 1280, height: 720 }
    let applied = { width: 1280, height: 720 }
    fake.send.mockImplementation(async (method, params) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      if (method === "Emulation.setDeviceMetricsOverride" && params?.width !== undefined && params.height !== undefined) {
        requested = { width: params.width, height: params.height }
      }
      if (method === "Page.navigate") {
        applied = requested
        return { loaderId: "document-loader" }
      }
      if (method === "Runtime.evaluate") return { result: { value: applied.width === requested.width && applied.height === requested.height } }
      return {}
    })

    const { page } = await attachCDPPage(fake.client, { viewport: { width: 1280, height: 800 } })
    expect(fake.send).toHaveBeenCalledWith("Emulation.setDeviceMetricsOverride", {
      deviceScaleFactor: 1, height: 800, mobile: false, width: 1280,
    }, "page-session")
    expect(fake.send).not.toHaveBeenCalledWith("Runtime.evaluate", expect.anything(), "page-session")

    const navigation = page.goto("https://example.com/")
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith("Page.navigate", expect.anything(), "page-session"))
    fake.emit("Page.lifecycleEvent", { frameId: "main-frame", loaderId: "document-loader", name: "load" })
    await navigation
    expect(applied).toEqual({ width: 1280, height: 800 })
  })

  it.each([
    [{ width: 3000, height: 1000 }],
    [{ width: 1280, height: 2600 }],
    [{ width: 2560, height: 1600 }],
    [{ width: 15, height: 800 }],
  ])("rejects the Kitesurf viewport %j before it opens the page", async (viewport) => {
    const fake = fakeClient("kitesurf")
    await expect(attachCDPPage(fake.client, { viewport })).rejects.toMatchObject({
      code: "BROWSER_DEFINITION_INVALID",
      message: expect.stringMatching(/from 16 to 2560 pixels.*2560 × 1440 pixels.*browser.open\(\{ viewport \}\)/),
    })
    expect(fake.send).not.toHaveBeenCalled()
  })

  it.each([
    [{ width: 2560, height: 1440 }],
    [{ width: 16, height: 2560 }],
  ])("accepts the Kitesurf viewport %j at the engine limits", async (viewport) => {
    const fake = fakeClient("kitesurf")
    await attachCDPPage(fake.client, { viewport })
    expect(fake.send).toHaveBeenCalledWith("Emulation.setDeviceMetricsOverride", { deviceScaleFactor: 1, mobile: false, ...viewport }, "page-session")
  })

  it("names a Kitesurf page crash instead of a dead session", async () => {
    const fake = fakeClient("kitesurf")
    const answer = fake.send.getMockImplementation()
    const dead = "session is dead (page engine crashed (Maximum call stack size exceeded))"
    fake.send.mockImplementation(async (method: string, params) => {
      if (method === "Runtime.evaluate") return { exceptionDetails: { exception: { description: `PageScript.evaluate: ${dead}` }, text: "Uncaught" } }
      if (method === "Page.captureScreenshot") throw new Error(`Page.captureScreenshot failed: getRenderPort failed: PageScript ${dead}`)
      return await answer?.(method, params)
    })
    const crashed = {
      code: "BROWSER_PAGE_CRASHED",
      message: expect.stringContaining("Kitesurf stopped the page (page engine crashed (Maximum call stack size exceeded))"),
      fix: expect.stringContaining("`browser.open({ require: [\"fullChromium\"] })`"),
    }

    const { page } = await attachCDPPage(fake.client)
    await expect(page.addStyle("body { color: red }")).rejects.toMatchObject(crashed)
    await expect(page.title()).rejects.toMatchObject(crashed)

    const second = await attachCDPPage(fake.client)
    await expect(second.page.screenshot()).rejects.toMatchObject(crashed)
  })

  it("keeps a Kitesurf page usable after a script exception mentioning a dead session", async () => {
    const fake = fakeClient("kitesurf")
    const answer = fake.send.getMockImplementation()
    fake.send.mockImplementation(async (method, params) => {
      if (method === "Runtime.evaluate") return params?.expression === "document.title"
        ? { result: { value: "Still alive" } }
        : { exceptionDetails: { exception: { description: "Error: session is dead (application ended)\n    at <anonymous>:1:1" }, text: "Uncaught" } }
      return await answer?.(method, params)
    })

    const { page } = await attachCDPPage(fake.client)
    await expect(page.evaluate(() => { throw new Error("session is dead (application ended)") })).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
      message: expect.stringContaining("session is dead (application ended)"),
    })
    await expect(page.title()).resolves.toBe("Still alive")
  })

  const deadSessionReason = "page engine crashed (Maximum call stack size exceeded)"
  const deadSession = `session is dead (${deadSessionReason})`
  const evaluateCrash = { exceptionDetails: { exception: { description: `PageScript.evaluate: ${deadSession}` }, text: "Uncaught" } }

  it.each<{ name: string, method: string, result: () => unknown, step: (page: BrowserPage) => Promise<unknown> }>([
    { name: "full-page screenshot", method: "Runtime.evaluate", result: () => evaluateCrash, step: page => page.screenshot({ fullPage: true }) },
    { name: "locator count", method: "Runtime.evaluate", result: () => evaluateCrash, step: page => page.locator("a").count() },
    { name: "locator click", method: "Runtime.evaluate", result: () => evaluateCrash, step: page => page.locator("a").click() },
    { name: "navigation result", method: "Page.navigate", result: () => ({ errorText: deadSession }), step: page => page.goto("https://example.com") },
    { name: "navigation rejection", method: "Page.navigate", result: () => { throw browserProviderError("cdp", deadSession) }, step: page => page.goto("https://example.com") },
    { name: "key dispatch", method: "Input.dispatchKeyEvent", result: () => { throw browserProviderError("cdp", deadSession) }, step: page => page.press("Enter") },
  ])("recognizes a Kitesurf crash first reported by $name", async ({ method, result, step }) => {
    const fake = fakeClient("kitesurf")
    const answer = fake.send.getMockImplementation()
    fake.send.mockImplementation(async (command, params) => command === method ? result() : await answer?.(command, params))

    const { page } = await attachCDPPage(fake.client)
    const failure = await step(page).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: "BROWSER_PAGE_CRASHED", message: expect.stringContaining(deadSessionReason) })
    await expect(page.title()).rejects.toBe(failure)
  })

  it("stops a page step when the page target crashes", async () => {
    const fake = fakeClient("kitesurf")
    const { page } = await attachCDPPage(fake.client)

    const navigation = expect(page.goto("https://example.com")).rejects.toMatchObject({
      code: "BROWSER_PAGE_CRASHED",
      message: expect.stringContaining("Kitesurf stopped the page, so"),
    })
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith("Page.navigate", { url: "https://example.com" }, "page-session"))
    fake.emit("Inspector.targetCrashed", {})

    await navigation
    await expect(page.evaluate(() => 1)).rejects.toMatchObject({ code: "BROWSER_PAGE_CRASHED" })
  })

  it("accepts a viewport over the Kitesurf limits on Chromium", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client, { viewport: { width: 3000, height: 1000 } })
    expect(fake.send).toHaveBeenCalledWith("Emulation.setDeviceMetricsOverride", {
      deviceScaleFactor: 1, height: 1000, mobile: false, width: 3000,
    }, "page-session")
  })

  it.each([
    [{ type: "gif" }, "`type` must be"],
    [{ quality: 80 }, "`quality` applies only to JPEG and WebP images."],
    [{ type: "jpeg", quality: 101 }, "`quality` must be an integer from 0 to 100."],
    [{ scale: 0 }, "`scale` must be a number greater than 0."],
  ])("rejects screenshot options %j", async (options, reason) => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    await expect(page.screenshot(options as Parameters<typeof page.screenshot>[0])).rejects.toMatchObject({
      code: "BROWSER_SCREENSHOT_OPTIONS_INVALID",
      message: expect.stringContaining(reason),
    })
    expect(fake.send).not.toHaveBeenCalledWith("Page.captureScreenshot", expect.anything(), "page-session")
  })

  it("sends init scripts, cookies and evaluated functions with JSON arguments", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)

    await page.addInitScript((consent: { analytics: boolean }) => consent.analytics, { analytics: false })
    await page.setCookies([{ name: "consent", value: "yes", domain: "example.com" }])
    await page.evaluate((count: number) => count + 1, 1)

    expect(fake.send).toHaveBeenCalledWith(
      "Page.addScriptToEvaluateOnNewDocument",
      { source: expect.stringMatching(/\(\{"analytics":false\}\)$/) },
      "page-session",
    )
    expect(fake.send).toHaveBeenCalledWith("Network.setCookies", { cookies: [{ name: "consent", value: "yes", domain: "example.com" }] }, "page-session")
    expect(fake.send).toHaveBeenCalledWith(
      "Runtime.evaluate",
      expect.objectContaining({ awaitPromise: true, expression: expect.stringMatching(/\(1\)$/) }),
      "page-session",
    )
  })

  it("serializes method references without changing async arrow functions", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)
    const scripts = {
      add(value: number) { return value + 1 },
      async double(value: number) { return value * 2 },
    }
    const async = async (value: number) => value * 3
    await page.addInitScript(scripts.add, 10)
    await page.evaluate(scripts.double, 10)
    await page.evaluate(async, 10)

    const init = fake.send.mock.calls.find(([method]) => method === "Page.addScriptToEvaluateOnNewDocument")
    const evaluations = fake.send.mock.calls.filter(([method]) => method === "Runtime.evaluate")
    expect(runInNewContext(init?.[1]?.source ?? "")).toBe(11)
    await expect(runInNewContext(evaluations[0]?.[1]?.expression ?? "")).resolves.toBe(20)
    await expect(runInNewContext(evaluations[1]?.[1]?.expression ?? "")).resolves.toBe(30)
  })

  it("serializes quoted and numeric shorthand methods alongside identifier methods and arrow functions", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)
    const scripts = {
      "a b"(value: number) { return value + 1 },
      async "c d"(value: number) { return value + 2 },
      0(value: number) { return value + 3 },
      async 1.5(value: number) { return value + 4 },
      plain(value: number) { return value + 5 },
    }
    const arrow = (value: number) => value + 6

    await page.evaluate(scripts["a b"], 10)
    await page.evaluate(scripts["c d"], 10)
    await page.evaluate(scripts[0], 10)
    await page.evaluate(scripts[1.5], 10)
    await page.evaluate(scripts.plain, 10)
    await page.evaluate(arrow, 10)

    const expressions = fake.send.mock.calls
      .filter(([method]) => method === "Runtime.evaluate")
      .map(([, params]) => params?.expression ?? "")

    expect(runInNewContext(expressions[0]!)).toBe(11)
    await expect(runInNewContext(expressions[1]!)).resolves.toBe(12)
    expect(runInNewContext(expressions[2]!)).toBe(13)
    await expect(runInNewContext(expressions[3]!)).resolves.toBe(14)
    expect(runInNewContext(expressions[4]!)).toBe(15)
    expect(runInNewContext(expressions[5]!)).toBe(16)
  })

  it("keeps the shorthand method receiver for evaluation and init scripts", async () => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)
    const scripts = {
      factorial(value: number): number {
        return value <= 1 ? 1 : value * this.factorial(value - 1)
      },
      "a b"(value: number): number {
        return value <= 1 ? 1 : value * this["a b"](value - 1)
      },
    }

    await page.evaluate(scripts.factorial, 5)
    await page.addInitScript(scripts["a b"], 5)

    const evaluation = fake.send.mock.calls.find(([method]) => method === "Runtime.evaluate")
    const init = fake.send.mock.calls.find(([method]) => method === "Page.addScriptToEvaluateOnNewDocument")
    expect(runInNewContext(evaluation?.[1]?.expression ?? "")).toBe(120)
    expect(runInNewContext(init?.[1]?.source ?? "")).toBe(120)
  })

  it.each([
    ['"a b" /* label */ (value) { return value + 1 }', '"a b"'],
    ["async /* label */ 0 // parameters\n (value) { return value + 1 }", "0"],
    ["plain /* label */ (value) { return value + 1 }", '"plain"'],
  ])("serializes shorthand methods with comments: %s", async (source, key) => {
    const fake = fakeClient()
    const { page } = await attachCDPPage(fake.client)
    const script = runInNewContext(`({${source}})[${key}]`) as (value: number) => number | Promise<number>

    await page.evaluate(script, 10)

    const evaluation = fake.send.mock.calls.find(([method]) => method === "Runtime.evaluate")
    expect(await runInNewContext(evaluation?.[1]?.expression ?? "")).toBe(11)
  })
})

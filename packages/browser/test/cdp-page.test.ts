import { runInNewContext } from "node:vm"

import { afterEach, describe, expect, it, vi } from "vitest"

import { browserProviderError } from "../src/errors.ts"
import { attachCDPPage } from "../src/internal/cdp-page.ts"
import { markdownExpression } from "../src/internal/page-actions.injected.ts"

import type { CDPClient } from "../src/controllers/cdp.ts"
import type { BrowserPage } from "../src/types.ts"

type SendParams = { expression?: string, source?: string, targetId?: string, type?: string, width?: number, height?: number }

type PageHandler = (method: string, params?: SendParams) => unknown

function fakeClient(engine?: CDPClient["engine"]) {
  const listeners = new Map<string, Set<(params: unknown, sessionId?: string) => void>>()
  const send = vi.fn(async (method: string, params?: SendParams): Promise<unknown> => {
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

async function openPage(engine?: CDPClient["engine"]) {
  const fake = fakeClient(engine)
  const { page } = await attachCDPPage(fake.client)
  return { fake, page }
}

function answerPageTarget(fake: ReturnType<typeof fakeClient>, handler: PageHandler) {
  fake.send.mockImplementation(async (method: string, params?: SendParams) => {
    if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
    if (method === "Target.attachToTarget") return { sessionId: "page-session" }
    if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
    return await handler(method, params)
  })
}

type FakeClient = ReturnType<typeof fakeClient>

async function openAnswering(handler: PageHandler, engine?: CDPClient["engine"]) {
  const fake = fakeClient(engine)
  answerPageTarget(fake, handler)
  const { page } = await attachCDPPage(fake.client)
  return { fake, page }
}

const openStalled = (stalledMethod: string) => openAnswering(async method => method === stalledMethod ? await new Promise(() => {}) : {})
const expectProviderError = (promise: Promise<unknown>) => expect(promise).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })

async function expectTimedOut(promise: Promise<unknown>, ms = 30_000) {
  const result = expectProviderError(promise)
  await vi.advanceTimersByTimeAsync(ms)
  await result
}

const expectSent = (fake: FakeClient, method: string, params: unknown) =>
  expect(fake.send).toHaveBeenCalledWith(method, params, "page-session")

const expectNotSent = (fake: FakeClient, method: string, params: unknown = expect.anything()) =>
  expect(fake.send).not.toHaveBeenCalledWith(method, params, "page-session")

const evaluateCalls = (fake: FakeClient) => fake.send.mock.calls.filter(([method]) => method === "Runtime.evaluate")

const clickEvaluations = (fake: FakeClient) =>
  evaluateCalls(fake).filter(([, params]) => String(params?.expression).includes('"click" === "click"'))

function expectNoClickListeners(fake: FakeClient) {
  expect(fake.listenerCount("Page.frameRequestedNavigation")).toBe(0)
  expect(fake.listenerCount("Page.frameStoppedLoading")).toBe(0)
  expect(fake.listenerCount("Page.navigatedWithinDocument")).toBe(0)
}

function mockSendOverride(fake: FakeClient, override: (method: string, params: SendParams | undefined, fallback: PageHandler) => unknown) {
  const answer = fake.send.getMockImplementation()
  fake.send.mockImplementation(async (method: string, params?: SendParams) => await override(method, params, (m, p) => answer?.(m, p)))
}

afterEach(() => {
  vi.useRealTimers()
})

describe("CDP page", () => {
  it("waits for a rendered frame after the pointer moves in hover", async () => {
    const { fake, page } = await openPage("kitesurf")
    fake.send.mockClear()
    await page.locator("button").hover()
    const methods = fake.send.mock.calls.map(([method]) => method)
    const move = methods.indexOf("Input.dispatchMouseEvent")
    expect(move).toBeGreaterThan(-1)
    expect(fake.send.mock.calls.slice(move + 1).some(([method, params]) => method === "Runtime.evaluate" && params?.expression?.includes("requestAnimationFrame"))).toBe(true)
  })

  it("rejects hover when the frame probe throws", async () => {
    const { fake, page } = await openPage("kitesurf")
    fake.send.mockResolvedValueOnce({ result: { value: { x: 10, y: 20 } } })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ exceptionDetails: { text: "Frame probe failed" } })

    await expectProviderError(page.locator("button").hover())
  })

  it("bounds hover when no frame arrives", async () => {
    vi.useFakeTimers()
    const { fake, page } = await openPage("kitesurf")
    fake.send.mockResolvedValueOnce({ result: { value: { x: 10, y: 20 } } })
      .mockResolvedValueOnce({})
      .mockImplementationOnce(() => new Promise(() => {}))

    await expectTimedOut(page.locator("button").hover())
  })

  it("rejects a PDF provider error even when fallback bytes are returned", async () => {
    const { fake, page } = await openPage("kitesurf")
    fake.send.mockResolvedValueOnce({ data: btoa("%PDF-1.4"), error: "Render failed" })

    await expect(page.pdf()).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR", cause: "Render failed" })
  })

  it("bounds waitForLoad by its timeout while an earlier page operation runs", async () => {
    vi.useFakeTimers()
    const { fake, page } = await openPage()
    fake.send.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve({ result: { value: 1 } }), 100)))
    const slow = page.evaluate("slow")
    await expectTimedOut(page.waitForLoad({ timeout: "20ms" }), 20)

    await vi.advanceTimersByTimeAsync(80)
    await slow
    await expect(page.evaluate("true")).resolves.toBe(true)
    expectNotSent(fake, "Runtime.evaluate", expect.objectContaining({ expression: "document.readyState" }))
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

  it("attaches directly to the page target that the connection names without Target.getTargets", async () => {
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string, params?: SendParams) => {
      if (method === "Target.attachToTarget") {
        if (params?.targetId !== "mine") throw browserProviderError("cdp", "No target with given id found")
        return { sessionId: "page-session" }
      }
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main-frame" } } }
      return {}
    })

    await attachCDPPage({ ...fake.client, preferredTargetId: "mine" })

    expect(fake.send).not.toHaveBeenCalledWith("Target.getTargets")
    expect(fake.send).toHaveBeenCalledWith("Target.attachToTarget", { flatten: true, targetId: "mine" })
    await expect(attachCDPPage({ ...fake.client, preferredTargetId: "gone" })).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
    })
  })

  it("returns raw base64 screenshots directly through screenshotBase64", async () => {
    const fake = fakeClient()
    const payload = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    answerPageTarget(fake, async (method) => method === "Page.captureScreenshot" ? { data: payload } : {})

    const { screenshotBase64 } = await attachCDPPage(fake.client)
    await expect(screenshotBase64()).resolves.toBe(payload)
  })

  it("reads the page title and HTML", async () => {
    const { fake, page } = await openAnswering(async (method, params) => {
      if (method !== "Runtime.evaluate") return {}
      if (params?.expression === "document.title") return { result: { value: "Docs" } }
      return { result: { value: "<!DOCTYPE html><html></html>" } }
    })

    await expect(page.title()).resolves.toBe("Docs")
    await expect(page.content()).resolves.toBe("<!DOCTYPE html><html></html>")
    expectSent(fake, "Runtime.evaluate", { awaitPromise: true, expression: "document.title", returnByValue: true })
  })

  it("rejects a non-string result for page text", async () => {
    const { page } = await openPage()

    await expectProviderError(page.title())
    await expectProviderError(page.content())
  })

  it("bounds page setup", async () => {
    vi.useFakeTimers()
    const fake = fakeClient()
    fake.send.mockImplementation(async () => await new Promise(() => {}))

    await expectTimedOut(attachCDPPage(fake.client), 30_100)
  })

  it("rejects an invalid navigation timeout without sending Page.navigate", async () => {
    const { fake, page } = await openPage()

    await expect(page.goto("https://example.com/", { timeout: "-1s" })).rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    expectNotSent(fake, "Page.navigate")
  })

  it("navigates and interacts with locators", async () => {
    const { fake, page } = await openPage()

    const navigation = page.goto("https://ray.so/")
    await vi.waitFor(() => expectSent(fake, "Page.navigate", { url: "https://ray.so/" }))
    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await navigation
    const editor = page.locator("textarea")
    await editor.waitFor()
    expect(await editor.count()).toBe(1)
    await editor.fill("const answer = 42")
    expect(await editor.inputValue()).toBe("typescript")
    const fill = evaluateCalls(fake).find(([, params]) => String(params?.expression).includes('new Event("input"'))
    expect(fill).toBeDefined()
    expect(String(fill?.[1]?.expression)).toContain("element.focus()")

    await page.locator("button", { hasText: "Export Image" }).click()
    expectSent(fake, "Input.dispatchMouseEvent", { button: "left", clickCount: 1, type: "mousePressed", x: 10, y: 20 })
    const clickExpression = String(clickEvaluations(fake)[0]?.[1]?.expression)
    expect(clickExpression).toContain("element.scrollIntoView")
    expect(clickExpression).toContain("element.getClientRects")
    expect(clickExpression).toContain("document.elementFromPoint")
    expect(clickExpression).toContain("for (const rect of rects)")
    expectSent(fake, "Input.dispatchMouseEvent", { button: "left", clickCount: 1, type: "mouseReleased", x: 10, y: 20 })
    expectSent(fake, "Page.navigate", { url: "https://ray.so/" })
  })

  it("bounds page navigation", async () => {
    const { fake, page } = await openStalled("Page.navigate")

    await expectProviderError(page.goto("https://example.com", { timeout: "1ms" }))
    await expectProviderError(page.locator("main").count())
    expectNotSent(fake, "Runtime.evaluate")
  })

  it("treats visible SVG elements as locator matches", async () => {
    const { fake, page } = await openPage()

    await page.locator("svg").waitFor()

    expectSent(fake, "Runtime.evaluate", expect.objectContaining({ expression: expect.stringContaining("element instanceof Element") }))
  })

  it("does not invalidate a reusable page after a short locator wait timeout", async () => {
    vi.useFakeTimers()
    let visibleEvaluations = 0
    const { page } = await openAnswering(async (method, params) => {
      if (method !== "Runtime.evaluate") return {}
      if (params?.expression?.includes('"visible" === "visible"') && visibleEvaluations++ === 0) {
        return await new Promise(() => {})
      }
      if (params?.expression?.includes('"count" === "count"')) return { result: { value: 1 } }
      return { result: { value: true } }
    })

    await expectTimedOut(page.locator("main").waitFor({ timeout: "10ms" }), 10)
    await vi.advanceTimersByTimeAsync(30_000)

    await expect(page.locator("main").count()).resolves.toBe(1)
  })

  it("allows SVG elements through the pointer click path", async () => {
    const { fake, page } = await openPage()

    await page.locator("svg[role=button]").click()

    const clickExpression = String(clickEvaluations(fake)[0]?.[1]?.expression)
    expect(clickExpression).toContain("element instanceof Element")
    expect(clickExpression.indexOf("element instanceof Element")).toBeLessThan(clickExpression.indexOf("element instanceof HTMLElement"))
  })

  it("serializes overlapping page navigations", async () => {
    let navigation = 0
    const { fake, page } = await openAnswering(async (method) => {
      if (method === "Page.navigate") return { loaderId: `loader-${++navigation}` }
      return {}
    })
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
    const { fake, page } = await openPage()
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
    const { fake, page } = await openPage()

    const navigation = page.goto("https://example.com/", { waitUntil: "networkidle" })
    await vi.waitFor(() => expect(fake.send).toHaveBeenCalledWith("Page.navigate", { url: "https://example.com/" }, "page-session"))
    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "networkIdle" })
    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await navigation
  })

  it("rejects an unknown waitUntil before it navigates", async () => {
    const { fake, page } = await openPage()
    fake.send.mockClear()

    await expect(page.goto("https://example.com/", { waitUntil: "networkidle0" } as unknown as Parameters<typeof page.goto>[1])).rejects.toMatchObject({
      code: "BROWSER_GOTO_OPTIONS_INVALID",
    })
    expect(fake.send).not.toHaveBeenCalledWith("Page.navigate", expect.anything(), expect.anything())
  })

  it("serializes locator clicks behind explicit navigation", async () => {
    const { fake, page } = await openPage()

    const navigation = page.goto("https://example.com/first")
    await vi.waitFor(() => expectSent(fake, "Page.navigate", { url: "https://example.com/first" }))
    const click = page.locator("a.next").click()
    await Promise.resolve()
    expectNotSent(fake, "Runtime.evaluate", expect.objectContaining({ expression: expect.stringContaining('"click" === "click"') }))

    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await navigation
    await click

    expectSent(fake, "Runtime.evaluate", expect.objectContaining({ expression: expect.stringContaining('"click" === "click"') }))
  })

  it("serializes locator evaluation behind explicit navigation", async () => {
    const { fake, page } = await openPage()

    const navigation = page.goto("https://example.com/next")
    const count = page.locator("main").count()
    await vi.waitFor(() => expectSent(fake, "Page.navigate", { url: "https://example.com/next" }))
    expectNotSent(fake, "Runtime.evaluate", expect.objectContaining({ expression: expect.stringContaining('"count" === "count"') }))

    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await navigation
    await expect(count).resolves.toBe(1)
  })

  it("keeps later clicks usable when a queued click expires", async () => {
    vi.useFakeTimers()
    const { fake, page } = await openPage()

    const navigation = page.goto("https://example.com/slow", { timeout: "1m" })
    await vi.waitFor(() => expectSent(fake, "Page.navigate", { url: "https://example.com/slow" }))
    await expectTimedOut(page.locator("a.expired").click())

    fake.emit("Page.lifecycleEvent", { loaderId: "document-loader", name: "load" })
    await navigation
    const currentClick = page.locator("a.current").click()
    await vi.advanceTimersByTimeAsync(0)
    await currentClick

    const clickExpressions = clickEvaluations(fake)
    expect(clickExpressions).toHaveLength(1)
    expect(String(clickExpressions[0]?.[1]?.expression)).toContain("a.current")
  })

  it("waits for navigation requested by a locator click to stop", async () => {
    const { fake, page } = await openAnswering(async (method) => {
      if (method === "Runtime.evaluate") {
        fake.emit("Page.frameRequestedNavigation", { frameId: "main-frame" })
        return { result: { value: true } }
      }
      return {}
    })
    let clicked = false

    const click = page.locator("a").click().then(() => {
      clicked = true
    })
    await vi.waitFor(() => expectSent(fake, "Runtime.evaluate", expect.objectContaining({ expression: expect.stringContaining('"click" === "click"') })))
    expect(clicked).toBe(false)
    fake.emit("Page.frameStoppedLoading", { frameId: "main-frame" })
    await click
  })

  it("completes locator clicks after same-document navigation", async () => {
    const { fake, page } = await openAnswering(async (method, params) => {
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

    await page.locator("a[href='#main']").click()
    await expect(page.locator("main").count()).resolves.toBe(1)
  })

  it("serializes locator click navigation waits", async () => {
    let evaluations = 0
    const { fake, page } = await openAnswering(async (method) => {
      if (method === "Runtime.evaluate") {
        evaluations++
        if (evaluations === 1) fake.emit("Page.frameRequestedNavigation", { frameId: "main-frame" })
        return { result: { value: true } }
      }
      return {}
    })

    const first = page.locator("a:first-child").click()
    const second = page.locator("a:last-child").click()
    await vi.waitFor(() => expect(evaluations).toBe(1))
    fake.emit("Page.frameStoppedLoading", { frameId: "main-frame" })
    await Promise.all([first, second])
    expect(evaluations).toBe(2)
  })

  it("invalidates later clicks after a navigation timeout", async () => {
    vi.useFakeTimers()
    let evaluations = 0
    const { fake, page } = await openAnswering(async (method) => {
      if (method === "Runtime.evaluate") {
        evaluations++
        fake.emit("Page.frameRequestedNavigation", { frameId: "main-frame" })
        return { result: { value: true } }
      }
      return {}
    })

    const firstResult = expectProviderError(page.locator("a:first-child").click())
    await vi.advanceTimersByTimeAsync(0)
    expect(evaluations).toBe(1)
    await vi.advanceTimersByTimeAsync(30_000)
    await firstResult
    await expectProviderError(page.locator("a:last-child").click())
    await expectProviderError(page.locator("main").count())
    fake.emit("Page.frameStoppedLoading", { frameId: "main-frame" })
    await vi.advanceTimersByTimeAsync(0)
    expect(evaluations).toBe(1)
  })

  it("invalidates the page after a partial pointer dispatch", async () => {
    const { page } = await openAnswering(async (method, params) => {
      if (method === "Runtime.evaluate") return { result: { value: { x: 10, y: 20 } } }
      if (method === "Input.dispatchMouseEvent" && params?.type === "mouseReleased") throw new Error("release failed")
      return {}
    })

    await expect(page.locator("button").click()).rejects.toThrow("release failed")
    await expect(page.locator("main").count()).rejects.toThrow("release failed")
  })

  it("bounds a stalled locator click evaluation", async () => {
    vi.useFakeTimers()
    const { fake, page } = await openStalled("Runtime.evaluate")

    await expectTimedOut(page.locator("button").click())
    expectNoClickListeners(fake)
  })

  it("removes click navigation listeners when the wait times out", async () => {
    vi.useFakeTimers()
    const { fake, page } = await openAnswering(async (method) => {
      if (method === "Runtime.evaluate") {
        fake.emit("Page.frameRequestedNavigation", { frameId: "main-frame" })
        return { result: { value: { x: 10, y: 20 } } }
      }
      return {}
    })
    const click = page.locator("a").click()
    await vi.waitFor(() => expect(fake.listenerCount("Page.frameRequestedNavigation")).toBe(1))

    await expectTimedOut(click)
    expectNoClickListeners(fake)
  })

  it("removes lifecycle listeners when navigation times out", async () => {
    vi.useFakeTimers()
    const { fake, page } = await openAnswering(async (method) => {
      if (method === "Page.navigate") return { loaderId: "document-loader" }
      return {}
    })
    const navigation = page.goto("https://example.com")
    await vi.waitFor(() => expect(fake.listenerCount("Page.lifecycleEvent")).toBe(1))

    await expectTimedOut(navigation)
    expect(fake.listenerCount("Page.lifecycleEvent")).toBe(0)
  })

  it("does not advance the click queue after a timed-out evaluation resolves late", async () => {
    vi.useFakeTimers()
    let evaluations = 0
    let resolveEvaluation!: (value: { result: { value: boolean } }) => void
    const { page } = await openAnswering(async (method) => {
      if (method === "Runtime.evaluate") {
        evaluations++
        return await new Promise<{ result: { value: boolean } }>((resolve) => {
          resolveEvaluation = resolve
        })
      }
      return {}
    })

    const firstResult = expectProviderError(page.locator("a:first-child").click())
    await vi.advanceTimersByTimeAsync(10_000)
    const secondResult = expectProviderError(page.locator("a:last-child").click())
    await vi.advanceTimersByTimeAsync(20_000)
    await firstResult
    resolveEvaluation({ result: { value: true } })
    await vi.advanceTimersByTimeAsync(0)
    await secondResult
    expect(evaluations).toBe(1)
  })

  it("bounds locator evaluation", async () => {
    const { page } = await openStalled("Runtime.evaluate")

    await expectProviderError(page.locator("button").waitFor({ timeout: "1ms" }))
  })

  it("bounds direct locator evaluation", async () => {
    vi.useFakeTimers()
    const { page } = await openStalled("Runtime.evaluate")

    await expectTimedOut(page.locator("button").count())
  })

  it("invalidates the page after a direct locator timeout", async () => {
    vi.useFakeTimers()
    let resolveEvaluation!: (value: { result: { value: boolean } }) => void
    const { fake, page } = await openAnswering(async (method) => {
      if (method === "Runtime.evaluate") {
        return await new Promise<{ result: { value: boolean } }>(resolve => {
          resolveEvaluation = resolve
        })
      }
      return {}
    })

    await expectTimedOut(page.locator("input").fill("late"))
    await expectProviderError(page.locator("input").fill("next"))
    resolveEvaluation({ result: { value: true } })
    await vi.advanceTimersByTimeAsync(0)
    expect(evaluateCalls(fake)).toHaveLength(1)
  })

  it("bounds page key dispatches", async () => {
    vi.useFakeTimers()
    const { page } = await openStalled("Input.dispatchKeyEvent")

    await expectTimedOut(page.press("Enter"))
  })

  it("sends text for printable keys", async () => {
    const { fake, page } = await openAnswering(async () => ({}))

    await page.press("a")
    expectSent(fake, "Input.dispatchKeyEvent", { code: "KeyA", key: "a", nativeVirtualKeyCode: 65, text: "a", type: "keyDown", windowsVirtualKeyCode: 65 })

    await page.press("Enter")
    expectSent(fake, "Input.dispatchKeyEvent", { code: "Enter", key: "Enter", nativeVirtualKeyCode: 13, text: "\r", type: "keyDown", windowsVirtualKeyCode: 13 })

    await page.press("😀")
    expectSent(fake, "Input.dispatchKeyEvent", { key: "😀", text: "😀", type: "keyDown" })
  })

  it("invalidates the page after a partial key dispatch", async () => {
    let keyEvents = 0
    const { page } = await openAnswering(async (method) => {
      if (method === "Input.dispatchKeyEvent" && ++keyEvents === 2) throw new Error("key release failed")
      return {}
    })

    await expect(page.press("Enter")).rejects.toThrow("key release failed")
    await expect(page.locator("main").count()).rejects.toThrow("key release failed")
  })

  it("rejects failed page navigations", async () => {
    const { fake, page } = await openAnswering(async (method) => {
      if (method === "Page.navigate") return { errorText: "net::ERR_NAME_NOT_RESOLVED" }
      return {}
    })

    await expectProviderError(page.goto("https://missing.invalid"))
    expectNotSent(fake, "Runtime.evaluate")
  })

  it("applies the viewport and user agent before the page is used", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client, { viewport: { width: 1280, height: 800 }, userAgent: "ScreenshotJob/1.0" })

    expectSent(fake, "Emulation.setDeviceMetricsOverride", { deviceScaleFactor: 1, height: 800, mobile: false, width: 1280 })
    expectSent(fake, "Emulation.setUserAgentOverride", { userAgent: "ScreenshotJob/1.0" })
  })

  it("takes a scaled screenshot of the viewport and returns its bytes", async () => {
    const { fake, page } = await openPage()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Runtime.evaluate") return { result: { value: { fullHeight: 2400, fullWidth: 1280, height: 800, width: 1280, x: 0, y: 100 } } }
      if (method === "Page.captureScreenshot") return { data: btoa("\xFF\xD8\xFF") }
      return {}
    })

    await expect(page.screenshot({ type: "jpeg", quality: 60, scale: 0.5 })).resolves.toEqual(new Uint8Array([0xFF, 0xD8, 0xFF]))
    expectSent(fake, "Page.captureScreenshot", {
      captureBeyondViewport: false,
      clip: { height: 800, scale: 0.5, width: 1280, x: 0, y: 100 },
      format: "jpeg",
      quality: 60,
    })
  })

  it.each([
    { scale: undefined, width: 1265, height: 2500, expectedWidth: 1280, expectedHeight: 2500 },
    { scale: 0.5, width: 1265, height: 2500, expectedWidth: 1280, expectedHeight: 2500 },
    { scale: 0.5, width: 1600, height: 785, expectedWidth: 1600, expectedHeight: 800 },
  ])("keeps full-page bounds at least as large as the viewport ($width × $height at $scale)", async ({ scale, width, height, expectedWidth, expectedHeight }) => {
    const { fake, page } = await openPage()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Page.getLayoutMetrics") return { cssContentSize: { height, width, x: 0, y: 0 } }
      if (method === "Runtime.evaluate") return { result: { value: { width: 1280, height: 800, x: 0, y: 100 } } }
      return { data: "" }
    })

    await page.screenshot({ fullPage: true, ...(scale === undefined ? {} : { scale }) })
    expectSent(fake, "Page.captureScreenshot", {
      captureBeyondViewport: true,
      clip: { height: expectedHeight, scale: scale ?? 1, width: expectedWidth, x: 0, y: 0 },
      format: "png",
    })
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
    expectNotSent(fake, "Page.captureScreenshot")

    fake.send.mockResolvedValue({ data: "AQ==" })
    await expect(page.screenshot({ type: "jpeg", quality: 1, scale: 1 })).resolves.toEqual(Uint8Array.of(1))
    expectSent(fake, "Page.captureScreenshot", { captureBeyondViewport: false, format: "jpeg", quality: 1 })
  })

  it("applies a Kitesurf viewport that the engine keeps until the first navigation", async () => {
    const fake = fakeClient("kitesurf")
    let requested = { width: 1280, height: 720 }
    let applied = { width: 1280, height: 720 }
    answerPageTarget(fake, async (method, params) => {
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
    expectSent(fake, "Emulation.setDeviceMetricsOverride", { deviceScaleFactor: 1, height: 800, mobile: false, width: 1280 })
    expectNotSent(fake, "Runtime.evaluate")

    const navigation = page.goto("https://example.com/")
    await vi.waitFor(() => expectSent(fake, "Page.navigate", expect.anything()))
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
    expectSent(fake, "Emulation.setDeviceMetricsOverride", { deviceScaleFactor: 1, mobile: false, ...viewport })
  })

  it("names a Kitesurf page crash instead of a dead session", async () => {
    const fake = fakeClient("kitesurf")
    const dead = "session is dead (page engine crashed (Maximum call stack size exceeded))"
    mockSendOverride(fake, async (method, params, fallback) => {
      if (method === "Runtime.evaluate") return { exceptionDetails: { exception: { description: `PageScript.evaluate: ${dead}` }, text: "Uncaught" } }
      if (method === "Page.captureScreenshot") throw new Error(`Page.captureScreenshot failed: getRenderPort failed: PageScript ${dead}`)
      return await fallback(method, params)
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
    mockSendOverride(fake, async (method, params, fallback) => {
      if (method === "Runtime.evaluate") return params?.expression === "document.title"
        ? { result: { value: "Still alive" } }
        : { exceptionDetails: { exception: { description: "Error: session is dead (application ended)\n    at <anonymous>:1:1" }, text: "Uncaught" } }
      return await fallback(method, params)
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
    mockSendOverride(fake, async (command, params, fallback) => command === method ? result() : await fallback(command, params))

    const { page } = await attachCDPPage(fake.client)
    const failure = await step(page).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: "BROWSER_PAGE_CRASHED", message: expect.stringContaining(deadSessionReason) })
    await expect(page.title()).rejects.toBe(failure)
  })

  it("stops a page step when the page target crashes", async () => {
    const { fake, page } = await openPage("kitesurf")

    const navigation = expect(page.goto("https://example.com")).rejects.toMatchObject({
      code: "BROWSER_PAGE_CRASHED",
      message: expect.stringContaining("Kitesurf stopped the page, so"),
    })
    await vi.waitFor(() => expectSent(fake, "Page.navigate", { url: "https://example.com" }))
    fake.emit("Inspector.targetCrashed", {})

    await navigation
    await expect(page.evaluate(() => 1)).rejects.toMatchObject({ code: "BROWSER_PAGE_CRASHED" })
  })

  it("accepts a viewport over the Kitesurf limits on Chromium", async () => {
    const fake = fakeClient()
    await attachCDPPage(fake.client, { viewport: { width: 3000, height: 1000 } })
    expectSent(fake, "Emulation.setDeviceMetricsOverride", { deviceScaleFactor: 1, height: 1000, mobile: false, width: 3000 })
  })

  it.each([
    [{ type: "gif" }, "`type` must be"],
    [{ quality: 80 }, "`quality` applies only to JPEG and WebP images."],
    [{ type: "jpeg", quality: 101 }, "`quality` must be an integer from 0 to 100."],
    [{ scale: 0 }, "`scale` must be a number greater than 0."],
  ])("rejects screenshot options %j", async (options, reason) => {
    const { fake, page } = await openPage()

    await expect(page.screenshot(options as Parameters<typeof page.screenshot>[0])).rejects.toMatchObject({
      code: "BROWSER_SCREENSHOT_OPTIONS_INVALID",
      message: expect.stringContaining(reason),
    })
    expectNotSent(fake, "Page.captureScreenshot")
  })

  it("sends init scripts, cookies and evaluated functions with JSON arguments", async () => {
    const { fake, page } = await openPage()

    await page.addInitScript((consent: { analytics: boolean }) => consent.analytics, { analytics: false })
    await page.setCookies([{ name: "consent", value: "yes", domain: "example.com" }])
    await page.evaluate((count: number) => count + 1, 1)

    expectSent(fake, "Page.addScriptToEvaluateOnNewDocument", { source: expect.stringMatching(/\(\{"analytics":false\}\)$/) })
    expectSent(fake, "Network.setCookies", { cookies: [{ name: "consent", value: "yes", domain: "example.com" }] })
    expectSent(fake, "Runtime.evaluate", expect.objectContaining({ awaitPromise: true, expression: expect.stringMatching(/\(1\)$/) }))
  })

  it("serializes method references without changing async arrow functions", async () => {
    const { fake, page } = await openPage()
    const scripts = {
      add(value: number) { return value + 1 },
      async double(value: number) { return value * 2 },
    }
    const async = async (value: number) => value * 3
    await page.addInitScript(scripts.add, 10)
    await page.evaluate(scripts.double, 10)
    await page.evaluate(async, 10)

    const init = fake.send.mock.calls.find(([method]) => method === "Page.addScriptToEvaluateOnNewDocument")
    const evaluations = evaluateCalls(fake)
    expect(runInNewContext(init?.[1]?.source ?? "")).toBe(11)
    await expect(runInNewContext(evaluations[0]?.[1]?.expression ?? "")).resolves.toBe(20)
    await expect(runInNewContext(evaluations[1]?.[1]?.expression ?? "")).resolves.toBe(30)
  })

  it("serializes quoted and numeric shorthand methods alongside identifier methods and arrow functions", async () => {
    const { fake, page } = await openPage()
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

    const expressions = evaluateCalls(fake).map(([, params]) => params?.expression ?? "")

    expect(runInNewContext(expressions[0]!)).toBe(11)
    await expect(runInNewContext(expressions[1]!)).resolves.toBe(12)
    expect(runInNewContext(expressions[2]!)).toBe(13)
    await expect(runInNewContext(expressions[3]!)).resolves.toBe(14)
    expect(runInNewContext(expressions[4]!)).toBe(15)
    expect(runInNewContext(expressions[5]!)).toBe(16)
  })

  it("keeps the shorthand method receiver for evaluation and init scripts", async () => {
    const { fake, page } = await openPage()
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
    const { fake, page } = await openPage()
    const script = runInNewContext(`({${source}})[${key}]`) as (value: number) => number | Promise<number>

    await page.evaluate(script, 10)

    const evaluation = fake.send.mock.calls.find(([method]) => method === "Runtime.evaluate")
    expect(await runInNewContext(evaluation?.[1]?.expression ?? "")).toBe(11)
  })

  it("pipelines post-attach setup commands in one concurrent wave", async () => {
    const deferred = new Map<string, { resolve: (value: unknown) => void }>()
    const inFlight: string[] = []
    const fake = fakeClient()
    fake.send.mockImplementation((method: string, _params?: SendParams, sessionId?: string) => {
      if (method === "Target.getTargets") return Promise.resolve({ targetInfos: [{ targetId: "page", type: "page" }] })
      if (method === "Target.attachToTarget") return Promise.resolve({ sessionId: "page-session" })
      const key = `${method}:${sessionId ?? "browser"}`
      inFlight.push(key)
      return new Promise((resolve) => {
        deferred.set(key, { resolve })
      })
    })

    const attaching = attachCDPPage(fake.client, {
      network: "public",
      userAgent: "Pipelined/1.0",
      viewport: { height: 800, width: 1280 },
    })

    await vi.waitFor(() => expect(inFlight).toHaveLength(8))
    expect(inFlight).toEqual([
      "Page.enable:page-session",
      "Page.setLifecycleEventsEnabled:page-session",
      "Page.getFrameTree:page-session",
      "Emulation.setDeviceMetricsOverride:page-session",
      "Emulation.setUserAgentOverride:page-session",
      "Fetch.enable:page-session",
      "Target.setAutoAttach:page-session",
      "Target.setAutoAttach:browser",
    ])

    for (const [key, entry] of deferred) {
      entry.resolve(key === "Page.getFrameTree:page-session" ? { frameTree: { frame: { id: "main-frame" } } } : {})
    }
    await attaching
  })

  it("clears the setup timeout cleanly if a pipelined setup command fails", async () => {
    vi.useFakeTimers()
    const fake = fakeClient()
    fake.send.mockImplementation(async (method: string) => {
      if (method === "Target.getTargets") return { targetInfos: [{ targetId: "page", type: "page" }] }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      if (method === "Page.enable") throw browserProviderError("cdp", "Page.enable failed")
      return await new Promise(() => {})
    })

    await expect(attachCDPPage(fake.client, { viewport: { height: 800, width: 1280 } })).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
      details: { operation: "Page.enable failed" },
    })
    expect(vi.getTimerCount()).toBe(0)
  })

  it("waits for Page.lifecycleEvent load after one document.readyState check without polling", async () => {
    const { fake, page } = await openAnswering(async (method, params) => {
      if (method === "Runtime.evaluate" && params?.expression === "document.readyState") {
        return { result: { value: "loading" } }
      }
      return {}
    })
    fake.send.mockClear()

    let done = false
    const waiting = page.waitForLoad({ timeout: "5s" }).then(() => { done = true })
    await vi.waitFor(() => expect(fake.listenerCount("Page.lifecycleEvent")).toBe(1))
    expect(evaluateCalls(fake)).toHaveLength(1)

    fake.emit("Page.lifecycleEvent", { frameId: "subframe", name: "load" })
    await Promise.resolve()
    expect(done).toBe(false)

    fake.emit("Page.lifecycleEvent", { frameId: "main-frame", name: "load" })
    await waiting
    expect(done).toBe(true)
    expect(evaluateCalls(fake)).toHaveLength(1)
    expect(fake.listenerCount("Page.lifecycleEvent")).toBe(0)
  })

  it("renders deeply nested inline markdown in linear time", () => {
    const Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 }
    const textNode = (textContent: string) => ({ nodeType: 3, textContent, childNodes: [] })
    const el = (tagName: string, children: Array<{ nodeType: number, textContent: string }>) => ({
      nodeType: 1,
      tagName,
      childNodes: children,
      children: children.filter(child => child.nodeType === 1),
      textContent: children.map(child => child.textContent).join(""),
      querySelectorAll: () => [],
    })
    let node: { nodeType: number, textContent: string } = textNode("deep")
    for (let depth = 0; depth < 24; depth++) node = el(depth % 2 === 0 ? "B" : "EM", [node])
    const document = { body: el("BODY", [el("P", [node])]) }

    const started = performance.now()
    const output = runInNewContext(markdownExpression, { Node, document }) as string
    expect(performance.now() - started).toBeLessThan(200)
    expect(output).toContain("deep")
    expect(output.startsWith("_**_**")).toBe(true)
  })
})

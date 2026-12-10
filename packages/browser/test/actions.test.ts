import { toResponse } from "@vite-hub/runtime"
import { afterEach, describe, expect, it, vi } from "vitest"

import { browserHandle, readBrowserContent } from "../src/actions.ts"
import { isBrowserAvailable } from "../src/availability.ts"

import type { BrowserAvailability } from "../src/types.ts"

const runtimeConfig = vi.hoisted(() => ({ binding: "BROWSER", driver: "cloudflare" as string | undefined, host: "cloudflare" }))
const availability = vi.hoisted(() => ({ current: { available: true } as BrowserAvailability }))
vi.mock("#vitehub/browser/runtime", async () => ({ default: runtimeConfig, loadCloudflarePlaywright: undefined, loadHostDriver: async () => (await import("../src/internal/host-driver.ts")).hostBrowserDriver }))
vi.mock("#vitehub/browser/availability", () => ({
  get default() {
    return availability.current
  },
}))

const runtime = globalThis as typeof globalThis & { __env__?: Record<string, unknown> }

afterEach(() => {
  vi.unstubAllEnvs()
  delete runtime.__env__
  runtimeConfig.driver = "cloudflare"
  availability.current = { available: true }
})

describe("Browser Run actions", () => {
  it.each(["local", "cdp"])("refuses json on the %s driver with its capabilities", async (driver) => {
    runtimeConfig.driver = driver
    const [error, data] = await browserHandle.json({ prompt: "Read the title", url: "https://example.com" })
    expect(data).toBeUndefined()
    expect(error).toMatchObject({
      code: "BROWSER_OPERATION_UNSUPPORTED",
      data: { driver, operation: "actions", reason: expect.stringContaining("Browser Run") },
      status: 501,
    })
    expect(browserHandle.capabilities.actions).toEqual(["accessibilityTree", "content", "links", "markdown", "pdf", "scrape", "screenshot", "snapshot"])
  })

  it("reports the CDP capabilities when BROWSER_CDP_URL replaces the local driver", () => {
    runtimeConfig.driver = "local"
    expect(browserHandle.capabilities.liveHandoff).toBe(true)
    vi.stubEnv("BROWSER_CDP_URL", "ws://127.0.0.1:9222")
    expect(browserHandle.capabilities.liveHandoff).toBe(false)
    expect(browserHandle.capabilities.publicNetwork).toEqual(["requests"])
    vi.stubEnv("BROWSER_CDP_EGRESS", "vitehub-sidecar")
    expect(browserHandle.capabilities.publicNetwork).toEqual(["connections"])
  })

  it("has the capabilities of the Cloudflare driver on Cloudflare", () => {
    expect(browserHandle.capabilities).toMatchObject({ actions: expect.arrayContaining(["markdown", "pdf"]), liveHandoff: true })
  })

  it.each(["authenticate", "rejectRequestPattern", "gotoOptions"])("rejects the non-portable %s option rather than ignoring it", async (key) => {
    runtimeConfig.driver = "local"
    const [error] = await readBrowserContent({ url: "https://example.com", [key]: {} })
    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN", details: { fix: expect.any(String) } } })
  })

  it.each([
    ["viewport", { width: 800, height: 600, deviceScaleFactor: 2 }],
    ["elements", [{ selector: "h1", timeout: 100 }]],
  ])("rejects a Browser Run key inside the portable %s option", async (key, value) => {
    runtimeConfig.driver = "local"
    const [error] = await browserHandle.scrape({ url: "https://example.com", elements: [{ selector: "h1" }], [key]: value })
    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_QUICK_ACTION_REQUIRES_BROWSER_RUN" } })
  })

  it("keeps actionable setup diagnostics in action errors", async () => {
    vi.stubEnv("BROWSER_CDP_URL", "")
    runtimeConfig.driver = "cdp"
    const [screenshotError, screenshot] = await browserHandle.screenshot("https://example.com")
    expect(screenshot).toBeUndefined()
    expect(screenshotError).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_CDP_URL_REQUIRED" } })
    const [contentError] = await browserHandle.content("https://example.com")
    expect(contentError).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_CDP_URL_REQUIRED", details: { fix: expect.stringContaining("BROWSER_CDP_URL") } } })
    const [error] = await readBrowserContent("https://example.com")
    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_CDP_URL_REQUIRED" } })
  })
  it("rejects actions when Browser is not configured", async () => {
    runtimeConfig.driver = undefined
    const [error, html] = await browserHandle.content("https://example.com")
    expect(html).toBeUndefined()
    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_UNAVAILABLE" } })
  })

  it("names the preset and the fix when the build does not enable Browser", async () => {
    availability.current = {
      available: false,
      host: "netlify",
      reason: "Netlify has no built-in Browser Provider.",
      fix: "Deploy with the Cloudflare, Node, or Vercel host and set `browser: true` in vitehub().",
    }
    expect(isBrowserAvailable()).toBe(false)
    expect(browserHandle.capabilities).toMatchObject({ actions: [], liveHandoff: false })

    const [error] = await browserHandle.pdf("https://example.com")
    expect(error).toMatchObject({
      code: "BROWSER_CONTENT_FAILED",
      cause: {
        code: "BROWSER_UNAVAILABLE",
        message: "[vitehub:browser] Browser is not available on the netlify host. Netlify has no built-in Browser Provider. Deploy with the Cloudflare, Node, or Vercel host and set `browser: true` in vitehub().",
        details: {
          fix: "Deploy with the Cloudflare, Node, or Vercel host and set `browser: true` in vitehub().",
          host: "netlify",
          reason: "Netlify has no built-in Browser Provider.",
        },
      },
    })
  })

  it("runs Cloudflare Browser quick actions through the configured binding", async () => {
    const quickAction = vi.fn(async () => new Response("<html><title>ok</title></html>"))
    const binding = { quickAction }
    runtime.__env__ = { BROWSER: binding }

    const content = await readBrowserContent("https://example.com")
    expect(content).toEqual([undefined, "<html><title>ok</title></html>"])
    expect(quickAction).toHaveBeenCalledWith("content", { url: "https://example.com" })
  })

  it("returns the HTML of a Browser Run JSON result", async () => {
    runtime.__env__ = { BROWSER: { quickAction: async () => Response.json({ success: true, result: "<html><title>ok</title></html>", meta: { status: 200 } }) } }

    await expect(readBrowserContent("https://example.com")).resolves.toEqual([undefined, "<html><title>ok</title></html>"])
  })

  it("reads a page as Markdown with the markdown quick action", async () => {
    const quickAction = vi.fn(async () => Response.json({ success: true, result: "# Example Domain\n\nThis domain is for examples." }))
    runtime.__env__ = { BROWSER: { quickAction } }

    await expect(readBrowserContent("https://example.com", { format: "markdown" })).resolves.toEqual([undefined, "# Example Domain\n\nThis domain is for examples."])
    expect(quickAction).toHaveBeenCalledWith("markdown", { url: "https://example.com" })
  })

  it("keeps Browser Run diagnostics out of public errors", async () => {
    const url = "https://example.invalid?token=synthetic-secret"
    const diagnostics = { success: false, errors: [{ code: 5005, message: "DNS resolution failed", detail: `net::ERR_NAME_NOT_RESOLVED at ${url}` }] }
    const quickAction = vi.fn(async () => Response.json(diagnostics, { status: 422 }))
    runtime.__env__ = { BROWSER: { quickAction } }

    const [error] = await readBrowserContent(url)
    const response = toResponse(error)
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain("synthetic-secret")
    expect(JSON.stringify(error)).not.toContain("synthetic-secret")
    expect(error).toMatchObject({
      code: "BROWSER_CONTENT_FAILED",
      message: "The Browser content request failed with status 422.",
      cause: diagnostics,
    })
    expect(quickAction).toHaveBeenCalledOnce()
  })

  it.each(["binding", "body"])("keeps %s exceptions out of public errors", async (stage) => {
    const original = new Error("Failed to load https://example.invalid?token=synthetic-secret")
    runtime.__env__ = { BROWSER: { quickAction: async () => {
      if (stage === "binding") throw original
      return new Response(new ReadableStream({ start: controller => controller.error(original) }), { status: 422, headers: { "content-type": "application/json" } })
    } } }

    const [error] = await readBrowserContent("https://example.invalid")
    expect(await toResponse(error).text()).not.toContain("synthetic-secret")
    expect(JSON.stringify(error)).not.toContain("synthetic-secret")
    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { message: original.message, cause: original } })
  })

  it("keeps the error of a request that did not reach Browser Run", async () => {
    const [missing] = await readBrowserContent("https://example.com")
    expect(missing).toMatchObject({
      code: "BROWSER_CONTENT_FAILED",
      message: "The Browser content request failed.",
      cause: {
        code: "BROWSER_BINDING_MISSING",
        message: "This runtime has no Browser Run binding named \"BROWSER\".",
        details: { fix: expect.stringContaining("`wrangler dev`") },
      },
    })

    availability.current = { available: false, host: "node", reason: "Node has no Browser Provider.", fix: "Use the Cloudflare host." }
    const [unavailable] = await readBrowserContent("https://example.com")
    expect(unavailable).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_UNAVAILABLE", details: { host: "node" } } })
  })

  it("does not resolve an inherited Browser binding", async () => {
    const quickAction = vi.fn(async () => new Response("unexpected"))
    runtime.__env__ = Object.create({ BROWSER: { quickAction } })

    const [error] = await browserHandle.content("https://example.com")

    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_BINDING_MISSING" } })
    expect(quickAction).not.toHaveBeenCalled()
  })

  it("does not recurse forever while inspecting cyclic action input", async () => {
    const input: Record<string, unknown> = { url: "https://example.com" }
    input.options = input
    const quickAction = vi.fn(async () => new Response("complete"))
    runtime.__env__ = { BROWSER: { quickAction } }

    await expect(browserHandle.content(input)).resolves.toEqual([undefined, "complete"])
    expect(quickAction).toHaveBeenCalledWith("content", input)
  })

  it.each(["screenshot", "pdf"] as const)("returns the bytes of the %s action", async (action) => {
    const quickAction = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }))
    runtime.__env__ = { BROWSER: { quickAction } }

    const [error, bytes] = await browserHandle[action]({ url: "https://example.com" })
    expect(error).toBeUndefined()
    expect(bytes).toEqual(new Uint8Array([1, 2, 3]))
    expect(quickAction).toHaveBeenCalledWith(action, { url: "https://example.com" })
  })

  it("decodes a base64 screenshot to image bytes", async () => {
    const quickAction = vi.fn(async () => new Response("data:image/png;base64,AQID", { headers: { "content-type": "text/plain" } }))
    runtime.__env__ = { BROWSER: { quickAction } }
    const input = { url: "https://example.com", screenshotOptions: { encoding: "base64" } }

    const [error, bytes] = await browserHandle.screenshot(input)
    expect(error).toBeUndefined()
    expect(bytes).toEqual(new Uint8Array([1, 2, 3]))
    expect(quickAction).toHaveBeenCalledWith("screenshot", input)
  })

  it("returns an error tuple when the encoded screenshot cannot be decoded", async () => {
    runtime.__env__ = { BROWSER: { quickAction: async () => new Response("data:image/png;base64,!") } }
    const input = { url: "https://example.com", screenshotOptions: { encoding: "base64" } }

    await expect(browserHandle.screenshot(input)).resolves.toEqual([
      expect.objectContaining({ code: "BROWSER_CONTENT_FAILED", cause: expect.objectContaining({ name: "InvalidCharacterError" }) }),
      undefined,
    ])
  })

  it("returns the result of a JSON action as data", async () => {
    const quickAction = vi.fn(async () => Response.json({ success: true, result: ["https://example.com/a", "https://example.com/b"] }))
    runtime.__env__ = { BROWSER: { quickAction } }

    await expect(browserHandle.links("https://example.com")).resolves.toEqual([undefined, ["https://example.com/a", "https://example.com/b"]])
    expect(quickAction).toHaveBeenCalledWith("links", { url: "https://example.com" })
  })

  it("returns the root node of the Browser Run accessibility tree, or null when no node matches", async () => {
    const node = { role: "RootWebArea", name: "Example", children: [{ role: "heading", name: "Hello" }] }
    runtime.__env__ = { BROWSER: { quickAction: async () => Response.json({ success: true, result: { accessibilityTree: node } }) } }
    await expect(browserHandle.accessibilityTree("https://example.com")).resolves.toEqual([undefined, node])

    runtime.__env__ = { BROWSER: { quickAction: async () => Response.json({ success: true, result: { accessibilityTree: null } }) } }
    await expect(browserHandle.accessibilityTree({ url: "https://example.com", root: "#missing" })).resolves.toEqual([undefined, null])
  })

  it("returns an error when a snapshot misses the content or the screenshot", async () => {
    const result = { content: "<html></html>", markdown: "# Hi" }
    runtime.__env__ = { BROWSER: { quickAction: async () => Response.json({ success: true, result }) } }
    const [error, snapshot] = await browserHandle.snapshot({ url: "https://example.com", formats: ["content", "markdown"] })
    expect(snapshot).toBeUndefined()
    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: result })
  })

  it("returns a failed JSON body of a binary action as an error", async () => {
    const body = { success: false, errors: [{ code: 5005, message: "DNS resolution failed" }] }
    runtime.__env__ = { BROWSER: { quickAction: async () => Response.json(body, { status: 422 }) } }

    const [error, bytes] = await browserHandle.screenshot("https://example.com")
    expect(bytes).toBeUndefined()
    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", status: 502, message: "The Browser screenshot request failed with status 422.", cause: body })
  })

  it("reports non-ok quick action responses as Browser errors", async () => {
    const binding = { quickAction: vi.fn(async () => new Response("nope", { status: 500 })) }
    runtime.__env__ = { BROWSER: binding }

    const [error] = await readBrowserContent("https://example.com")
    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", status: 502 })
  })

  it("cancels non-ok quick action response bodies", async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({ cancel, start() {} }), { status: 500 })
    runtime.__env__ = { BROWSER: { quickAction: vi.fn(async () => response) } }

    const [error] = await readBrowserContent("https://example.com")
    expect(error).toMatchObject({
      code: "BROWSER_CONTENT_FAILED",
      fix: expect.stringContaining("`error.cause`"),
      message: "The Browser content request failed with status 500.",
    })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it.each([false, true])("clears the action timer after a provider result, rejected: %s", async (reject) => {
    vi.useFakeTimers()
    try {
      runtime.__env__ = { BROWSER: { quickAction: async () => {
        if (reject) throw new Error("provider failed")
        return new Response("complete")
      } } }

      const [error] = await browserHandle.content("https://example.com")

      expect(error?.code).toBe(reject ? "BROWSER_CONTENT_FAILED" : undefined)
      expect(vi.getTimerCount()).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds stalled Browser Run actions", async () => {
    vi.useFakeTimers()
    try {
      runtime.__env__ = { BROWSER: { quickAction: async () => await new Promise(() => {}) } }

      const action = browserHandle.content("https://example.com")
      await vi.advanceTimersByTimeAsync(30_000)

      await expect(action).resolves.toMatchObject([{ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_PROVIDER_ERROR" } }, undefined])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.each(["complete", "reject", "stall"])("cancels late action responses when cleanup will %s", async (cleanup) => {
    vi.useFakeTimers()
    try {
      const cancel = vi.fn(() => {
        if (cleanup === "reject") return Promise.reject(new Error("cancel failed"))
        if (cleanup === "stall") return new Promise<void>(() => {})
      })
      const response = new Response(new ReadableStream({ cancel }))
      let resolveResponse!: (response: Response) => void
      const provider = new Promise<Response>((resolve) => { resolveResponse = resolve })
      runtime.__env__ = { BROWSER: { quickAction: () => provider } }

      const action = browserHandle.content("https://example.com")
      await vi.advanceTimersByTimeAsync(30_000)
      await expect(action).resolves.toMatchObject([{ code: "BROWSER_CONTENT_FAILED" }, undefined])
      expect(cancel).not.toHaveBeenCalled()

      resolveResponse(response)
      await vi.advanceTimersByTimeAsync(0)

      expect(cancel).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds stalled Browser Run response bodies", async () => {
    vi.useFakeTimers()
    try {
      const cancel = vi.fn()
      const response = new Response(new ReadableStream({ cancel, start() {} }))
      runtime.__env__ = { BROWSER: { quickAction: async () => response } }

      const content = readBrowserContent("https://example.com")
      await vi.advanceTimersByTimeAsync(30_000)

      expect((await content)[0]).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_PROVIDER_ERROR" } })
      expect(cancel).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("does not wait for or leak rejecting response cancellation", async () => {
    vi.useFakeTimers()
    try {
      const cancel = vi.fn(async () => {
        throw new Error("cancel failed")
      })
      const response = new Response(new ReadableStream({
        cancel,
        start() {},
      }))
      runtime.__env__ = { BROWSER: { quickAction: async () => response } }

      const content = readBrowserContent("https://example.com")
      await vi.advanceTimersByTimeAsync(30_000)

      expect((await content)[0]).toMatchObject({ code: "BROWSER_CONTENT_FAILED" })
      expect(cancel).toHaveBeenCalledOnce()
      await vi.runAllTimersAsync()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("does not wait for hanging response cancellation", async () => {
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const response = new Response(new ReadableStream({ cancel, start() {} }), { status: 500 })
    runtime.__env__ = { BROWSER: { quickAction: async () => response } }

    expect((await readBrowserContent("https://example.com"))[0]?.message).toBe("The Browser content request failed with status 500.")
    expect(cancel).toHaveBeenCalledOnce()
  })

  it("allows provider-supported actions to run longer than the default bound", async () => {
    vi.useFakeTimers()
    try {
      runtime.__env__ = { BROWSER: { quickAction: async () => {
        await new Promise(resolve => setTimeout(resolve, 31_000))
        return new Response("complete")
      } } }

      const action = readBrowserContent({ actionTimeout: 60_000, url: "https://example.com" })
      await vi.advanceTimersByTimeAsync(31_000)

      await expect(action).resolves.toEqual([undefined, "complete"])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("allows cumulative provider navigation and action timeout phases", async () => {
    vi.useFakeTimers()
    try {
      runtime.__env__ = { BROWSER: { quickAction: async () => {
        await new Promise(resolve => setTimeout(resolve, 331_000))
        return new Response("complete")
      } } }

      const action = readBrowserContent({ actionTimeout: 300_000, goToOptions: { timeout: 60_000 }, url: "https://example.com" })
      await vi.advanceTimersByTimeAsync(331_000)

      await expect(action).resolves.toEqual([undefined, "complete"])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("preserves timeout accumulation for shared nested options", async () => {
    vi.useFakeTimers()
    try {
      runtime.__env__ = { BROWSER: { quickAction: async () => {
        await new Promise(resolve => setTimeout(resolve, 45_000))
        return new Response("complete")
      } } }
      const shared = { timeout: 20_000 }

      const action = readBrowserContent({ firstOptions: shared, secondOptions: shared, url: "https://example.com" })
      await vi.advanceTimersByTimeAsync(45_000)

      await expect(action).resolves.toEqual([undefined, "complete"])
    }
    finally {
      vi.useRealTimers()
    }
  })
})

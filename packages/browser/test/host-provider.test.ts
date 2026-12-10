import { afterEach, describe, expect, it, vi } from "vitest"

import { isBrowserAvailable } from "../src/availability.ts"
import { defineBrowser, executeBrowserDefinition, useBrowser } from "../src/runtime.ts"

import type { BrowserController } from "../src/types.ts"
import type { CDPClient } from "../src/controllers/cdp.ts"
import type { PlaywrightBrowserConnection } from "../src/internal/connections.ts"

const runtimeConfig = vi.hoisted(() => ({ binding: "BROWSER", driver: "local" as string | undefined, host: "node" as string | undefined, getWorkerEnv: vi.fn<() => Record<string, unknown> | undefined>() }))
const availability = vi.hoisted(() => ({ available: true }))
const browserRegistry = vi.hoisted(() => Object.create(null) as Record<string, unknown>)
const localBrowser = vi.hoisted(() => vi.fn((options: { executablePath: string }) => ({
  features: { liveHandoff: true },
  isolation: "trusted-host" as const,
  name: "local",
  open: () => ({ close() {}, connection: { endpoint: `ws://local/${options.executablePath}`, kind: "cdp" as const }, id: "local:1" }),
})))
vi.mock("#vitehub/browser/runtime", () => ({ default: runtimeConfig, loadCloudflarePlaywright: undefined, loadHostDriver: async () => (await import("../src/internal/host-driver.ts")).hostBrowserDriver }))
vi.mock("#vitehub/browser/availability", () => ({ default: availability }))
vi.mock("#vitehub/browser/registry", () => ({ default: browserRegistry }))
vi.mock("#vitehub/browser/local", () => ({ localBrowser }))
vi.mock("../src/drivers/cdp.ts", () => ({
  cdpBrowser: ({ url }: { url: string }) => ({
    features: { liveHandoff: false },
    isolation: "provider",
    name: "cdp",
    open: () => ({ close() {}, connection: { endpoint: url, kind: "cdp" }, id: "cdp:1" }),
  }),
}))

const runtime = globalThis as typeof globalThis & { __env__?: Record<string, unknown> }

afterEach(() => {
  delete runtime.__env__
  delete process.env.BROWSER_CDP_URL
  delete process.env.BROWSER_EXECUTABLE_PATH
  vi.unstubAllEnvs()
  runtimeConfig.driver = "local"
  runtimeConfig.host = "node"
  runtimeConfig.getWorkerEnv.mockReset()
  availability.available = true
  localBrowser.mockClear()
  delete browserRegistry.page
  vi.unstubAllGlobals()
})

function connectionOf(): { controller: BrowserController<CDPClient, PlaywrightBrowserConnection>, seen: PlaywrightBrowserConnection[] } {
  const seen: PlaywrightBrowserConnection[] = []
  return {
    seen,
    controller: {
      features: { attachExistingSession: true },
      name: "spy",
      attach: async (connection) => {
        seen.push(connection)
        throw new Error("attached")
      },
    },
  }
}

const openPage = defineBrowser({ run: async (_input, { browser }) => {
  const [error] = await browser.open()
  if (error) throw error
} })

describe("Browser providers per host", () => {
  it("returns BROWSER_UNAVAILABLE on a remote-only host without an endpoint", async () => {
    runtimeConfig.host = "vercel"
    runtimeConfig.driver = "cdp"
    expect(isBrowserAvailable()).toBe(false)
    browserRegistry.page = openPage
    const name: string = "page"
    const [error] = await useBrowser(name).run()
    expect(error).toMatchObject({
      code: "BROWSER_UNAVAILABLE",
      status: 503,
      data: { host: "vercel", reason: expect.stringContaining("BROWSER_CDP_URL"), fix: expect.stringContaining("BROWSER_CDP_URL") },
      cause: { code: "BROWSER_CDP_URL_REQUIRED" },
    })
  })

  it("keeps a failure to reach a configured endpoint as BROWSER_RUN_FAILED", async () => {
    runtimeConfig.host = "vercel"
    runtimeConfig.driver = "cdp"
    process.env.BROWSER_CDP_URL = "ws://127.0.0.1:1"
    browserRegistry.page = defineBrowser({ run: async () => {
      throw new Error("connect failed")
    } })
    const name: string = "page"
    const [error] = await useBrowser(name).run()
    expect(error).toMatchObject({ code: "BROWSER_RUN_FAILED" })
  })

  it("is not available on the Cloudflare host when the Worker has no Browser binding", () => {
    runtimeConfig.host = "cloudflare"
    runtimeConfig.driver = "cloudflare"
    runtime.__env__ = {}
    expect(isBrowserAvailable()).toBe(false)
    runtime.__env__ = { BROWSER: {} }
    expect(isBrowserAvailable()).toBe(true)
  })

  it("does not assume a Worker has a Browser binding before the first request", () => {
    runtimeConfig.host = "cloudflare"
    runtimeConfig.driver = "cloudflare"
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    expect(isBrowserAvailable()).toBe(false)
    runtimeConfig.getWorkerEnv.mockReturnValue({ BROWSER: { fetch: vi.fn() } })
    expect(isBrowserAvailable()).toBe(true)
  })

  it("does not use a CDP URL on the Cloudflare host, where Workers cannot connect to one", () => {
    runtimeConfig.host = "cloudflare"
    runtimeConfig.driver = "cloudflare"
    runtime.__env__ = {}
    process.env.BROWSER_CDP_URL = "wss://browser.example/devtools"
    expect(isBrowserAvailable()).toBe(false)
  })

  it("connects to the remote Chromium of BROWSER_CDP_URL on Node and serverless hosts", async () => {
    for (const host of ["node", "vercel", "netlify", "deno"]) {
      runtimeConfig.host = host
      runtimeConfig.driver = host === "node" ? "local" : "cdp"
      process.env.BROWSER_CDP_URL = `wss://${host}.browser.example/devtools`
      expect(isBrowserAvailable(), host).toBe(true)
      const { controller, seen } = connectionOf()
      await expect(executeBrowserDefinition(openPage, undefined, { controller })).rejects.toMatchObject({ code: "BROWSER_SESSION_FAILED", cause: expect.objectContaining({ message: "attached" }) })
      expect(seen, host).toEqual([{ endpoint: `wss://${host}.browser.example/devtools`, kind: "cdp" }])
    }
  })

  it("starts the local Chromium of BROWSER_EXECUTABLE_PATH on a Node host", async () => {
    process.env.BROWSER_EXECUTABLE_PATH = "/usr/bin/chromium"
    expect(isBrowserAvailable()).toBe(true)
    const { controller, seen } = connectionOf()
    await expect(executeBrowserDefinition(openPage, undefined, { controller })).rejects.toMatchObject({ code: "BROWSER_SESSION_FAILED", cause: expect.objectContaining({ message: "attached" }) })
    expect(localBrowser).toHaveBeenCalledWith({ executablePath: "/usr/bin/chromium", sandbox: true })
    expect(seen).toEqual([{ endpoint: "ws://local//usr/bin/chromium", kind: "cdp" }])
  })

  it("prefers BROWSER_CDP_URL over BROWSER_EXECUTABLE_PATH on Node", async () => {
    process.env.BROWSER_EXECUTABLE_PATH = "/usr/bin/chromium"
    process.env.BROWSER_CDP_URL = "wss://browser.example/devtools"
    const { controller, seen } = connectionOf()
    await expect(executeBrowserDefinition(openPage, undefined, { controller })).rejects.toMatchObject({ code: "BROWSER_SESSION_FAILED", cause: expect.objectContaining({ message: "attached" }) })
    expect(seen).toEqual([{ endpoint: "wss://browser.example/devtools", kind: "cdp" }])
    expect(localBrowser).not.toHaveBeenCalled()
  })

  it("explains that the json action needs Cloudflare Browser Run on a host that uses BROWSER_CDP_URL", async () => {
    process.env.BROWSER_CDP_URL = "wss://browser.example/devtools"
    const [error] = await useBrowser().json({ prompt: "Read the title", url: "https://example.com" })
    expect(error).toMatchObject({ code: "BROWSER_OPERATION_UNSUPPORTED", data: { driver: "cdp", operation: "actions" } })
  })

  it("explains that quick actions need Cloudflare Browser Run on Node without a host preset or provider", async () => {
    runtimeConfig.host = undefined
    runtimeConfig.driver = undefined
    vi.stubEnv("BROWSER_CDP_URL", undefined)
    vi.stubEnv("BROWSER_EXECUTABLE_PATH", undefined)
    const [error] = await useBrowser().content({ url: "https://example.com" })
    expect(error).toMatchObject({ code: "BROWSER_CONTENT_FAILED", cause: { code: "BROWSER_UNAVAILABLE", details: { reason: expect.stringContaining("Cloudflare Browser Run") } } })
  })

  it("is not available in a build that turns Browser off, whatever the Env says", () => {
    availability.available = false
    process.env.BROWSER_CDP_URL = "wss://browser.example/devtools"
    expect(isBrowserAvailable()).toBe(false)
  })
})

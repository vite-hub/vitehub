import { afterEach, describe, expect, it, vi } from "vitest"

import { runBrowserAction } from "../src/actions.ts"
import { isBrowserAvailable } from "../src/availability.ts"
import { defineBrowser, executeBrowserDefinition, runBrowser } from "../src/runtime.ts"

import type { BrowserController } from "../src/types.ts"
import type { CDPClient } from "../src/controllers/cdp.ts"
import type { PlaywrightBrowserConnection } from "../src/internal/connections.ts"

const runtimeConfig = vi.hoisted(() => ({ binding: "BROWSER", driver: "cloudflare" as string | undefined, engine: "kitesurf", host: "node" as string | undefined, getWorkerEnv: vi.fn<() => Record<string, unknown> | undefined>() }))
const availability = vi.hoisted(() => ({ available: true }))
const browserRegistry = vi.hoisted(() => Object.create(null) as Record<string, unknown>)
const localBrowser = vi.hoisted(() => vi.fn((options: { executablePath: string }) => ({
  features: { liveHandoff: true },
  isolation: "trusted-host" as const,
  name: "local",
  open: () => ({ close() {}, connection: { endpoint: `ws://local/${options.executablePath}`, kind: "cdp" as const }, id: "local:1" }),
})))
vi.mock("#vitehub/browser/runtime", () => ({ default: runtimeConfig, loadCloudflarePlaywright: undefined }))
vi.mock("#vitehub/browser/availability", () => ({ default: availability }))
vi.mock("#vitehub/browser/registry", () => ({ default: browserRegistry }))
vi.mock("#vitehub/browser/local", () => ({ localBrowser }))

const runtime = globalThis as typeof globalThis & { __env__?: Record<string, unknown> }

afterEach(() => {
  delete runtime.__env__
  delete process.env.BROWSER_CDP_URL
  delete process.env.BROWSER_EXECUTABLE_PATH
  vi.unstubAllEnvs()
  runtimeConfig.driver = "cloudflare"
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

const openPage = defineBrowser(async (_input, { browser }) => {
  await browser.open()
})

describe("Browser providers per host", () => {
  it("is not available on a Node host without a provider, and names the Env variables", async () => {
    expect(isBrowserAvailable()).toBe(false)
    browserRegistry.page = openPage
    const name: string = "page"
    await expect(runBrowser(name)).rejects.toMatchObject({
      code: "BROWSER_UNAVAILABLE",
      details: { host: "node", fix: expect.stringContaining("BROWSER_CDP_URL") },
    })
  })

  it("is not available on the Cloudflare host when the Worker has no Browser binding", () => {
    runtimeConfig.host = "cloudflare"
    runtime.__env__ = {}
    expect(isBrowserAvailable()).toBe(false)
    runtime.__env__ = { BROWSER: {} }
    expect(isBrowserAvailable()).toBe(true)
  })

  it("does not assume a Worker has a Browser binding before the first request", () => {
    runtimeConfig.host = "cloudflare"
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" })
    expect(isBrowserAvailable()).toBe(false)
    runtimeConfig.getWorkerEnv.mockReturnValue({ BROWSER: { fetch: vi.fn() } })
    expect(isBrowserAvailable()).toBe(true)
  })

  it("does not use a CDP URL on the Cloudflare host, where Workers cannot connect to one", () => {
    runtimeConfig.host = "cloudflare"
    runtime.__env__ = {}
    process.env.BROWSER_CDP_URL = "wss://browser.example/devtools"
    expect(isBrowserAvailable()).toBe(false)
  })

  it("connects to the remote Chromium of BROWSER_CDP_URL on a Node, Docker, or Vercel host", async () => {
    for (const host of ["node", "vercel"]) {
      runtimeConfig.host = host
      process.env.BROWSER_CDP_URL = `wss://${host}.browser.example/devtools`
      expect(isBrowserAvailable(), host).toBe(true)
      const { controller, seen } = connectionOf()
      await expect(executeBrowserDefinition(openPage, undefined, { controller })).rejects.toThrow("attached")
      expect(seen, host).toEqual([{ endpoint: `wss://${host}.browser.example/devtools`, kind: "cdp" }])
    }
  })

  it("starts the local Chromium of BROWSER_EXECUTABLE_PATH on a Node host", async () => {
    process.env.BROWSER_EXECUTABLE_PATH = "/usr/bin/chromium"
    expect(isBrowserAvailable()).toBe(true)
    const { controller, seen } = connectionOf()
    await expect(executeBrowserDefinition(openPage, undefined, { controller })).rejects.toThrow("attached")
    expect(localBrowser).toHaveBeenCalledWith({ executablePath: "/usr/bin/chromium" })
    expect(seen).toEqual([{ endpoint: "ws://local//usr/bin/chromium", kind: "cdp" }])
  })

  it("opens a private page in a remote Chromium and disposes it on disconnect", async () => {
    process.env.BROWSER_CDP_URL = "wss://browser.example/devtools"
    const send = vi.fn(async (method: string, _params?: object) => {
      if (method === "Target.getTargets") return { targetInfos: [{ type: "page", targetId: "existing-page" }] }
      if (method === "Target.createBrowserContext") return { browserContextId: "private-context" }
      if (method === "Target.createTarget") return { targetId: "private-page" }
      if (method === "Target.attachToTarget") return { sessionId: "page-session" }
      return {}
    })
    const release = vi.fn(async () => {})
    const controller: BrowserController<CDPClient, PlaywrightBrowserConnection> = {
      features: { attachExistingSession: true },
      name: "spy",
      attach: async () => ({
        client: {
          on: () => () => {},
          send: async <TResult>(method: string, params?: object) => await send(method, params) as TResult,
        },
        release,
      }),
    }

    await executeBrowserDefinition(openPage, undefined, { controller })

    expect(send).toHaveBeenCalledWith("Target.createBrowserContext", { disposeOnDetach: true })
    expect(send).toHaveBeenCalledWith("Target.createTarget", { url: "about:blank", browserContextId: "private-context" })
    expect(send).toHaveBeenCalledWith("Target.attachToTarget", { flatten: true, targetId: "private-page" })
    expect(release).toHaveBeenCalledOnce()
  })

  it("prefers a Browser binding, then BROWSER_CDP_URL, then BROWSER_EXECUTABLE_PATH", async () => {
    process.env.BROWSER_EXECUTABLE_PATH = "/usr/bin/chromium"
    process.env.BROWSER_CDP_URL = "wss://browser.example/devtools"
    const { controller, seen } = connectionOf()
    await expect(executeBrowserDefinition(openPage, undefined, { controller })).rejects.toThrow("attached")
    expect(seen).toEqual([{ endpoint: "wss://browser.example/devtools", kind: "cdp" }])
    expect(localBrowser).not.toHaveBeenCalled()
  })

  it("explains that quick actions need Cloudflare Browser Run on a host that uses BROWSER_CDP_URL", async () => {
    process.env.BROWSER_CDP_URL = "wss://browser.example/devtools"
    const response = await runBrowserAction("content", { url: "https://example.com" })
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "BROWSER_UNAVAILABLE", details: { host: "node", reason: expect.stringContaining("Cloudflare Browser Run") } },
    })
  })

  it("explains that quick actions need Cloudflare Browser Run on Node without a host preset or provider", async () => {
    runtimeConfig.host = undefined
    vi.stubEnv("BROWSER_CDP_URL", undefined)
    vi.stubEnv("BROWSER_EXECUTABLE_PATH", undefined)
    const response = await runBrowserAction("content", { url: "https://example.com" })
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "BROWSER_UNAVAILABLE", details: { reason: expect.stringContaining("Cloudflare Browser Run") } },
    })
  })

  it("is not available in a build that turns Browser off, whatever the Env says", () => {
    availability.available = false
    process.env.BROWSER_CDP_URL = "wss://browser.example/devtools"
    expect(isBrowserAvailable()).toBe(false)
  })
})

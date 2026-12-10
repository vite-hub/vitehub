import { toResponse } from "@vite-hub/runtime/internal/response"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ok, settledClient } from "./result.ts"
import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import {
  defineBrowser,
  executeBrowserDefinition,
  useBrowser,
} from "../src/runtime.ts"
import { loadCloudflarePlaywright as unconfiguredCloudflarePlaywright } from "../src/internal/runtime/unconfigured.ts"
import { browserTestBackend } from "../src/internal/test-runs.ts"

import type { BrowserClient, BrowserDefinitionBrowser } from "../src/types.ts"

const runtimeConfig = vi.hoisted(() => ({ binding: "BROWSER", driver: "cloudflare" as string | undefined }))
const availability = vi.hoisted(() => ({ available: true, host: "node", reason: "Browser is disabled.", fix: "Enable Browser on Cloudflare." }))
const browserRegistry = vi.hoisted(() => Object.create(null) as Record<string, unknown>)
vi.mock("#vitehub/browser/runtime", () => ({ default: runtimeConfig, loadCloudflarePlaywright: undefined }))
vi.mock("#vitehub/browser/availability", () => ({ default: availability }))
vi.mock("#vitehub/browser/registry", () => ({ default: browserRegistry }))

const runtime = globalThis as typeof globalThis & { __env__?: Record<string, unknown> }

afterEach(() => {
  delete runtime.__env__
  for (const key of Object.keys(browserRegistry)) delete browserRegistry[key]
  Object.setPrototypeOf(browserRegistry, null)
  runtimeConfig.driver = "cloudflare"
  availability.available = true
})

describe("Browser Definitions", () => {
  it("exports the optional driver loader from the unconfigured runtime fallback", () => {
    expect(unconfiguredCloudflarePlaywright).toBeUndefined()
  })

  it("reports an unconfigured runtime before opening a default binding", async () => {
    runtimeConfig.driver = undefined
    const definition = defineBrowser({ run: async (_input, { browser }) => {
      await ok(browser.open())
    } })

    await expect(executeBrowserDefinition(definition, undefined)).rejects.toMatchObject({
      code: "BROWSER_UNAVAILABLE",
    })
  })

  it("returns BROWSER_DEFINITION_NOT_FOUND for an unknown name", async () => {
    const name: string = "missing"
    const [error, data] = await useBrowser(name).run()
    expect(data).toBeUndefined()
    expect(error).toMatchObject({ code: "BROWSER_DEFINITION_NOT_FOUND", status: 404 })
    expect(toResponse(error).status).toBe(404)
  })

  it("returns the handler value as data, and a handler failure as BROWSER_RUN_FAILED", async () => {
    const failure = new Error("page crashed")
    browserRegistry.title = { default: defineBrowser({ run: async (input: { url: string }) => `title of ${input.url}` }) }
    browserRegistry.broken = { default: defineBrowser({ run: async () => { throw failure } }) }

    const title: string = "title"
    const broken: string = "broken"
    expect(await useBrowser(title).run({ url: "https://example.com" })).toEqual([undefined, "title of https://example.com"])
    const [error] = await useBrowser(broken).run()
    expect(error).toMatchObject({ code: "BROWSER_RUN_FAILED", cause: failure })
    expect(toResponse(error).status).toBe(500)
  })

  it("returns BROWSER_UNAVAILABLE in a build without a Browser provider", async () => {
    availability.available = false
    runtimeConfig.driver = undefined

    const name: string = "page"
    const [error, data] = await useBrowser(name).run()
    expect(data).toBeUndefined()
    expect(error).toMatchObject({ code: "BROWSER_UNAVAILABLE", data: { host: "node", fix: availability.fix } })
    expect(toResponse(error).status).toBe(503)
  })

  it("returns BROWSER_UNAVAILABLE when the handler opens a page in a build without a provider", async () => {
    runtimeConfig.driver = undefined
    browserRegistry.page = { default: defineBrowser({ run: async (_input, { browser }) => {
      const [openError] = await browser.open()
      if (openError) throw openError
    } }) }

    const name: string = "page"
    const [error] = await useBrowser(name).run()
    expect(error).toMatchObject({ code: "BROWSER_UNAVAILABLE", status: 503 })
  })

  it("returns BROWSER_RUN_FAILED when a Definition loader rejects", async () => {
    const cause = new Error("module initialization failed")
    browserRegistry.page = async () => { throw cause }

    const name: string = "page"
    const [error, data] = await useBrowser(name).run()
    expect(data).toBeUndefined()
    expect(error).toMatchObject({ code: "BROWSER_RUN_FAILED" })
    expect(error?.cause).toBe(cause)
    expect(toResponse(error).status).toBe(500)
  })

  it("does not treat inherited registry properties as Browser Definitions", async () => {
    Object.setPrototypeOf(browserRegistry, {
      inherited: { default: defineBrowser({ run: () => "unexpected" }) },
    })

    const name: string = "inherited"
    const [error] = await useBrowser(name).run()

    expect(error).toMatchObject({ code: "BROWSER_DEFINITION_NOT_FOUND" })
  })

  it("rejects Browser Definitions whose handler is inherited", async () => {
    browserRegistry.inheritedRun = async () => ({
      default: Object.create({ run: async () => "unexpected" }),
    })

    const name: string = "inheritedRun"

    const [error] = await useBrowser(name).run()
    expect(error).toMatchObject({
      code: "BROWSER_RUN_FAILED",
      cause: { code: "BROWSER_R0009", message: '[vitehub:browser] Browser Definition "inheritedRun" must default-export defineBrowser().' },
    })
  })

  it("rejects Browser Definition loaders that resolve to null", async () => {
    browserRegistry.nullDefinition = async () => null

    const name: string = "nullDefinition"

    const [error] = await useBrowser(name).run()
    expect(error).toMatchObject({
      code: "BROWSER_RUN_FAILED",
      cause: { code: "BROWSER_R0009", message: '[vitehub:browser] Browser Definition "nullDefinition" must default-export defineBrowser().' },
    })
  })

  it("lets definitions use rendered content", async () => {
    const quickAction = vi.fn(async () => new Response(
      "<html><meta property=\"og:image\" content=\"https://example.com/card.png\"></html>",
    ))
    runtime.__env__ = { BROWSER: { quickAction } }
    const definition = defineBrowser({ run: async (input: { url: string }, { browser }) => {
      return await ok(browser.content(input.url))
    } })

    await expect(executeBrowserDefinition(definition, { url: "https://example.com" })).resolves.toContain("card.png")

    expect(quickAction).toHaveBeenCalledWith("content", { url: "https://example.com" })
  })

  it("lets definitions read a page as Markdown", async () => {
    const quickAction = vi.fn(async () => Response.json({ success: true, result: "# Pricing" }))
    runtime.__env__ = { BROWSER: { quickAction } }
    const definition = defineBrowser({ run: async (input: { url: string }, { browser }) => {
      return await ok(browser.content(input.url, { format: "markdown" }))
    } })

    await expect(executeBrowserDefinition(definition, { url: "https://example.com" })).resolves.toBe("# Pricing")
    expect(quickAction).toHaveBeenCalledWith("markdown", { url: "https://example.com" })
  })

  it("has no run method on the Definition browser", async () => {
    const definition = defineBrowser({ run: async (_input, { browser }) => "run" in browser })

    await expect(executeBrowserDefinition(definition, undefined)).resolves.toBe(false)
  })

  it("bounds stalled Browser Definition quick actions", async () => {
    vi.useFakeTimers()
    try {
      runtime.__env__ = { BROWSER: { quickAction: async () => await new Promise(() => {}) } }
      const definition = defineBrowser({ run: async (input: { url: string }, { browser }) => {
        return await ok(browser.content(input.url))
      } })

      const invocation = executeBrowserDefinition(definition, { url: "https://example.com" })
      const result = expect(invocation).rejects.toMatchObject({
        code: "BROWSER_CONTENT_FAILED",
        cause: {
          code: "BROWSER_PROVIDER_ERROR",
          message: expect.stringContaining("cloudflare could not run content quick action"),
        },
      })
      await vi.advanceTimersByTimeAsync(30_000)

      await result
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("closes definition-owned page sessions", async () => {
    const release = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const client = {
      open: vi.fn(async () => ({
        id: "browser-1",
        attach: vi.fn(async () => ({
          client: {
            on: vi.fn(() => () => {}),
            send: vi.fn(async (method: string) => method === "Target.getTargets"
              ? { targetInfos: [{ targetId: "page", type: "page" }] }
              : method === "Target.attachToTarget" ? { sessionId: "page-1" } : {}),
          },
          release,
        })),
        close,
        inspect: vi.fn(() => ({ features: { extensions: false, liveHandoff: false }, id: "browser-1", provider: "test", state: "released" })),
      })),
    } as unknown as BrowserClient
    const definition = defineBrowser({ run: async (_input, { browser }) => {
      await ok(browser.open())
      return "ok"
    } })

    await expect(executeBrowserDefinition(definition, undefined, { client: settledClient(client) })).resolves.toBe("ok")
    expect(release).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it("asks the driver for a browser that fits the Definition viewport", async () => {
    const client = {
      open: vi.fn(async () => ({
        id: "browser-1",
        attach: vi.fn(async () => ({
          client: {
            on: vi.fn(() => () => {}),
            send: vi.fn(async (method: string) => method === "Target.getTargets"
              ? { targetInfos: [{ targetId: "page", type: "page" }] }
              : method === "Target.attachToTarget" ? { sessionId: "page-1" } : {}),
          },
          release: vi.fn(async () => {}),
        })),
        close: vi.fn(async () => {}),
        inspect: vi.fn(() => ({ features: { extensions: false, liveHandoff: false }, id: "browser-1", provider: "test", state: "released" })),
      })),
    } as unknown as BrowserClient
    const definition = defineBrowser({ viewport: { width: 3000, height: 1000 }, run: async (_input, { browser }) => {
      await ok(browser.open({ require: ["scale"] }))
      await ok(browser.open({ viewport: { width: 800, height: 600 } }))
      return "ok"
    } })

    await expect(executeBrowserDefinition(definition, undefined, { client: settledClient(client) })).resolves.toBe("ok")
    expect(client.open).toHaveBeenNthCalledWith(1, { require: ["scale"], viewport: { width: 3000, height: 1000 } })
    expect(client.open).toHaveBeenNthCalledWith(2, { viewport: { width: 800, height: 600 } })
  })

  it("shares concurrent definition-owned page session cleanup", async () => {
    let finishRelease!: () => void
    const release = vi.fn(async () => await new Promise<void>(resolve => {
      finishRelease = resolve
    }))
    const close = vi.fn(async () => {})
    const client = {
      open: vi.fn(async () => ({
        id: "browser-1",
        attach: vi.fn(async () => ({
          client: {
            on: vi.fn(() => () => {}),
            send: vi.fn(async (method: string) => method === "Target.getTargets"
              ? { targetInfos: [{ targetId: "page", type: "page" }] }
              : method === "Target.attachToTarget" ? { sessionId: "page-1" } : {}),
          },
          release,
        })),
        close,
        inspect: vi.fn(),
      })),
    } as unknown as BrowserClient
    const definition = defineBrowser({ run: async (_input, { browser }) => {
      const pageSession = await ok(browser.open())
      const first = pageSession.close()
      const second = pageSession.close()
      expect(release).toHaveBeenCalledOnce()
      expect(close).not.toHaveBeenCalled()
      finishRelease()
      await Promise.all([first, second])
    } })

    await executeBrowserDefinition(definition, undefined, { client: settledClient(client) })
    expect(release).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it("bounds stalled controller release during definition cleanup", async () => {
    vi.useFakeTimers()
    try {
      const close = vi.fn(async () => {})
      const client = {
        open: vi.fn(async () => ({
          id: "browser-1",
          attach: vi.fn(async () => ({
            client: {
              on: vi.fn(() => () => {}),
              send: vi.fn(async (method: string) => method === "Target.getTargets"
                ? { targetInfos: [{ targetId: "page", type: "page" }] }
                : method === "Target.attachToTarget" ? { sessionId: "page-1" } : {}),
            },
            release: vi.fn(async () => await new Promise(() => {})),
          })),
          close,
          inspect: vi.fn(),
        })),
      } as unknown as BrowserClient
      const definition = defineBrowser({ run: async (_input, { browser }) => {
        await ok(browser.open())
      } })

      const invocation = executeBrowserDefinition(definition, undefined, { client: settledClient(client) })
      const result = expect(invocation).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)

      await result
      expect(close).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("names the handler failure when definition cleanup also fails", async () => {
    vi.useFakeTimers()
    try {
      const client = {
        open: vi.fn(async () => ({
          id: "browser-1",
          attach: vi.fn(async () => ({
            client: {
              on: vi.fn(() => () => {}),
              send: vi.fn(async (method: string) => method === "Target.getTargets"
                ? { targetInfos: [{ targetId: "page", type: "page" }] }
                : method === "Target.attachToTarget" ? { sessionId: "page-1" } : {}),
            },
            release: vi.fn(async () => await new Promise(() => {})),
          })),
          close: vi.fn(async () => {}),
          inspect: vi.fn(),
        })),
      } as unknown as BrowserClient
      const definition = defineBrowser({ run: async (_input, { browser }) => {
        await ok(browser.open())
        throw new Error("Kitesurf stopped the page")
      } })

      const invocation = executeBrowserDefinition(definition, undefined, { client: settledClient(client) })
      const result = expect(invocation).rejects.toMatchObject({
        message: "[vitehub:browser] Browser Definition failed and session cleanup also failed. The Definition failed with: Kitesurf stopped the page",
      })
      await vi.advanceTimersByTimeAsync(30_000)

      await result
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds stalled provider closure during definition cleanup", async () => {
    vi.useFakeTimers()
    try {
      const close = vi.fn(async () => await new Promise<void>(() => {}))
      const client = {
        open: vi.fn(async () => ({
          id: "browser-1",
          attach: vi.fn(async () => ({
            client: {
              on: vi.fn(() => () => {}),
              send: vi.fn(async (method: string) => method === "Target.getTargets"
                ? { targetInfos: [{ targetId: "page", type: "page" }] }
                : method === "Target.attachToTarget" ? { sessionId: "page-1" } : {}),
            },
            release: vi.fn(async () => {}),
          })),
          close,
          inspect: vi.fn(),
        })),
      } as unknown as BrowserClient
      const definition = defineBrowser({ run: async (_input, { browser }) => {
        await ok(browser.open())
      } })

      const invocation = executeBrowserDefinition(definition, undefined, { client: settledClient(client) })
      const result = expect(invocation).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
      await vi.advanceTimersByTimeAsync(30_000)

      await result
      expect(close).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds stalled controller attachment and closes the provider session", async () => {
    vi.useFakeTimers()
    try {
      const close = vi.fn(async () => {})
      const client = {
        open: vi.fn(async () => ({
          id: "browser-1",
          attach: vi.fn(async () => await new Promise(() => {})),
          close,
          inspect: vi.fn(() => ({ features: { extensions: false, liveHandoff: false }, id: "browser-1", provider: "test", state: "released" })),
        })),
      } as unknown as BrowserClient
      const definition = defineBrowser({ run: async (_input, { browser }) => {
        await ok(browser.open())
      } })

      const invocation = executeBrowserDefinition(definition, undefined, { client: settledClient(client) })
      const result = expect(invocation).rejects.toMatchObject({
        code: "BROWSER_ATTACH_TIMEOUT",
        message: expect.stringContaining("within 30 seconds"),
        fix: expect.stringContaining("Downloading browser..."),
      })
      await vi.advanceTimersByTimeAsync(30_000)

      await result
      expect(close).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds stalled cleanup after controller attachment times out", async () => {
    vi.useFakeTimers()
    try {
      const client = {
        open: vi.fn(async () => ({
          id: "browser-1",
          attach: vi.fn(async () => await new Promise(() => {})),
          close: vi.fn(async () => await new Promise(() => {})),
          inspect: vi.fn(() => ({ features: { extensions: false, liveHandoff: false }, id: "browser-1", provider: "test", state: "released" })),
        })),
      } as unknown as BrowserClient
      const definition = defineBrowser({ run: async (_input, { browser }) => {
        await ok(browser.open())
      } })

      const invocation = executeBrowserDefinition(definition, undefined, { client: settledClient(client) })
      const result = expect(invocation).rejects.toBeInstanceOf(AggregateError)
      await vi.advanceTimersByTimeAsync(60_000)

      await result
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("continues to provider cleanup when controller release stalls", async () => {
    vi.useFakeTimers()
    try {
      const close = vi.fn(async () => {})
      const client = {
        open: vi.fn(async () => ({
          id: "browser-1",
          attach: vi.fn(async () => ({
            client: { on: vi.fn(() => () => {}), send: vi.fn(async () => ({ targetInfos: [] })) },
            release: vi.fn(async () => await new Promise(() => {})),
          })),
          close,
          inspect: vi.fn(() => ({ features: { extensions: false, liveHandoff: false }, id: "browser-1", provider: "test", state: "released" })),
        })),
      } as unknown as BrowserClient
      const definition = defineBrowser({ run: async (_input, { browser }) => {
        await ok(browser.open())
      } })

      const invocation = executeBrowserDefinition(definition, undefined, { client: settledClient(client) })
      const result = expect(invocation).rejects.toBeInstanceOf(AggregateError)
      await vi.advanceTimersByTimeAsync(30_000)

      await result
      expect(close).toHaveBeenCalledOnce()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("releases the controller before closing a session when page setup fails", async () => {
    const release = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const client = {
      open: vi.fn(async () => ({
        id: "browser-1",
        attach: vi.fn(async () => ({
          client: {
            on: vi.fn(() => () => {}),
            send: vi.fn(async () => ({ targetInfos: [] })),
          },
          release,
        })),
        close,
        inspect: vi.fn(),
      })),
    } as unknown as BrowserClient
    const definition = defineBrowser({ run: async (_input, { browser }) => {
      await ok(browser.open())
    } })

    await expect(executeBrowserDefinition(definition, undefined, { client: settledClient(client) })).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
    })
    expect(release).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(release.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]!)
  })

  it("closes a page session that finishes opening after another open fails", async () => {
    let finishAttach!: () => void
    const attached = new Promise<void>(resolve => {
      finishAttach = resolve
    })
    const release = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const client = {
      open: vi.fn()
        .mockImplementationOnce(async () => ({
          id: "browser-1",
          attach: vi.fn(async () => {
            await attached
            return {
              client: {
                on: vi.fn(() => () => {}),
                send: vi.fn(async (method: string) => method === "Target.getTargets"
                  ? { targetInfos: [{ targetId: "page", type: "page" }] }
                  : method === "Target.attachToTarget" ? { sessionId: "page-1" } : {}),
              },
              release,
            }
          }),
          close,
          inspect: vi.fn(),
        }))
        .mockImplementationOnce(async () => {
          throw new Error("too many browsers")
        }),
    } as unknown as BrowserClient
    const definition = defineBrowser({ run: async (_input, { browser }) => {
      await Promise.all([ok(browser.open()), ok(browser.open())])
    } })

    const invocation = executeBrowserDefinition(definition, undefined, { client: settledClient(client) })
    const settled = invocation.then(() => "resolved", () => "rejected")
    await new Promise(resolve => setTimeout(resolve, 0))
    finishAttach()
    expect(await settled).toBe("rejected")
    await expect(invocation).rejects.toThrow("too many browsers")
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(release).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })

  it("returns the open error while another acquisition is pending, and closes that session when it arrives", async () => {
    let finishAcquire!: () => void
    const acquired = new Promise<void>(resolve => {
      finishAcquire = resolve
    })
    const attach = vi.fn()
    const close = vi.fn(async () => {})
    let laterOpen: Promise<unknown> | undefined
    const client = {
      open: vi.fn()
        .mockImplementationOnce(async () => {
          await acquired
          return { id: "browser-1", attach, close, inspect: vi.fn() }
        })
        .mockImplementationOnce(async () => {
          throw new Error("too many browsers")
        }),
    } as unknown as BrowserClient
    const definition = defineBrowser({ run: async (_input, { browser }) => {
      laterOpen = ok(browser.open()).catch((error: unknown) => error)
      await ok(browser.open())
    } })

    await expect(executeBrowserDefinition(definition, undefined, { client: settledClient(client) })).rejects.toThrow("too many browsers")
    expect(close).not.toHaveBeenCalled()
    finishAcquire()
    await expect(laterOpen).resolves.toMatchObject({ code: "BROWSER_SESSION_STATE" })
    expect(attach).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
  })

  it("closes an ignored late open without an unhandled rejection", async () => {
    let finishAcquire!: () => void
    const acquired = new Promise<void>(resolve => {
      finishAcquire = resolve
    })
    let finishClose!: () => void
    const closed = new Promise<void>(resolve => {
      finishClose = resolve
    })
    const attach = vi.fn()
    const client = {
      async open() {
        await acquired
        return { id: "browser-1", attach, close: async () => finishClose(), inspect: vi.fn() }
      },
    } as unknown as BrowserClient

    await executeBrowserDefinition(defineBrowser({ run: async (_input, { browser }) => {
      void browser.open()
    } }), undefined, { client: settledClient(client) })

    finishAcquire()
    await closed
    await new Promise(resolve => setImmediate(resolve))
    expect(attach).not.toHaveBeenCalled()
  })

  it("rejects an open that starts after the Browser Definition ends", async () => {
    const client = { open: vi.fn() } as unknown as BrowserClient
    let ended: BrowserDefinitionBrowser | undefined
    await executeBrowserDefinition(defineBrowser({ run: async (_input, { browser }) => {
      ended = browser
    } }), undefined, { client: settledClient(client) })

    const [error] = await ended!.open()
    expect(error).toMatchObject({ code: "BROWSER_SESSION_STATE" })
    expect(client.open).not.toHaveBeenCalled()
  })

  it("does not retry session cleanup after a successful handler", async () => {
    const release = vi.fn(async () => {
      throw new Error("release failed")
    })
    const close = vi.fn(async () => {})
    const client = {
      open: vi.fn(async () => ({
        id: "browser-1",
        attach: vi.fn(async () => ({
          client: {
            on: vi.fn(() => () => {}),
            send: vi.fn(async (method: string) => method === "Target.getTargets"
              ? { targetInfos: [{ targetId: "page", type: "page" }] }
              : method === "Target.attachToTarget" ? { sessionId: "page-1" } : {}),
          },
          release,
        })),
        close,
        inspect: vi.fn(),
      })),
    } as unknown as BrowserClient
    const definition = defineBrowser({ run: async (_input, { browser }) => {
      await ok(browser.open())
      return "ok"
    } })

    await expect(executeBrowserDefinition(definition, undefined, { client: settledClient(client) })).rejects.toThrow("release failed")
    expect(release).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  })
})

describe("Browser Definitions in test mode", () => {
  const testModeKey = Symbol.for("vitehub.test")
  const capture: string = "capture"
  const definitionRun = vi.fn()
  let mode: ReturnType<typeof enableViteHubTestMode>

  beforeEach(() => {
    mode = enableViteHubTestMode()
    availability.available = false
    browserRegistry.capture = { default: defineBrowser({ run: definitionRun }) }
  })

  afterEach(async () => {
    await mode.reset()
    Reflect.deleteProperty(globalThis, testModeKey)
    definitionRun.mockClear()
  })

  it("returns the stand-in result, records a copy of the input, and never runs the Definition or checks the host", async () => {
    browserTestBackend(mode).scripts.set("capture", input => ({ seen: input }))
    const input = { url: "https://example.com/" }

    expect(await useBrowser(capture).run(input)).toEqual([undefined, { seen: input }])
    input.url = "https://changed.example/"
    expect(mode.peek("browser")).toMatchObject({ runs: [{ browser: "capture", input: { url: "https://example.com/" } }] })
    expect(definitionRun).not.toHaveBeenCalled()
  })

  it("returns BROWSER_RUN_FAILED with the thrown error as the cause", async () => {
    const failure = new Error("page crashed")
    browserTestBackend(mode).scripts.set("capture", async () => { throw failure })

    const [error, data] = await useBrowser(capture).run({ url: "https://example.com/" })

    expect(data).toBeUndefined()
    expect(error).toMatchObject({ code: "BROWSER_RUN_FAILED", cause: failure })
  })

  it("records a URL by reference without changing the run result", async () => {
    browserRegistry.capture = { default: defineBrowser({ run: (input: URL) => input.href }) }
    const input = new URL("https://example.com/")
    const backend = browserTestBackend(mode)
    const standIn = vi.fn((value: unknown) => value === input ? input.href : undefined)

    const [error, data] = await useBrowser(capture).run(input)
    expect(error).toMatchObject({ code: "BROWSER_UNAVAILABLE" })
    expect(data).toBeUndefined()
    expect(backend.runs[0]?.input).toBe(input)

    backend.scripts.set(capture, standIn)
    expect(await useBrowser(capture).run(input)).toEqual([undefined, input.href])
    expect(standIn.mock.calls[0]?.[0]).toBe(input)
    expect(backend.runs[1]?.input).toBe(input)
  })

  it("returns BROWSER_UNAVAILABLE with the setBrowser() fix when the test set no stand-in, and still records the run", async () => {
    const [error] = await useBrowser(capture).run({ url: "https://example.com/" })

    expect(error).toMatchObject({ code: "BROWSER_UNAVAILABLE", status: 503 })
    expect(error?.fix).toContain(`hub.setBrowser("capture"`)
    expect(browserTestBackend(mode).runs).toHaveLength(1)
  })

  it("keeps the Definition lookup, so a misspelled name is BROWSER_DEFINITION_NOT_FOUND", async () => {
    const name: string = "captrue"
    const [error] = await useBrowser(name).run()

    expect(error).toMatchObject({ code: "BROWSER_DEFINITION_NOT_FOUND" })
    expect(error?.fix).toContain("server/browsers/<name>.ts")
    expect(mode.peek("browser")).toBeUndefined()
  })

  it("runs the stand-in when the registry has no entry, as in a Node test without the ViteHub loader", async () => {
    delete browserRegistry.capture
    browserTestBackend(mode).scripts.set("capture", input => ({ seen: input }))

    expect(await useBrowser(capture).run({ url: "https://example.com/" })).toEqual([undefined, { seen: { url: "https://example.com/" } }])
    expect(browserTestBackend(mode).runs).toEqual([{ browser: "capture", input: { url: "https://example.com/" } }])
  })

  it("names the missing test loader when the registry is empty and the test set no stand-in", async () => {
    delete browserRegistry.capture

    const [error] = await useBrowser(capture).run()

    expect(error).toMatchObject({ code: "BROWSER_DEFINITION_NOT_FOUND", status: 404 })
    expect(error?.fix).toContain("--import vite-hub/test/register")
    expect(error?.fix).toContain(`hub.setBrowser("capture"`)
    expect(mode.peek("browser")).toBeUndefined()
  })

  it("reset() drops the runs and the stand-ins", async () => {
    browserTestBackend(mode).scripts.set("capture", () => "shot")
    await useBrowser(capture).run()

    await mode.reset()

    expect(mode.peek("browser")).toBeUndefined()
    expect((await useBrowser(capture).run())[0]).toMatchObject({ code: "BROWSER_UNAVAILABLE" })
  })
})

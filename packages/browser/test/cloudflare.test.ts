import { describe, expect, it, vi } from "vitest"

import { cloudflareBrowserTerminated } from "../src/internal/connections.ts"
import { cloudflareBrowser } from "../src/drivers/cloudflare.ts"

const chromium = { require: ["liveHandoff"] } as const

describe("cloudflareBrowser", () => {
  it("opens Kitesurf without acquiring a persistent Browser Run session", async () => {
    const binding = { fetch: vi.fn() }
    const driver = {
      acquire: vi.fn(),
      connect: vi.fn(),
    }
    const provider = cloudflareBrowser({ binding, driver })

    expect(provider.features.liveHandoff).toBe(true)
    const session = await provider.open()

    expect(session.connection).toMatchObject({ binding, engine: "kitesurf", kind: "cloudflare-binding" })
    expect(session.connection.sessionId).toBeUndefined()
    expect(session.features?.liveHandoff).toBe(false)
    expect(driver.acquire).not.toHaveBeenCalled()
    await session.close()
  })

  it.each([
    ["an idle timeout", { idleTimeout: "2m" }],
    ["live handoff", { require: ["liveHandoff"] }],
    ["a screenshot scale", { require: ["scale"] }],
    ["a viewport wider than 2560 pixels", { viewport: { width: 3000, height: 1000 } }],
    ["a viewport with more than 2560 x 1440 pixels", { viewport: { width: 2000, height: 2000 } }],
  ] as const)("uses Chromium for %s", async (_name, options) => {
    const binding = { fetch: vi.fn() }
    const driver = { acquire: vi.fn(async () => ({ sessionId: "cf-session" })), connect: vi.fn() }

    const session = await cloudflareBrowser({ binding, driver }).open(options)

    expect(driver.acquire).toHaveBeenCalledOnce()
    expect(session.connection).toEqual({ binding, kind: "cloudflare-binding", sessionId: "cf-session" })
  })

  it("uses Kitesurf for a viewport that it can render", async () => {
    const driver = { acquire: vi.fn(), connect: vi.fn() }

    const session = await cloudflareBrowser({ binding: { fetch: vi.fn() }, driver }).open({ viewport: { width: 1280, height: 720 } })

    expect(session.connection).toMatchObject({ engine: "kitesurf" })
    expect(driver.acquire).not.toHaveBeenCalled()
  })

  it("has no engine option", () => {
    // @ts-expect-error
    expect(() => cloudflareBrowser({ engine: "chromium" })).toThrow(expect.objectContaining({ code: "BROWSER_B0002", fix: expect.stringContaining("require") }))
  })

  it("acquires without attaching and terminates independently", async () => {
    const send = vi.fn()
    const detach = vi.fn()
    const browserClose = vi.fn()
    const binding = { fetch: vi.fn() }
    const driver = {
      acquire: vi.fn(async () => ({ sessionId: "00000000-0000-4000-8000-000000000000" })),
      connect: vi.fn(async () => ({
        close: browserClose,
        newBrowserCDPSession: async () => ({ detach, send }),
      })),
    }
    const provider = cloudflareBrowser({ binding, driver })

    const session = await provider.open(chromium)
    expect(session.connection).toEqual({ binding, kind: "cloudflare-binding", sessionId: "00000000-0000-4000-8000-000000000000" })
    expect(driver.acquire).toHaveBeenCalledWith(binding)
    expect(driver.connect).not.toHaveBeenCalled()

    await session.close()
    expect(driver.connect).toHaveBeenCalledWith(binding, "00000000-0000-4000-8000-000000000000")
    expect(send).toHaveBeenCalledWith("Browser.close")
    expect(detach).not.toHaveBeenCalled()
    expect(browserClose).not.toHaveBeenCalled()
  })

  it("rejects an acquired session without a usable session id", async () => {
    const provider = cloudflareBrowser({
      binding: { fetch: vi.fn() },
      driver: {
        acquire: vi.fn(async () => ({ sessionId: "" })),
        connect: vi.fn(),
      },
    })

    await expect(provider.open(chromium)).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
      details: { operation: "acquire a Browser Run session" },
    })
  })

  it.each([
    "   ",
    "a/b",
    "a?b",
    "a#b",
    "a%b",
    "\u0000",
    "session\u0001",
    "\u001F",
    "session\u007F",
    "\u0080",
    "\u009F",
    "\uD800",
    "\uDC00",
    ".",
    "..",
  ]) ("rejects an acquired session id that is not a path-safe value (%j)", async sessionId => {
    const provider = cloudflareBrowser({
      binding: { fetch: vi.fn() },
      driver: { acquire: vi.fn(async () => ({ sessionId })), connect: vi.fn() },
    })

    await expect(provider.open(chromium)).rejects.toMatchObject({
      code: "BROWSER_PROVIDER_ERROR",
      details: { operation: "acquire a Browser Run session" },
    })
  })

  it("accepts an opaque path-safe session id", async () => {
    const provider = cloudflareBrowser({
      binding: { fetch: vi.fn() },
      driver: {
        acquire: vi.fn(async () => ({ sessionId: "cf-session" })),
        connect: vi.fn(),
      },
    })

    const session = await provider.open(chromium)

    expect(session.id).toBe("cf-session")
  })

  it("resolves a named request-scoped binding", async () => {
    const binding = { fetch: vi.fn() }
    const driver = {
      acquire: vi.fn(async () => ({ sessionId: "00000000-0000-4000-8000-000000000000" })),
      connect: vi.fn(async () => ({
        close: vi.fn(),
        newBrowserCDPSession: async () => ({ detach: vi.fn(), send: vi.fn() }),
      })),
    }
    const provider = cloudflareBrowser({
      binding: "CUSTOM_BROWSER",
      driver,
      resolveBinding: async name => name === "CUSTOM_BROWSER" ? binding : undefined,
    })

    const session = await provider.open(chromium)
    expect(driver.acquire).toHaveBeenCalledWith(binding)
    await session.close()
  })

  it("does not resolve an inherited runtime binding", async () => {
    const runtime = globalThis as typeof globalThis & { __env__?: Record<string, unknown> }
    runtime.__env__ = Object.create({ BROWSER: { fetch: vi.fn() } })
    try {
      const provider = cloudflareBrowser()

      await expect(provider.open()).rejects.toMatchObject({ code: "BROWSER_BINDING_MISSING", fix: expect.stringContaining("`wrangler dev`") })
    }
    finally {
      delete runtime.__env__
    }
  })

  it.each([{}, chromium])("reports a string runtime variable as a missing binding (%j)", async (options) => {
    vi.stubGlobal("__env__", { BROWSER: "firefox" })
    try {
      await expect(cloudflareBrowser().open(options)).rejects.toMatchObject({
        code: "BROWSER_BINDING_MISSING",
        fix: expect.stringContaining("`wrangler dev`"),
      })
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it("does not reconnect after the attached controller terminates the session", async () => {
    const binding = { fetch: vi.fn() }
    const driver = {
      acquire: vi.fn(async () => ({ sessionId: "00000000-0000-4000-8000-000000000000" })),
      connect: vi.fn(),
    }
    const session = await cloudflareBrowser({ binding, driver }).open(chromium)
    session.connection[cloudflareBrowserTerminated] = true

    await session.close()

    expect(driver.connect).not.toHaveBeenCalled()
  })

  it("passes the requested idle timeout to Browser Run", async () => {
    const binding = { fetch: vi.fn() }
    const driver = {
      acquire: vi.fn(async () => ({ sessionId: "00000000-0000-4000-8000-000000000000" })),
      connect: vi.fn(),
    }
    const provider = cloudflareBrowser({ binding, driver })

    await provider.open({ idleTimeout: "2m" })

    expect(driver.acquire).toHaveBeenCalledWith(binding, { keep_alive: 120_000 })
  })

  it("rejects a bare number idle timeout with the duration code", async () => {
    const driver = { acquire: vi.fn(), connect: vi.fn() }
    const provider = cloudflareBrowser({ binding: { fetch: vi.fn() }, driver })

    await expect(provider.open({ idleTimeout: 120000 as never })).rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    expect(driver.acquire).not.toHaveBeenCalled()
  })

  it("validates the idle timeout before looking up the binding", async () => {
    const resolveBinding = vi.fn()
    const provider = cloudflareBrowser({ resolveBinding })

    await expect(provider.open({ idleTimeout: 120_000 as never })).rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    expect(resolveBinding).not.toHaveBeenCalled()
  })

  it("retries provider termination after a transient connection failure", async () => {
    const send = vi.fn()
    const driver = {
      acquire: vi.fn(async () => ({ sessionId: "00000000-0000-4000-8000-000000000000" })),
      connect: vi.fn()
        .mockRejectedValueOnce(new Error("temporary connection failure"))
        .mockResolvedValue({
          close: vi.fn(),
          newBrowserCDPSession: async () => ({ detach: vi.fn(), send }),
        }),
    }
    const session = await cloudflareBrowser({ binding: { fetch: vi.fn() }, driver }).open(chromium)

    await expect(session.close()).rejects.toThrow("terminate a Browser Run session")
    await session.close()

    expect(driver.connect).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledWith("Browser.close")
  })

  it("retries provider termination after Browser.close is rejected", async () => {
    const send = vi.fn()
      .mockRejectedValueOnce(new Error("command not delivered"))
      .mockResolvedValue(undefined)
    const driver = {
      acquire: vi.fn(async () => ({ sessionId: "00000000-0000-4000-8000-000000000000" })),
      connect: vi.fn(async () => ({
        close: vi.fn(),
        newBrowserCDPSession: async () => ({ detach: vi.fn(), send }),
      })),
    }
    const session = await cloudflareBrowser({ binding: { fetch: vi.fn() }, driver }).open(chromium)

    await expect(session.close()).rejects.toThrow("terminate a Browser Run session")
    await session.close()

    expect(driver.connect).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenCalledTimes(2)
  })
})

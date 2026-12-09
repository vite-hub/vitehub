import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { describe, expect, it, vi } from "vitest"
import { ok } from "./result.ts"

import { cdpBrowserCapabilities, cloudflareBrowserCapabilities, localBrowserCapabilities } from "../src/capabilities.ts"
import { createBrowser } from "../src/client.ts"
import { cdpBrowser } from "../src/drivers/cdp.ts"
import { cloudflareBrowser } from "../src/drivers/cloudflare.ts"
import { localBrowser } from "../src/drivers/local.ts"

import type { BrowserDriver } from "../src/types.ts"

const allActions = ["accessibilityTree", "content", "json", "links", "markdown", "pdf", "scrape", "screenshot", "snapshot"]

describe("Browser capabilities", () => {
  it("gives a reason for each capability that a driver lacks", () => {
    for (const capabilities of [cloudflareBrowserCapabilities, localBrowserCapabilities, cdpBrowserCapabilities]) {
      const report = inspectCapabilities(capabilities)
      expect(report).toBeDefined()
      for (const [key, value] of Object.entries(report!.flags)) if (value === false) expect(report!.reasons[key], `${report!.driver}.${key}`).toBeTruthy()
    }
  })

  it("lists what each driver can do", () => {
    expect(inspectCapabilities(cloudflareBrowserCapabilities)).toMatchObject({
      driver: "cloudflare",
      flags: { actions: allActions, idleTimeout: true, liveHandoff: true, maxViewport: { height: 10_000, width: 10_000 }, publicNetwork: ["requests"], scale: true },
    })
    expect(inspectCapabilities(localBrowserCapabilities)).toMatchObject({
      driver: "local",
      flags: { actions: allActions.filter(action => action !== "json"), idleTimeout: false, liveHandoff: true, publicNetwork: ["connections"], scale: true },
      reasons: { actions: expect.stringContaining("`json`") },
    })
    expect(inspectCapabilities(cdpBrowserCapabilities)).toMatchObject({
      driver: "cdp",
      flags: { actions: allActions.filter(action => action !== "json"), idleTimeout: false, liveHandoff: false, publicNetwork: ["requests"], scale: true },
      reasons: { liveHandoff: expect.stringContaining("Browser Context") },
    })
  })

  it("puts the capabilities on each driver and its client", () => {
    expect(cloudflareBrowser().capabilities).toBe(cloudflareBrowserCapabilities)
    expect(localBrowser().capabilities).toBe(localBrowserCapabilities)
    const driver = cdpBrowser({ url: "ws://127.0.0.1:9222/devtools/browser/id" })
    expect(driver.capabilities).toBe(cdpBrowserCapabilities)
    expect(createBrowser({ driver }).capabilities).toBe(cdpBrowserCapabilities)
  })

  it.each([
    localBrowser(),
    cdpBrowser({ url: "ws://127.0.0.1:9222/devtools/browser/id" }),
  ])("validates the idle timeout before $name rejects the unsupported option", async (driver) => {
    await expect(driver.open({ idleTimeout: 120_000 as never })).rejects.toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    await expect(driver.open({ idleTimeout: "2m" })).rejects.toMatchObject({ code: "BROWSER_PROVIDER_ERROR" })
  })

  it("refuses a session that needs a capability that the driver lacks", async () => {
    const open = vi.fn()
    const driver: BrowserDriver = { ...cdpBrowser({ url: "ws://127.0.0.1:9222/devtools/browser/id" }), open }
    const browser = createBrowser({ driver })

    await expect(ok(browser.open({ require: ["liveHandoff"] }))).rejects.toMatchObject({
      code: "BROWSER_OPERATION_UNSUPPORTED",
      data: { driver: "cdp", operation: "liveHandoff", reason: expect.stringContaining("Browser Context") },
      status: 501,
    })
    await expect(ok(browser.open({ idleTimeout: "1m" }))).rejects.toMatchObject({
      code: "BROWSER_OPERATION_UNSUPPORTED",
      data: { driver: "cdp", operation: "idleTimeout" },
    })
    await expect(ok(createBrowser({ driver, policy: { idleTimeout: "1m" } }).open())).rejects.toMatchObject({ code: "BROWSER_OPERATION_UNSUPPORTED" })
    expect(open).not.toHaveBeenCalled()
  })
})

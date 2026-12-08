import { describe, expectTypeOf, it } from "vitest"

import type { Result } from "@vite-hub/runtime"

import {
  createBrowser,
  defineBrowser,
  type BrowserControl,
  type BrowserPageSession,
  type BrowserSession,
  type BrowserSessionErrorCode,
  type BrowserSessionRef,
  useBrowser,
} from "../src/index.ts"
import { playwright, type PlaywrightClient } from "../src/controllers/playwright.ts"
import { cloudflareBrowser } from "../src/drivers/cloudflare.ts"
import { localBrowser } from "../src/drivers/local.ts"
import { hubBrowser } from "../src/vite.ts"

describe("published Browser types", () => {
  it("infers native Playwright controller leases for both providers", async () => {
    const local = createBrowser({ driver: localBrowser({ executablePath: "/usr/bin/chromium" }) })
    const cloudflare = createBrowser({ driver: cloudflareBrowser() })

    const [, localSession] = await local.open()
    if (localSession) expectTypeOf(localSession.attach(playwright())).resolves.toEqualTypeOf<Result<BrowserControl<PlaywrightClient>, BrowserSessionErrorCode>>()
    const [, cloudflareSession] = await cloudflare.open()
    if (cloudflareSession) expectTypeOf(cloudflareSession.attach(playwright())).resolves.toEqualTypeOf<Result<BrowserControl<PlaywrightClient>, BrowserSessionErrorCode>>()
  })

  it("types provider-neutral Browser Definition actions", () => {
    defineBrowser({ run: async (input: { url: string }, { browser }) => {
      expectTypeOf(browser.content(input.url)).resolves.toEqualTypeOf<Result<string, "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED">>()
      // @ts-expect-error The formats are "html" and "markdown".
      void browser.content(input.url, { format: "pdf" })
      expectTypeOf(browser.open()).resolves.toEqualTypeOf<Result<BrowserPageSession, BrowserSessionErrorCode>>()
      return input.url
    } })
  })

  it("types Browser actions", () => {
    const browser = useBrowser()
    expectTypeOf(browser.capabilities.liveHandoff).toEqualTypeOf<boolean>()
    expectTypeOf(browser.screenshot("https://example.com")).resolves.toEqualTypeOf<Result<Uint8Array<ArrayBuffer>, "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED">>()
    expectTypeOf(browser.pdf({ url: "https://example.com" })).resolves.toEqualTypeOf<Result<Uint8Array<ArrayBuffer>, "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED">>()
    expectTypeOf(browser.links("https://example.com")).resolves.toEqualTypeOf<Result<string[], "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED">>()
    expectTypeOf(browser.markdown("https://example.com")).resolves.toEqualTypeOf<Result<string, "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED">>()
    expectTypeOf(browser.json("https://example.com")).resolves.toEqualTypeOf<Result<unknown, "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED">>()
  })

  it("returns binary data that a Response accepts", async () => {
    const [, png] = await useBrowser().screenshot("https://example.com")
    const [, pdf] = await useBrowser().pdf("https://example.com")
    if (png && pdf) expectTypeOf([new Response(png), new Response(pdf)]).toEqualTypeOf<Response[]>()
  })

  it("types the handle of a Browser Definition", () => {
    const name: string = "page"
    const page = useBrowser(name)
    expectTypeOf(page.run()).resolves.toEqualTypeOf<Result<unknown, "BROWSER_DEFINITION_NOT_FOUND" | "BROWSER_RUN_FAILED" | "BROWSER_UNAVAILABLE">>()
    expectTypeOf(page.screenshot("https://example.com")).resolves.toEqualTypeOf<Result<Uint8Array<ArrayBuffer>, "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED">>()
    // @ts-expect-error `useBrowser()` without a name has no Definition to run.
    void useBrowser().run()
  })

  it("returns opaque refs and a Vite plugin", async () => {
    const browser = createBrowser({ driver: cloudflareBrowser() })
    const [error, session] = await browser.open()
    if (error) return
    expectTypeOf(session).toEqualTypeOf<BrowserSession<import("../src/internal/connections.ts").CloudflareBrowserBindingConnection>>()
    expectTypeOf(session.handoff({ audience: "run-1", mode: "live" })).resolves.toEqualTypeOf<Result<BrowserSessionRef, BrowserSessionErrorCode>>()
    expectTypeOf(session.inspect().expiresAt).toEqualTypeOf<Date | undefined>()
    expectTypeOf(hubBrowser()).toMatchTypeOf<ReturnType<typeof hubBrowser>>()
    expectTypeOf(hubBrowser({ remote: true })).toMatchTypeOf<ReturnType<typeof hubBrowser>>()
  })
})

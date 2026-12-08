import { describe, expectTypeOf, it } from "vitest"

import type { Result } from "@vite-hub/runtime"

import {
  createBrowser,
  defineBrowser,
  type BrowserSessionRef,
  runBrowser,
  runBrowserContent,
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

    const localSession = await local.open()
    expectTypeOf((await localSession.attach(playwright())).client).toEqualTypeOf<PlaywrightClient>()
    const cloudflareSession = await cloudflare.open()
    expectTypeOf((await cloudflareSession.attach(playwright())).client).toEqualTypeOf<PlaywrightClient>()
  })

  it("types provider-neutral Browser Definition actions", () => {
    defineBrowser({ handler: async (input: { url: string }, { browser }) => {
      expectTypeOf(browser.content(input.url)).resolves.toEqualTypeOf<string>()
      // @ts-expect-error `browser.run()` was removed. Use `useBrowser()`.
      void browser.run("screenshot", input)
      expectTypeOf(browser.open()).resolves.toEqualTypeOf<import("../src/types.ts").BrowserPageSession>()
      return input.url
    } })
  })

  it("types Browser actions", () => {
    expectTypeOf(runBrowserContent("https://example.com")).resolves.toEqualTypeOf<Result<string, "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED">>()
    expectTypeOf(runBrowserContent("https://example.com", { format: "markdown" })).resolves.toEqualTypeOf<Result<string, "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED">>()
    // @ts-expect-error The formats are "html" and "markdown".
    void runBrowserContent("https://example.com", { format: "pdf" })
    const browser = useBrowser()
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

  it("types runBrowser errors", () => {
    const name: string = "page"
    expectTypeOf(runBrowser(name)).resolves.toEqualTypeOf<Result<unknown, "BROWSER_DEFINITION_NOT_FOUND" | "BROWSER_RUN_FAILED" | "BROWSER_UNAVAILABLE">>()
  })

  it("returns opaque refs and a Vite plugin", async () => {
    const browser = createBrowser({ driver: cloudflareBrowser() })
    const session = await browser.open()
    expectTypeOf(session.handoff({ audience: "run-1", mode: "live" })).resolves.toEqualTypeOf<BrowserSessionRef>()
    expectTypeOf(hubBrowser()).toMatchTypeOf<ReturnType<typeof hubBrowser>>()
    expectTypeOf(hubBrowser({ remote: true })).toMatchTypeOf<ReturnType<typeof hubBrowser>>()
  })
})

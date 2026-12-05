import { describe, expectTypeOf, it } from "vitest"

import type { Result } from "@vite-hub/runtime"

import {
  createBrowser,
  defineBrowser,
  type BrowserRunResult,
  type BrowserSessionRef,
  runBrowserContent,
} from "../src/index.ts"
import { playwright, type PlaywrightClient } from "../src/controllers/playwright.ts"
import { cloudflareBrowser } from "../src/providers/cloudflare.ts"
import { localBrowser } from "../src/providers/local.ts"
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
      expectTypeOf(browser.run("screenshot", input)).resolves.toEqualTypeOf<Response>()
      expectTypeOf(browser.open()).resolves.toEqualTypeOf<import("../src/types.ts").BrowserPageSession>()
      return input.url
    } })
  })

  it("types Browser actions", () => {
    expectTypeOf(runBrowserContent("https://example.com")).resolves.toEqualTypeOf<Result<string, "BROWSER_CONTENT_FAILED">>()
    expectTypeOf(runBrowserContent("https://example.com", { format: "markdown" })).resolves.toEqualTypeOf<Result<string, "BROWSER_CONTENT_FAILED">>()
    // @ts-expect-error The formats are "html" and "markdown".
    void runBrowserContent("https://example.com", { format: "pdf" })
  })

  it("types Browser Definition responses", () => {
    expectTypeOf<BrowserRunResult>().toEqualTypeOf<Response>()
  })

  it("returns opaque refs and a Vite plugin", async () => {
    const browser = createBrowser({ driver: cloudflareBrowser() })
    const session = await browser.open()
    expectTypeOf(session.handoff({ audience: "run-1", mode: "live" })).resolves.toEqualTypeOf<BrowserSessionRef>()
    expectTypeOf(hubBrowser()).toMatchTypeOf<ReturnType<typeof hubBrowser>>()
    expectTypeOf(hubBrowser({ remote: true })).toMatchTypeOf<ReturnType<typeof hubBrowser>>()
  })
})

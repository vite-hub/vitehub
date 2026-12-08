import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { BrowserAction } from "../types.ts"

/**
 * What a Browser driver can do. `createBrowser().capabilities` and `useBrowser().capabilities` return it, and
 * `open({ require })` refuses a session that needs a capability whose flag is `false`.
 */
export type BrowserCapabilities = {
  /** The `useBrowser()` actions that the driver runs. Another action returns `BROWSER_OPERATION_UNSUPPORTED`. */
  readonly actions: readonly BrowserAction[]
  /** The session runs a full Chromium, which can run pages with heavy scripts. */
  readonly fullChromium: boolean
  /** `open({ idleTimeoutMs })` ends the session after this much time without a command. */
  readonly idleTimeout: boolean
  /** `session.handoff()` gives the open session to another process. */
  readonly liveHandoff: boolean
  /** The largest viewport of a page, in CSS pixels. */
  readonly maxViewport: { readonly height: number, readonly width: number }
  /** `page.screenshot({ scale })` multiplies the image dimensions. */
  readonly scale: boolean
}

/** The keys of the capabilities that `open({ require })` can ask for. */
export type BrowserRequirement = "fullChromium" | "liveHandoff" | "scale"

const allActions: readonly BrowserAction[] = ["accessibilityTree", "content", "json", "links", "markdown", "pdf", "scrape", "screenshot", "snapshot"]
const maxViewport = { height: 10_000, width: 10_000 }
const cdpActionsReason = "reads `content` through the Chrome DevTools Protocol. The other actions need Cloudflare Browser Run: build with `host: \"cloudflare\"`."

/** Cloudflare Browser Run. A session uses Kitesurf, and Chromium when `open()` needs a capability that Kitesurf lacks. */
export const cloudflareBrowserCapabilities: BrowserCapabilities = defineDriverCapabilities("cloudflare", {
  actions: allActions,
  fullChromium: true,
  idleTimeout: true,
  liveHandoff: true,
  maxViewport,
  scale: true,
}, {
  fullChromium: "Browser Run uses Kitesurf by default. `open({ require: [\"fullChromium\"] })` uses Chromium.",
  liveHandoff: "Browser Run uses Chromium for a session that `open({ require: [\"liveHandoff\"] })` opens.",
})

/** A Chromium that `localBrowser()` starts on this server. */
export const localBrowserCapabilities: BrowserCapabilities = defineDriverCapabilities("local", {
  actions: ["content"],
  fullChromium: true,
  idleTimeout: false,
  liveHandoff: true,
  maxViewport,
  scale: true,
}, {
  actions: `The local driver ${cdpActionsReason}`,
  idleTimeout: "A local Chromium runs until `session.close()`, so it has no idle timeout.",
})

/** A remote Chromium at a Chrome DevTools Protocol URL. */
export const cdpBrowserCapabilities: BrowserCapabilities = defineDriverCapabilities("cdp", {
  actions: ["content"],
  fullChromium: true,
  idleTimeout: false,
  liveHandoff: false,
  maxViewport,
  scale: true,
}, {
  actions: `The cdp driver ${cdpActionsReason}`,
  idleTimeout: "The remote browser service sets its own idle timeout. Set it in the service.",
  liveHandoff: "The cdp driver disposes the Browser Context of the session when it disconnects, so another process cannot claim it.",
})

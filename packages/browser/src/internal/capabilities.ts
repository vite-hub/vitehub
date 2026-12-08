import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import type { BrowserAction, BrowserNetworkEnforcement } from "../types.ts"

/**
 * What a Browser driver can do. `createBrowser().capabilities` and `useBrowser().capabilities` return it, and
 * `open({ require })` refuses a session that needs a capability whose flag is `false`.
 */
export type BrowserCapabilities = {
  /** The `useBrowser()` actions that the driver runs. Another action returns `BROWSER_OPERATION_UNSUPPORTED`. */
  readonly actions: readonly BrowserAction[]
  /** The session runs a full Chromium, which can run pages with heavy scripts. */
  readonly fullChromium: boolean
  /** `open({ idleTimeout })` ends the session after this much time without a command. */
  readonly idleTimeout: boolean
  /** `open({ extensions })` loads unpacked Chromium extensions. */
  readonly extensions: boolean
  /** `session.handoff()` gives the open session to another process. */
  readonly liveHandoff: boolean
  /** The largest viewport of a page, in CSS pixels. */
  readonly maxViewport: { readonly height: number, readonly width: number }
  /**
   * How the driver enforces `network: "public"`: `connections` checks each connection that the browser opens, and
   * `requests` checks the URL of each request. When it is empty, `open({ network: "public" })` returns
   * `BROWSER_OPERATION_UNSUPPORTED`.
   */
  readonly publicNetwork: readonly BrowserNetworkEnforcement[]
  /** `page.screenshot({ scale })` multiplies the image dimensions. */
  readonly scale: boolean
}

/** The keys of the capabilities that `open({ require })` can ask for. */
export type BrowserRequirement = "fullChromium" | "liveHandoff" | "scale"

const allActions: readonly BrowserAction[] = ["accessibilityTree", "content", "json", "links", "markdown", "pdf", "scrape", "screenshot", "snapshot"]
const portableActions: readonly BrowserAction[] = allActions.filter(action => action !== "json")
const maxViewport = { height: 10_000, width: 10_000 }
const noExtensions = "The browser runs outside this server, so it cannot read extension folders from it. Use `localBrowser()` to load extensions."
const portableActionsReason = "runs each action in a page session, except `json`. `json` asks a model for the data, and only Cloudflare Browser Run has one: build with `host: \"cloudflare\"`, or read the page with `markdown()` and give it to your own model."

/** Cloudflare Browser Run. A session uses Kitesurf, and Chromium when `open()` needs a capability that Kitesurf lacks. */
export const cloudflareBrowserCapabilities: BrowserCapabilities = defineDriverCapabilities("cloudflare", {
  actions: allActions,
  extensions: false,
  fullChromium: true,
  idleTimeout: true,
  liveHandoff: true,
  maxViewport,
  publicNetwork: ["requests"],
  scale: true,
}, {
  extensions: noExtensions,
  fullChromium: "Browser Run uses Kitesurf by default. `open({ require: [\"fullChromium\"] })` uses Chromium.",
  liveHandoff: "Browser Run uses Chromium for a session that `open({ require: [\"liveHandoff\"] })` opens.",
  publicNetwork: "Browser Run runs the browser on the network of Cloudflare, so ViteHub checks the URL of each request and cannot check the address that a connection goes to.",
})

/** A Chromium that `localBrowser()` starts on this server. */
export const localBrowserCapabilities: BrowserCapabilities = defineDriverCapabilities("local", {
  actions: portableActions,
  extensions: true,
  fullChromium: true,
  idleTimeout: false,
  liveHandoff: true,
  maxViewport,
  publicNetwork: ["connections"],
  scale: true,
}, {
  actions: `The local driver ${portableActionsReason}`,
  idleTimeout: "A local Chromium runs until `session.close()`, so it has no idle timeout.",
})

const cdpFlags = {
  actions: portableActions,
  extensions: false,
  fullChromium: true,
  idleTimeout: false,
  liveHandoff: false,
  maxViewport,
  scale: true,
} as const
const cdpReasons = {
  actions: `The cdp driver ${portableActionsReason}`,
  extensions: noExtensions,
  idleTimeout: "The remote browser service sets its own idle timeout. Set it in the service.",
  liveHandoff: "The cdp driver disposes the Browser Context of the session when it disconnects, so another process cannot claim it.",
}

/** A remote Chromium at a Chrome DevTools Protocol URL. */
export const cdpBrowserCapabilities: BrowserCapabilities = defineDriverCapabilities("cdp", { ...cdpFlags, publicNetwork: [] }, {
  ...cdpReasons,
  publicNetwork: "ViteHub did not start the remote browser and cannot see its network, so it cannot check each connection. If the browser has no route to private networks, set `BROWSER_CDP_PUBLIC_NETWORK=requests` or `cdpBrowser({ url, publicNetwork: \"requests\" })` to check request URLs only. Or use `localBrowser()`.",
})

/** A remote Chromium at a Chrome DevTools Protocol URL, with `publicNetwork: "requests"`. */
export const cdpRequestCheckBrowserCapabilities: BrowserCapabilities = defineDriverCapabilities("cdp", { ...cdpFlags, publicNetwork: ["requests"] }, {
  ...cdpReasons,
  publicNetwork: "The remote browser opens its own connections, so ViteHub checks the URL of each request only. It does not see DNS rebinding, WebSockets, service workers, or new windows.",
})

const noDriver = "This build has no Browser driver. Enable `browser` in `vitehub()` and build for a host with a Browser driver."

/** What `useBrowser().capabilities` returns when the build has no Browser driver: no action and no capability. */
export const unavailableBrowserCapabilities: BrowserCapabilities = defineDriverCapabilities("none", {
  actions: [],
  extensions: false,
  fullChromium: false,
  idleTimeout: false,
  liveHandoff: false,
  maxViewport: { height: 0, width: 0 },
  publicNetwork: [],
  scale: false,
}, {
  actions: noDriver,
  extensions: noDriver,
  fullChromium: noDriver,
  idleTimeout: noDriver,
  liveHandoff: noDriver,
  publicNetwork: noDriver,
  scale: noDriver,
})

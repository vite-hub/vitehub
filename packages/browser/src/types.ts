import type {
  Duration,
  MaybePromise,
  Result,
  TraceEvent,
} from "@vite-hub/runtime"
import type { BrowserCapabilities, BrowserRequirement } from "./internal/capabilities.ts"
import type { BrowserRunErrorCode } from "./run-errors.ts"
import type { CDPBrowserConnection } from "./internal/connections.ts"
import type { BrowserDefinitionInputArgs } from "./registry-types.ts"

export type BrowserEngine = "chromium" | "kitesurf"

export type BrowserAction =
  | "accessibilityTree"
  | "content"
  | "json"
  | "links"
  | "markdown"
  | "pdf"
  | "scrape"
  | "screenshot"
  | "snapshot"

export type BrowserActionInput = string | ({ url?: string } & Record<string, unknown>)

/** One node of the accessibility tree that `accessibilityTree()` returns. */
export interface BrowserAccessibilityNode {
  children?: BrowserAccessibilityNode[]
  name?: string
  role: string
}

/** The elements that one selector of `scrape({ elements })` matched. Positions and sizes are in CSS pixels. */
export interface BrowserScrapeResult {
  results: Array<{
    attributes: Array<{ name: string, value: string }>
    height: number
    html: string
    left: number
    text: string
    top: number
    width: number
  }>
  selector: string
}

/** The HTML of the page and a base64 screenshot of it. */
export interface BrowserSnapshot {
  content: string
  screenshot: string
}

/** The data of each Browser action. */
export interface BrowserActionData {
  accessibilityTree: BrowserAccessibilityNode | null
  content: string
  json: unknown
  links: string[]
  markdown: string
  pdf: Uint8Array<ArrayBuffer>
  scrape: BrowserScrapeResult[]
  screenshot: Uint8Array<ArrayBuffer>
  snapshot: BrowserSnapshot
}

/** Why a Browser action returned an error. A driver whose `capabilities.actions` lacks the action returns `BROWSER_OPERATION_UNSUPPORTED`. */
export type BrowserActionErrorCode = "BROWSER_CONTENT_FAILED" | "BROWSER_OPERATION_UNSUPPORTED"

/** One Browser action: `[error, data]`, never a throw. */
export type BrowserActionResult<TAction extends BrowserAction> = Promise<Result<BrowserActionData[TAction], BrowserActionErrorCode>>

/** What `useBrowser()` returns. Each action loads the page at `input` (a URL, or `{ url, ...options }`) and returns `[error, data]`. */
export interface BrowserHandle {
  /** What the driver of this build can do. A build without a Browser driver has every flag `false`, with the reason. */
  readonly capabilities: BrowserCapabilities
  /** The accessibility tree of the page. */
  accessibilityTree(input: BrowserActionInput): BrowserActionResult<"accessibilityTree">
  /** The HTML of the page, with the changes that its scripts made. */
  content(input: BrowserActionInput): BrowserActionResult<"content">
  /** Data from the page in the shape that `prompt` or `response_format` asks for. */
  json(input: BrowserActionInput): BrowserActionResult<"json">
  /** The URLs of the links on the page. */
  links(input: BrowserActionInput): BrowserActionResult<"links">
  /** The page as Markdown. */
  markdown(input: BrowserActionInput): BrowserActionResult<"markdown">
  /** The page as PDF bytes. */
  pdf(input: BrowserActionInput): BrowserActionResult<"pdf">
  /** The elements that `elements` selects. */
  scrape(input: BrowserActionInput): BrowserActionResult<"scrape">
  /** The page as image bytes. */
  screenshot(input: BrowserActionInput): BrowserActionResult<"screenshot">
  /** The HTML and a screenshot of the page. */
  snapshot(input: BrowserActionInput): BrowserActionResult<"snapshot">
}

/** What `useBrowser(name)` returns: the actions of `useBrowser()`, and `run()` of the Browser Definition named `name`. */
export interface BrowserDefinitionHandle<TArgs extends unknown[] = [input?: unknown], TResult = unknown> extends BrowserHandle {
  /** The name of the Browser Definition. */
  readonly name: string
  /**
   * Runs the Definition with `input`. `data` is the value that `run` returned, such as a string or a `Response`. An
   * unknown name returns `BROWSER_DEFINITION_NOT_FOUND`, a build or host without a Browser driver returns
   * `BROWSER_UNAVAILABLE`, and an import, `run`, or driver failure returns `BROWSER_RUN_FAILED`.
   */
  run(...args: TArgs): Promise<Result<TResult, BrowserRunErrorCode>>
}

export interface BrowserContentOptions {
  /** `"html"` returns the rendered HTML. `"markdown"` returns the page as Markdown, for a model or a search index. Default `"html"`. */
  format?: "html" | "markdown"
}

export interface BrowserFeatures {
  /**
   * On a driver: the driver can load Chromium extensions. On a session: the session loaded the extensions that
   * `open({ extensions })` asked for. Only `localBrowser()` can load extensions.
   */
  extensions?: boolean
  liveHandoff: boolean
}

/** Unpacked Chromium extensions for a Browser Session. */
export interface BrowserExtensions {
  /** Folders that hold the `manifest.json` of an unpacked extension, absolute or relative to the working directory. */
  paths: string[]
  /**
   * With `true`, the default, `open()` returns `BROWSER_OPERATION_UNSUPPORTED` when the driver cannot load
   * extensions. With `false`, the session opens without them, and `inspect().features.extensions` is `false`.
   */
  required?: boolean
}

export type BrowserIsolation = "process" | "provider" | "trusted-host"

/**
 * How a driver enforces `network: "public"`. With `"connections"`, ViteHub starts the browser behind its egress proxy
 * and checks the address of every connection: page loads, subresources, WebSockets, workers, and new windows. With
 * `"requests"`, ViteHub checks the URL of each request that it can intercept over CDP, in the page, its frames, its
 * workers, and the windows that it opens, and it does not let a service worker start. The browser resolves names and
 * opens connections itself, and CDP cannot pause a WebSocket handshake, so DNS rebinding and WebSockets are not checked.
 */
export type BrowserNetworkEnforcement = "connections" | "requests"

export interface BrowserDriverInfo {
  /** What the driver can do, from `defineDriverCapabilities()`. `open({ require })` reads it. */
  capabilities: BrowserCapabilities
  features: BrowserFeatures
  isolation: BrowserIsolation
  name: string
}

export interface BrowserDriverOpenOptions {
  /** Unpacked Chromium extensions to load. Only `localBrowser()` can load them. */
  extensions?: BrowserExtensions
  /** How long an idle session stays open, such as `"2m"`. Only Cloudflare Browser Run supports it. A bare number fails with `RUNTIME_DURATION_INVALID`. */
  idleTimeout?: Duration
  /**
   * Which servers the browser may reach. A raw session needs `connections` in `capabilities.publicNetwork` to open
   * with `"public"`. A Browser Definition can also use request checks on its managed page.
   */
  network?: "any" | "public"
  /**
   * The capabilities that the session needs, such as `["liveHandoff"]`. The driver picks a browser that has them, and
   * `open()` returns `BROWSER_OPERATION_UNSUPPORTED` when the driver cannot.
   */
  require?: readonly BrowserRequirement[]
  /** The page size that the session needs. A Browser Definition passes its `viewport`. */
  viewport?: BrowserViewport
}

export interface BrowserOpenOptions extends BrowserDriverOpenOptions {}

export interface BrowserDriverSession<TConnection = unknown> {
  close(): MaybePromise<void>
  connection: TConnection
  expiresAt?: Date | string
  features?: Partial<BrowserFeatures>
  id: string
  /** How this session enforces `network: "public"`, when it was opened with it. */
  networkEnforcement?: BrowserNetworkEnforcement
}

export interface BrowserDriver<TConnection = unknown> extends BrowserDriverInfo {
  open(options?: BrowserDriverOpenOptions): MaybePromise<BrowserDriverSession<TConnection>>
}

export interface BrowserControllerLease<TClient> {
  client: TClient
  preservesSessionOnRelease?: boolean
  release(): MaybePromise<void>
}

export interface BrowserControl<TClient> {
  readonly client: TClient
  release(): Promise<void>
}

export interface BrowserControllerContext {
  driver: BrowserDriverInfo
  sessionId: string
}

export interface BrowserController<TClient, TConnection = unknown> {
  attach(
    connection: TConnection,
    context: BrowserControllerContext,
  ): MaybePromise<BrowserControllerLease<TClient>>
  features: {
    attachExistingSession: boolean
  }
  name: string
}

export type BrowserSessionState = "closed" | "controlled" | "handed-off" | "released"

export interface BrowserSessionInfo {
  /** When the driver ends the session. */
  expiresAt?: Date
  features: Required<BrowserFeatures>
  id: string
  /** The name of the Browser driver, such as `"local"`. */
  driver: string
  /** How the session enforces `network: "public"`, when it was opened with it. */
  networkEnforcement?: BrowserNetworkEnforcement
  state: BrowserSessionState
}

export interface BrowserSessionRef {
  readonly audience: string
  readonly expiresAt: Date
  readonly id: string
}

export interface BrowserHandoffOptions {
  audience: string
  mode: "live"
  /** How long the ref stays valid, such as `"30s"`. Default `"1m"`. */
  ttl?: Duration
}

export interface BrowserClaimOptions {
  audience: string
}

/**
 * Why a Browser Session operation returned an error. `BROWSER_OPERATION_UNSUPPORTED` means the driver lacks the
 * capability. `BROWSER_SESSION_FAILED` has the driver or input error in `error.cause`.
 */
export type BrowserSessionErrorCode = "BROWSER_OPERATION_UNSUPPORTED" | "BROWSER_SESSION_FAILED" | "BROWSER_SESSION_REF_INVALID" | "BROWSER_SESSION_STATE"

/** One Browser Session operation: `[error, data]`, never a throw. */
export type BrowserSessionResult<TData> = Promise<Result<TData, BrowserSessionErrorCode>>

export interface BrowserSession<TConnection = unknown> {
  readonly id: string
  attach<TClient>(controller: BrowserController<TClient, TConnection>): BrowserSessionResult<BrowserControl<TClient>>
  close(): Promise<void>
  handoff(options: BrowserHandoffOptions): BrowserSessionResult<BrowserSessionRef>
  inspect(): BrowserSessionInfo
}

export interface BrowserClient<TConnection = unknown> {
  /** What the driver can do. */
  readonly capabilities: BrowserCapabilities
  claim(ref: BrowserSessionRef, options: BrowserClaimOptions): BrowserSessionResult<BrowserSession<TConnection>>
  open(options?: BrowserOpenOptions): BrowserSessionResult<BrowserSession<TConnection>>
  /**
   * Runs a Browser Definition on this driver, outside a build, such as in a test or a script:
   * `createBrowser({ driver: localBrowser() }).run(capture, { url })`. `browser.open()` and `browser.content()` in the
   * Definition use this driver. `data` is the value that `run` returned. A throw in `run` or a driver failure returns
   * `BROWSER_RUN_FAILED` with the error in `error.cause`. Only drivers that connect over CDP, such as `localBrowser()`
   * and `cdpBrowser()`, can run a Definition.
   */
  run<TInput, TResult>(
    this: BrowserClient<CDPBrowserConnection>,
    definition: BrowserDefinition<TInput, TResult>,
    ...args: BrowserDefinitionInputArgs<BrowserDefinition<TInput, TResult>>
  ): Promise<Result<Awaited<TResult>, "BROWSER_RUN_FAILED">>
}

export interface BrowserPolicy {
  handoffTtl?: Duration
  idleTimeout?: Duration
}

export interface CreateBrowserOptions<TConnection> {
  /** The driver that opens browser sessions, such as `cloudflareBrowser()` or `localBrowser()`. */
  driver: BrowserDriver<TConnection>
  policy?: BrowserPolicy
  trace?: (event: TraceEvent) => MaybePromise<void>
}

export interface BrowserLocatorOptions {
  hasText?: string
}

export interface BrowserLocatorWaitOptions {
  state?: "visible"
  timeout?: Duration
}

export interface BrowserLocator {
  /** Returns the value of an attribute of the first match, or `null` when it has none. */
  attribute(name: string): Promise<string | null>
  click(): Promise<void>
  count(): Promise<number>
  fill(value: string): Promise<void>
  /** Moves the pointer over the first match. */
  hover(): Promise<void>
  inputValue(): Promise<string>
  /** Picks the option of a `<select>` by its value. */
  select(value: string): Promise<void>
  /** Returns the text content of the first match. */
  text(): Promise<string>
  waitFor(options?: BrowserLocatorWaitOptions): Promise<void>
}

export interface BrowserPageWaitOptions {
  timeout?: Duration
}

export interface BrowserPageGotoOptions extends BrowserPageWaitOptions {
  /**
   * When `goto()` returns. `"load"`, the default, waits for the load event. `"networkidle"` also waits for the
   * network idle signal of the browser. This signal is best effort: Chromium can send it before a request that a load
   * handler starts, Kitesurf counts a fetch as done when its headers arrive, and Kitesurf stops waiting 5 seconds after
   * load. When the result needs specific content, wait for it with `page.locator(selector).waitFor()`.
   */
  waitUntil?: "load" | "networkidle"
}

export interface BrowserScreenshotOptions {
  /** The image format. Default `"png"`. */
  type?: "jpeg" | "png" | "webp"
  /** The quality of a `"jpeg"` or `"webp"` image, an integer from 0 to 100. On Cloudflare, `0` needs a session that `require: ["fullChromium"]` opens. */
  quality?: number
  /** Captures the full height of the page, not only the viewport. */
  fullPage?: boolean
  /** Multiplies the image dimensions. `0.5` halves them. Default `1`. On Cloudflare, open the session with `require: ["scale"]`. */
  scale?: number
}

interface BrowserCookieFields {
  name: string
  value: string
  expires?: number
  httpOnly?: boolean
  sameSite?: "Lax" | "None" | "Strict"
  secure?: boolean
}

/**
 * A cookie for `page.setCookies()`. Set `url`, or `domain` and an optional `path`. `expires` is Unix time in seconds.
 * Without it, the cookie ends with the session.
 */
export type BrowserCookie = BrowserCookieFields & ({ url: string } | { domain: string, path?: string })

export interface BrowserPage {
  /** Adds a script that runs in each new document before the scripts of the page. It does not run in the current document. */
  addInitScript(script: string | (() => unknown)): Promise<void>
  addInitScript<TArg>(script: (arg: TArg) => unknown, arg: TArg): Promise<void>
  /** Adds CSS to the current document. A `Content-Security-Policy` of the page does not block it. */
  addStyle(css: string): Promise<void>
  /** Returns the HTML of the page, with the changes that its scripts made. */
  content(): Promise<string>
  /** Returns the cookies that the browser sends to the URL of the current page. */
  cookies(): Promise<BrowserCookie[]>
  /**
   * Runs a function or an expression in the page and returns its JSON value. The function cannot use variables from
   * the server code: pass them as `arg`, which must be JSON.
   */
  evaluate(expression: string): Promise<unknown>
  evaluate<TResult>(fn: () => TResult): Promise<Awaited<TResult>>
  evaluate<TArg, TResult>(fn: (arg: TArg) => TResult, arg: TArg): Promise<Awaited<TResult>>
  goto(url: string, options?: BrowserPageGotoOptions): Promise<void>
  locator(selector: string, options?: BrowserLocatorOptions): BrowserLocator
  /** Returns the page as a PDF, with its backgrounds. */
  pdf(): Promise<Uint8Array<ArrayBuffer>>
  press(key: string): Promise<void>
  /** Returns the image bytes. Without `fullPage`, the image has the size of the viewport times `scale`. */
  screenshot(options?: BrowserScreenshotOptions): Promise<Uint8Array<ArrayBuffer>>
  /** Sets cookies in the browser. Requests that match a cookie send it, from the next request. */
  setCookies(cookies: BrowserCookie[]): Promise<void>
  title(): Promise<string>
  /** Returns the URL of the current page, after redirects. */
  url(): Promise<string>
  /** Waits until the document has loaded, which a click that starts a navigation can leave pending. */
  waitForLoad(options?: BrowserPageWaitOptions): Promise<void>
}

export interface BrowserPageSession {
  readonly id: string
  readonly page: BrowserPage
  close(): Promise<void>
  inspect(): BrowserSessionInfo
}

/** The `browser` of a Browser Definition. Each method returns `[error, data]`. Pages and locators throw, as Playwright does. */
export interface BrowserDefinitionBrowser {
  content(input: BrowserActionInput, options?: BrowserContentOptions): BrowserActionResult<"content">
  open(options?: BrowserOpenOptions): BrowserSessionResult<BrowserPageSession>
}

export interface BrowserDefinitionContext {
  browser: BrowserDefinitionBrowser
}

export type BrowserDefinitionRun<TInput = unknown, TResult = unknown> = (
  input: TInput,
  context: BrowserDefinitionContext,
) => MaybePromise<TResult>

export interface BrowserViewport {
  /** Width in CSS pixels. */
  width: number
  /** Height in CSS pixels. */
  height: number
}

/** Options of each page that `browser.open()` opens in a Browser Definition. */
export interface BrowserPageOptions {
  /** The page size. A screenshot of the viewport has this size. */
  viewport?: BrowserViewport
  /** The `User-Agent` header and `navigator.userAgent` of the page. */
  userAgent?: string
  /**
   * Which servers the page may reach. `"public"` fails navigation and every request of the page, its frames, and its
   * workers to a scheme other than `http:` and `https:`, a local name, or a private, loopback, link-local, or other
   * non-public address. Use it when the page URL comes from a user. Default `"any"`. `"public"` requires a driver
   * that checks each connection. `{ access: "public", enforce: "requests" }` also accepts checks of request URLs only.
   */
  network?: "any" | "public" | BrowserPublicNetwork
}

/**
 * `network: "public"` with the weakest check that the Definition accepts. `"public"` is
 * `{ access: "public", enforce: "connections" }`: `browser.open()` returns `BROWSER_OPERATION_UNSUPPORTED` on a driver
 * that checks request URLs only, such as Cloudflare Browser Run or a remote CDP browser, and a build for such a host
 * fails. Set `enforce: "requests"` only when the browser has no route to your private network.
 */
export interface BrowserPublicNetwork {
  access: "public"
  /** The weakest check that the Definition accepts. Default `"connections"`. `"requests"` accepts checks of request URLs only. */
  enforce?: BrowserNetworkEnforcement
}

/** A Browser Definition: `defineBrowser({ run, viewport, userAgent, network, extensions })`. */
export interface BrowserDefinition<TInput = unknown, TResult = unknown> extends BrowserPageOptions {
  /** Unpacked Chromium extensions for each session that `browser.open()` opens. Only `localBrowser()` can load them. */
  extensions?: BrowserExtensions
  run: BrowserDefinitionRun<TInput, TResult>
}

export type BrowserDefinitionRegistry = Record<
  string,
  BrowserDefinition | (() => Promise<BrowserDefinition | { default?: BrowserDefinition }>)
>

/**
 * Whether this build enables Browser. ViteHub generates it for each build; an unavailable build says why and how to
 * enable Browser.
 */
export type BrowserAvailability =
  | { available: true }
  | { available: false, host?: string, reason: string, fix: string }

/**
 * The driver that Browser Definitions use on a host. `cloudflare` is Browser Run, `local` starts a Chromium on the
 * server (or connects to `BROWSER_CDP_URL` when it is set), and `cdp` connects to the Chromium at `BROWSER_CDP_URL`.
 */
export type BrowserHostDriver = "cdp" | "cloudflare" | "local"

export interface BrowserRuntimeConfig {
  binding: string
  driver?: BrowserHostDriver
  getWorkerEnv?: () => Record<string, unknown> | undefined
  host?: string
}

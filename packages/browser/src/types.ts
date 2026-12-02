import type {
  MaybePromise,
  TraceEvent,
} from "@vite-hub/runtime"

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

export interface BrowserContentOptions {
  /** `"html"` returns the rendered HTML. `"markdown"` returns the page as Markdown, for a model or a search index. Default `"html"`. */
  format?: "html" | "markdown"
}

export interface BrowserFeatures {
  liveHandoff: boolean
}

export type BrowserIsolation = "process" | "provider" | "trusted-host"

export interface BrowserDriverInfo {
  features: BrowserFeatures
  isolation: BrowserIsolation
  name: string
}

export interface BrowserDriverOpenOptions {
  idleTimeoutMs?: number
}

export interface BrowserDriverSession<TConnection = unknown> {
  close(): MaybePromise<void>
  connection: TConnection
  expiresAt?: Date | string
  features?: Partial<BrowserFeatures>
  id: string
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
  expiresAt?: string
  features: BrowserFeatures
  id: string
  provider: string
  state: BrowserSessionState
}

export interface BrowserSessionRef {
  readonly audience: string
  readonly expiresAt: string
  readonly id: string
}

export interface BrowserHandoffOptions {
  audience: string
  mode: "live"
  ttl?: number
}

export interface BrowserClaimOptions {
  audience: string
}

export interface BrowserSession<TConnection = unknown> {
  readonly id: string
  attach<TClient>(controller: BrowserController<TClient, TConnection>): Promise<BrowserControl<TClient>>
  close(): Promise<void>
  handoff(options: BrowserHandoffOptions): Promise<BrowserSessionRef>
  inspect(): BrowserSessionInfo
}

export interface BrowserClient<TConnection = unknown> {
  claim(ref: BrowserSessionRef, options: BrowserClaimOptions): Promise<BrowserSession<TConnection>>
  open(options?: BrowserDriverOpenOptions): Promise<BrowserSession<TConnection>>
}

export interface BrowserPolicy {
  handoffTtl?: number
  idleTimeoutMs?: number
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
  timeoutMs?: number
}

export interface BrowserLocator {
  click(): Promise<void>
  count(): Promise<number>
  fill(value: string): Promise<void>
  inputValue(): Promise<string>
  waitFor(options?: BrowserLocatorWaitOptions): Promise<void>
}

export interface BrowserPageGotoOptions {
  timeoutMs?: number
}

export interface BrowserPage {
  /** Returns the HTML of the page, with the changes that its scripts made. */
  content(): Promise<string>
  goto(url: string, options?: BrowserPageGotoOptions): Promise<void>
  locator(selector: string, options?: BrowserLocatorOptions): BrowserLocator
  press(key: string): Promise<void>
  title(): Promise<string>
}

export interface BrowserPageSession {
  readonly id: string
  readonly page: BrowserPage
  close(): Promise<void>
  inspect(): BrowserSessionInfo
}

export interface BrowserDefinitionBrowser {
  content(input: BrowserActionInput, options?: BrowserContentOptions): Promise<string>
  open(options?: BrowserDriverOpenOptions): Promise<BrowserPageSession>
  run(action: BrowserAction, input: BrowserActionInput): Promise<Response>
}

export interface BrowserDefinitionContext {
  browser: BrowserDefinitionBrowser
}

export type BrowserDefinitionHandler<TInput = unknown, TResult = unknown> = (
  input: TInput,
  context: BrowserDefinitionContext,
) => MaybePromise<TResult>

export interface BrowserDefinition<TInput = unknown, TResult = unknown> {
  run: BrowserDefinitionHandler<TInput, TResult>
}

export type BrowserRunResult = Response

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
  engine: BrowserEngine
  driver?: BrowserHostDriver
  getWorkerEnv?: () => Record<string, unknown> | undefined
  host?: string
}

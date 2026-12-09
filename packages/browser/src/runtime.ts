import { withBrowserTimeout } from "./internal/timeout.ts"
import browserRegistry from "#vitehub/browser/registry"
import availability from "#vitehub/browser/availability"

import { browserProviderError, browserSessionStateError, settleBrowserSession } from "./errors.ts"
import { getViteHubErrorShape, isRuntimeDiagnostic } from "@vite-hub/runtime"
import { browserRunErrors } from "./run-errors.ts"
import { browserUnavailableError } from "./availability.ts"
import { missingProvider } from "./internal/host-provider.ts"
import { cdp } from "./controllers/cdp.ts"
import { browserHandle, readBrowserContent } from "./actions.ts"
import { attachCDPPage } from "./internal/cdp-page.ts"
import { resolveConfiguredClient } from "./internal/configured-client.ts"
import { assertBrowserExtensions } from "./internal/extensions.ts"
import { isRecord } from "@vite-hub/internal/object"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import { browserTestBackend } from "./internal/test-runs.ts"

import type {
  BrowserActionInput,
  BrowserContentOptions,
  BrowserClient,
  BrowserControl,
  BrowserController,
  BrowserDefinition,
  BrowserDefinitionBrowser,
  BrowserDefinitionHandle,
  BrowserExtensions,
  BrowserHandle,
  BrowserPage,
  BrowserPageOptions,
  BrowserPageSession,
  BrowserOpenOptions,
  BrowserSession,
  BrowserSessionResult,
} from "./types.ts"
import type { CDPClient } from "./controllers/cdp.ts"
import type { PlaywrightBrowserConnection } from "./internal/connections.ts"
import type {
  BrowserDefinitionInputArgs,
  BrowserDefinitionName,
  BrowserDefinitionOutput,
  BrowserRegistryDefinition,
} from "./registry-types.ts"
import type { BrowserRunErrorCode } from "./run-errors.ts"
import type { Result, ResultError } from "@vite-hub/runtime"
import type { ViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"

const ATTACH_TIMEOUT_MS = 30_000

async function boundedCleanup(cleanup: Promise<void>, operation = "close the browser after setup failure"): Promise<void> {
  await withBrowserTimeout(cleanup, () => browserProviderError("cdp", operation))
}

function closeErrors(errors: unknown[], message: string): void {
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, message)
}

class ManagedBrowserPageSession<TConnection> implements BrowserPageSession {
  readonly id
  readonly page
  private closed = false
  private closePromise?: Promise<void>

  constructor(
    private readonly providerSession: BrowserSession<TConnection>,
    private readonly control: BrowserControl<CDPClient>,
    page: BrowserPage,
  ) {
    this.id = providerSession.id
    this.page = page
  }

  inspect() {
    return this.providerSession.inspect()
  }

  async close(): Promise<void> {
    if (this.closePromise) return await this.closePromise
    if (this.closed) return
    const closing = (async () => {
      const errors: unknown[] = []
      try {
        await boundedCleanup(this.control.release(), "release the browser controller during session cleanup")
      }
      catch (error) {
        errors.push(error)
      }
      try {
        await boundedCleanup(this.providerSession.close(), "close the browser provider during session cleanup")
      }
      catch (error) {
        errors.push(error)
      }
      if (errors.length === 0) this.closed = true
      closeErrors(errors, "[vitehub:browser] Browser Session controller and provider cleanup failed.")
    })()
    this.closePromise = closing
    try {
      await closing
    }
    finally {
      this.closePromise = undefined
    }
  }
}

interface BrowserDefinitionRuntimeOptions {
  client?: BrowserClient<PlaywrightBrowserConnection>
  controller?: BrowserController<CDPClient, PlaywrightBrowserConnection>
}

class BrowserDefinitionBrowserImpl implements BrowserDefinitionBrowser {
  private readonly sessions: Array<ManagedBrowserPageSession<PlaywrightBrowserConnection>> = []
  private ended = false

  constructor(
    private readonly options: BrowserDefinitionRuntimeOptions,
    private readonly pageOptions: BrowserPageOptions,
    private readonly extensions?: BrowserExtensions,
  ) {}

  content(input: BrowserActionInput, options?: BrowserContentOptions) {
    return readBrowserContent(input, options)
  }

  open(options?: BrowserOpenOptions): BrowserSessionResult<BrowserPageSession> {
    return settleBrowserSession("open a session", () => this.openSession(options))
  }

  private async openSession(options?: BrowserOpenOptions): Promise<BrowserPageSession> {
    this.throwIfEnded()
    const viewport = options?.viewport ?? this.pageOptions.viewport
    const openOptions = { ...(this.extensions ? { extensions: this.extensions } : {}), ...(viewport ? { viewport } : {}), ...options }
    const [openError, providerSession] = await (this.options.client ?? await resolveConfiguredClient()).open(openOptions)
    if (openError) throw openError
    let control: BrowserControl<CDPClient> | undefined
    try {
      this.throwIfEnded()
      const [attachError, attached] = await withBrowserTimeout(
        providerSession.attach(this.options.controller ?? cdp()),
        () => browserErrorDiagnostics.BROWSER_ATTACH_TIMEOUT({ timeoutMs: ATTACH_TIMEOUT_MS }),
        { timeoutMs: ATTACH_TIMEOUT_MS },
      )
      if (attachError) throw attachError
      control = attached
      const { page } = await attachCDPPage(control.client, { ...this.pageOptions, ...(viewport ? { viewport } : {}) })
      this.throwIfEnded()
      const session = new ManagedBrowserPageSession(providerSession, control, page)
      this.sessions.push(session)
      return session
    }
    catch (error) {
      const errors = [error]
      if (control) {
        try {
          await boundedCleanup(control.release(), "release the browser controller after setup failure")
        }
        catch (releaseError) {
          errors.push(releaseError)
        }
      }
      try {
        await boundedCleanup(providerSession.close())
      }
      catch (closeError) {
        errors.push(closeError)
      }
      if (errors.length > 1) {
        throw new AggregateError(errors, "[vitehub:browser] Browser Session setup failed and provider cleanup also failed.")
      }
      throw error
    }
  }

  private throwIfEnded() {
    if (this.ended) throw browserSessionStateError("open", "closed")
  }

  async close(): Promise<void> {
    this.ended = true
    const errors: unknown[] = []
    for (const session of [...this.sessions].reverse()) {
      try {
        await session.close()
      }
      catch (error) {
        errors.push(error)
      }
    }
    closeErrors(errors, "[vitehub:browser] One or more Browser Sessions failed to close.")
  }
}

function isBrowserDefinition(value: unknown): value is BrowserDefinition {
  return isRecord(value) && Object.hasOwn(value, "run") && typeof value.run === "function"
}

function readBrowserDefinition(name: string, loaded: unknown): BrowserDefinition {
  const definition = loaded
    && (typeof loaded === "object" || typeof loaded === "function")
    && "default" in loaded
    && loaded.default
    ? loaded.default
    : loaded
  if (!isBrowserDefinition(definition)) {
    throw browserErrorDiagnostics.BROWSER_R0009({ message: `[vitehub:browser] Browser Definition ${JSON.stringify(name)} must default-export defineBrowser().` })
  }
  return definition
}

const browserDefinitionKeys: ReadonlySet<string> = new Set(["extensions", "run", "userAgent", "viewport"])

function invalidDefinition(reason: string) {
  return browserErrorDiagnostics.BROWSER_DEFINITION_INVALID({ reason })
}

function isViewportSize(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 10_000
}

/**
 * Defines a Browser task from one object: `defineBrowser({ run, viewport, userAgent, extensions })`. `run`
 * receives `(input, { browser })`. The other options apply to each page that `browser.open()` opens.
 */
export function defineBrowser<TInput = unknown, TResult = unknown>(definition: BrowserDefinition<TInput, TResult>): BrowserDefinition<TInput, TResult> {
  if (!isRecord(definition)) throw invalidDefinition("`defineBrowser()` expects one object with `run`.")
  if (Object.hasOwn(definition, "handler")) throw invalidDefinition("`handler` is now `run`. Rename it.")
  const unknownKey = Object.keys(definition).find(key => !browserDefinitionKeys.has(key))
  if (unknownKey) throw invalidDefinition(`\`defineBrowser()\` does not support the "${unknownKey}" option.`)
  if (!Object.hasOwn(definition, "run") || typeof definition.run !== "function") {
    throw invalidDefinition("`defineBrowser()` needs a `run` function.")
  }
  const { extensions, viewport, userAgent } = definition
  if (viewport !== undefined && !(isRecord(viewport) && isViewportSize(viewport.width) && isViewportSize(viewport.height))) {
    throw invalidDefinition("`viewport` must have an integer `width` and `height` from 1 to 10000.")
  }
  if (userAgent !== undefined && (typeof userAgent !== "string" || !userAgent.trim())) {
    throw invalidDefinition("`userAgent` must be a non-empty string.")
  }
  if (extensions !== undefined) assertBrowserExtensions(extensions)
  return definition
}

export async function executeBrowserDefinition<TInput, TResult>(
  definition: BrowserDefinition<TInput, TResult>,
  input: TInput,
  options: BrowserDefinitionRuntimeOptions = {},
): Promise<TResult> {
  const browser = new BrowserDefinitionBrowserImpl(
    options,
    { viewport: definition.viewport, userAgent: definition.userAgent },
    definition.extensions,
  )
  let result: TResult
  try {
    result = await definition.run(input, { browser })
  }
  catch (error) {
    try {
      await browser.close()
    }
    catch (closeError) {
      throw new AggregateError(
        [error, closeError],
        `[vitehub:browser] Browser Definition failed and session cleanup also failed. The Definition failed with: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    throw error
  }
  await browser.close()
  return result
}

function snapshotTestInput(input: unknown): unknown {
  try {
    return structuredClone(input)
  }
  catch {
    return input
  }
}

async function runTestBrowserDefinition(test: ViteHubTestMode, name: string, input: unknown): Promise<Result<unknown, BrowserRunErrorCode>> {
  const { runs, scripts } = browserTestBackend(test)
  runs.push({ browser: name, input: snapshotTestInput(input) })
  const run = scripts.get(name)
  if (!run) {
    return [browserRunErrors.BROWSER_UNAVAILABLE({
      reason: "Tests start no Chromium.",
      fix: `Set the result of this Definition in the test with \`hub.setBrowser(${JSON.stringify(name)}, input => result)\` from \`vite-hub/test\`.`,
    }), undefined]
  }
  try {
    return [undefined, await run(input)]
  }
  catch (cause) {
    return [browserRunErrors.BROWSER_RUN_FAILED({ name, cause }), undefined]
  }
}

async function runBrowserDefinition(name: string, input?: unknown): Promise<Result<unknown, BrowserRunErrorCode>> {
  const test = getViteHubTestMode()
  if (!test && !availability.available) return unavailableResult(browserUnavailableError())
  const entry = Object.hasOwn(browserRegistry, name) ? browserRegistry[name] : undefined
  if (!entry) return [browserRunErrors.BROWSER_DEFINITION_NOT_FOUND({ name }), undefined]
  if (test) return await runTestBrowserDefinition(test, name, input)

  let loaded: unknown
  try {
    loaded = typeof entry === "function" ? await entry() : entry
  }
  catch (cause) {
    return [browserRunErrors.BROWSER_RUN_FAILED({ name, cause }), undefined]
  }

  try {
    return [undefined, await executeBrowserDefinition(readBrowserDefinition(name, loaded), input)]
  }
  catch (error) {
    const setup = browserRunErrors.BROWSER_SESSION_FAILED.is(error) ? error.cause : error
    if (getViteHubErrorShape(setup)?.code === "BROWSER_UNAVAILABLE") return unavailableResult(setup)
    if (isRuntimeDiagnostic(setup) && setup.code === "BROWSER_CDP_URL_REQUIRED") {
      const { host, reason, fix } = missingProvider()
      return [browserRunErrors.BROWSER_UNAVAILABLE({ ...(host ? { host } : {}), reason, fix, cause: setup }), undefined]
    }
    return [browserRunErrors.BROWSER_RUN_FAILED({ name, cause: error }), undefined]
  }
}

/**
 * The Browser of this build. Each action loads one page and returns `[error, data]`: bytes for `screenshot` and `pdf`,
 * text for `content` and `markdown`, and JSON data for the others. An action that `capabilities.actions` lacks, such as
 * `json` off Cloudflare, returns `BROWSER_OPERATION_UNSUPPORTED`. A failure returns `BROWSER_CONTENT_FAILED` with the
 * driver error in `error.cause`.
 *
 * With a name, the handle also runs the Browser Definition in `server/browsers/<name>.ts`:
 *
 * ```ts
 * const [error, html] = await useBrowser("render-page").run({ url })
 * const [shotError, png] = await useBrowser().screenshot("https://example.com")
 * ```
 */
export function useBrowser(): BrowserHandle
export function useBrowser<const TName extends BrowserDefinitionName>(name: TName): BrowserDefinitionHandle<
  BrowserDefinitionInputArgs<BrowserRegistryDefinition<TName>>,
  BrowserDefinitionOutput<BrowserRegistryDefinition<TName>>
>
export function useBrowser<TName extends string>(name: string extends TName ? TName : never): BrowserDefinitionHandle
export function useBrowser(name?: string): BrowserHandle | BrowserDefinitionHandle {
  if (name === undefined) return browserHandle
  return Object.freeze({
    ...actionsOf(browserHandle),
    get capabilities() {
      return browserHandle.capabilities
    },
    name,
    run: (input?: unknown) => runBrowserDefinition(name, input),
  })
}

function actionsOf(handle: BrowserHandle): Omit<BrowserHandle, "capabilities"> {
  return {
    accessibilityTree: input => handle.accessibilityTree(input),
    content: input => handle.content(input),
    json: input => handle.json(input),
    links: input => handle.links(input),
    markdown: input => handle.markdown(input),
    pdf: input => handle.pdf(input),
    scrape: input => handle.scrape(input),
    screenshot: input => handle.screenshot(input),
    snapshot: input => handle.snapshot(input),
  }
}

function unavailableResult(error: unknown): [ResultError<"BROWSER_UNAVAILABLE">, undefined] {
  const details = getViteHubErrorShape(error)?.details
  const read = (key: string) => isRecord(details) && typeof details[key] === "string" ? details[key] : undefined
  const host = read("host")
  return [browserRunErrors.BROWSER_UNAVAILABLE({ ...(host ? { host } : {}), reason: read("reason") ?? "", fix: read("fix") ?? "", cause: error }), undefined]
}

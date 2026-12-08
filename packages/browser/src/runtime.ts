import { withBrowserTimeout } from "./internal/timeout.ts"
import browserRegistry from "#vitehub/browser/registry"
import availability from "#vitehub/browser/availability"

import { browserProviderError, browserSessionStateError } from "./errors.ts"
import { getViteHubErrorShape, isRuntimeDiagnostic } from "@vite-hub/runtime"
import { browserRunErrors } from "./run-errors.ts"
import { browserUnavailableError } from "./availability.ts"
import { missingProvider } from "./internal/host-provider.ts"
import { cdp } from "./controllers/cdp.ts"
import { runBrowserContent } from "./actions.ts"
import { attachCDPPage } from "./internal/cdp-page.ts"
import { resolveConfiguredClient } from "./internal/configured-client.ts"
import { assertBrowserExtensions } from "./internal/extensions.ts"
import { isRecord } from "@vite-hub/internal/object"

import type {
  BrowserActionInput,
  BrowserContentOptions,
  BrowserClient,
  BrowserControl,
  BrowserController,
  BrowserDefinition,
  BrowserDefinitionBrowser,
  BrowserExtensions,
  BrowserPage,
  BrowserPageOptions,
  BrowserPageSession,
  BrowserOpenOptions,
  BrowserSession,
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

  async content(input: BrowserActionInput, options?: BrowserContentOptions): Promise<string> {
    const [error, content] = await runBrowserContent(input, options)
    if (error) throw error
    return content
  }

  open(options?: BrowserOpenOptions): Promise<BrowserPageSession> {
    const opening = this.openSession(options)
    void opening.catch(() => {})
    return opening
  }

  private async openSession(options?: BrowserOpenOptions): Promise<BrowserPageSession> {
    this.throwIfEnded()
    const viewport = options?.viewport ?? this.pageOptions.viewport
    const openOptions = { ...(this.extensions ? { extensions: this.extensions } : {}), ...(viewport ? { viewport } : {}), ...options }
    const providerSession = await (this.options.client ?? await resolveConfiguredClient()).open(openOptions)
    let control: BrowserControl<CDPClient> | undefined
    try {
      this.throwIfEnded()
      control = await withBrowserTimeout(
        providerSession.attach(this.options.controller ?? cdp()),
        () => browserErrorDiagnostics.BROWSER_ATTACH_TIMEOUT({ timeoutMs: ATTACH_TIMEOUT_MS }),
        { timeoutMs: ATTACH_TIMEOUT_MS },
      )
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
  return isRecord(value) && Object.hasOwn(value, "handler") && typeof value.handler === "function"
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

const browserDefinitionKeys: ReadonlySet<string> = new Set(["extensions", "handler", "userAgent", "viewport"])

function invalidDefinition(reason: string) {
  return browserErrorDiagnostics.BROWSER_DEFINITION_INVALID({ reason })
}

function isViewportSize(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 10_000
}

/**
 * Defines a Browser task from one object: `defineBrowser({ handler, viewport, userAgent, extensions })`. The handler
 * receives `(input, { browser })`. The other options apply to each page that `browser.open()` opens.
 */
export function defineBrowser<TInput = unknown, TResult = unknown>(definition: BrowserDefinition<TInput, TResult>): BrowserDefinition<TInput, TResult> {
  if (!isRecord(definition)) throw invalidDefinition("`defineBrowser()` expects one object with `handler`.")
  const unknownKey = Object.keys(definition).find(key => !browserDefinitionKeys.has(key))
  if (unknownKey) throw invalidDefinition(`\`defineBrowser()\` does not support the "${unknownKey}" option.`)
  if (!Object.hasOwn(definition, "handler") || typeof definition.handler !== "function") {
    throw invalidDefinition("`defineBrowser()` needs a `handler` function.")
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
    result = await definition.handler(input, { browser })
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

/**
 * Run a Browser Definition by its name. `data` is the value that the handler returned, such as a string or a `Response`.
 * It never throws. An unknown name returns `BROWSER_DEFINITION_NOT_FOUND`, a build or host without a Browser driver
 * returns `BROWSER_UNAVAILABLE`, and an import, handler, or provider failure returns `BROWSER_RUN_FAILED`.
 */
export function runBrowser<const TName extends BrowserDefinitionName>(
  name: TName,
  ...args: BrowserDefinitionInputArgs<BrowserRegistryDefinition<TName>>
): Promise<Result<BrowserDefinitionOutput<BrowserRegistryDefinition<TName>>, BrowserRunErrorCode>>
export function runBrowser<TName extends string>(
  name: string extends TName ? TName : never,
  input?: unknown,
): Promise<Result<unknown, BrowserRunErrorCode>>
export async function runBrowser(name: string, input?: unknown): Promise<Result<unknown, BrowserRunErrorCode>> {
  if (!availability.available) return unavailableResult(browserUnavailableError())
  const entry = Object.hasOwn(browserRegistry, name) ? browserRegistry[name] : undefined
  if (!entry) return [browserRunErrors.BROWSER_DEFINITION_NOT_FOUND({ name }), undefined]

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
    if (getViteHubErrorShape(error)?.code === "BROWSER_UNAVAILABLE") return unavailableResult(error)
    if (isRuntimeDiagnostic(error) && error.code === "BROWSER_CDP_URL_REQUIRED") {
      const { host, reason, fix } = missingProvider()
      return [browserRunErrors.BROWSER_UNAVAILABLE({ ...(host ? { host } : {}), reason, fix, cause: error }), undefined]
    }
    return [browserRunErrors.BROWSER_RUN_FAILED({ name, cause: error }), undefined]
  }
}

function unavailableResult(error: unknown): [ResultError<"BROWSER_UNAVAILABLE">, undefined] {
  const details = getViteHubErrorShape(error)?.details
  const read = (key: string) => isRecord(details) && typeof details[key] === "string" ? details[key] : undefined
  const host = read("host")
  return [browserRunErrors.BROWSER_UNAVAILABLE({ ...(host ? { host } : {}), reason: read("reason") ?? "", fix: read("fix") ?? "", cause: error }), undefined]
}

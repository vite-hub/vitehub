import { browserErrorDiagnostics } from "../error-diagnostics.ts"
import { browserProviderError, browserSessionStateError, settleBrowserSession } from "../errors.ts"
import { cdp } from "../controllers/cdp.ts"
import { attachCDPPage } from "./cdp-page.ts"
import { getCloudflareTerminator } from "./connections.ts"
import { withBrowserTimeout } from "./timeout.ts"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import type { Result } from "@vite-hub/runtime"
import type { CDPClient } from "../controllers/cdp.ts"
import type {
  BrowserActionErrorCode,
  BrowserActionInput,
  BrowserClient,
  BrowserContentOptions,
  BrowserControl,
  BrowserController,
  BrowserDefinition,
  BrowserDefinitionBrowser,
  BrowserExtensions,
  BrowserNetworkEnforcement,
  BrowserOpenOptions,
  BrowserPage,
  BrowserPageOptions,
  BrowserPageSession,
  BrowserSession,
  BrowserSessionResult,
} from "../types.ts"
import type { PlaywrightBrowserConnection } from "./connections.ts"
import type { BrowserCapabilities } from "./capabilities.ts"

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
    private readonly checksRequests: boolean,
  ) {
    this.id = providerSession.id
    this.page = page
  }

  inspect() {
    if (this.checksRequests) return { ...this.providerSession.inspect(), networkEnforcement: "requests" as const }
    return this.providerSession.inspect()
  }

  async close(): Promise<void> {
    if (this.closePromise) return await this.closePromise
    if (this.closed) return
    const closing = (async () => {
      const errors: unknown[] = []
      const terminate = getCloudflareTerminator(this.control.client)
      if (terminate) {
        await boundedCleanup(terminate(), "terminate the browser session during cleanup").catch(() => {})
      }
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

/** Where a Definition run opens its sessions and reads `browser.content()`. */
export interface DefinitionRunTarget {
  readonly capabilities?: BrowserCapabilities | undefined
  client: () => Promise<BrowserClient<PlaywrightBrowserConnection>>
  content: (input: BrowserActionInput, options?: BrowserContentOptions) => Promise<Result<string, BrowserActionErrorCode>>
  controller?: BrowserController<CDPClient, PlaywrightBrowserConnection>
}

class BrowserDefinitionBrowserImpl implements BrowserDefinitionBrowser {
  private readonly sessions: Array<ManagedBrowserPageSession<PlaywrightBrowserConnection>> = []
  private ended = false

  constructor(
    private readonly options: DefinitionRunTarget,
    private readonly pageOptions: BrowserPageOptions & { network?: "any" | "public" },
    private readonly extensions?: BrowserExtensions,
    private readonly enforce: BrowserNetworkEnforcement = "connections",
  ) {}

  content(input: BrowserActionInput, options?: BrowserContentOptions) {
    if (this.pageOptions.network === "public") {
      const error = unsupportedOperation("BROWSER", this.options.capabilities ?? { actions: [] }, "actions", "`browser.content()` loads the page outside the Browser Session, so it cannot enforce `network: \"public\"`. Use `browser.open()` and `page.goto(url)`.")
      return Promise.resolve<Result<string, BrowserActionErrorCode>>([error, undefined])
    }
    return this.options.content(input, options)
  }

  open(options?: BrowserOpenOptions): BrowserSessionResult<BrowserPageSession> {
    return settleBrowserSession("open a session", () => this.openSession(options))
  }

  private async openSession(options?: BrowserOpenOptions): Promise<BrowserPageSession> {
    this.throwIfEnded()
    const { network: requestedNetwork, ...sessionOptions } = options ?? {}
    const viewport = options?.viewport ?? this.pageOptions.viewport
    const network = this.pageOptions.network === "public" || requestedNetwork === "public" ? "public" : undefined
    const require = network ? [...new Set([...(options?.require ?? []), "fullChromium" as const])] : options?.require
    const client = await this.options.client()
    const checksConnections = network === "public" && client.capabilities.publicNetwork.includes("connections")
    const checksRequests = network === "public" && !checksConnections && client.capabilities.publicNetwork.includes("requests")
    if (network && this.enforce === "connections" && !checksConnections) {
      const requestOption = checksRequests ? " If the browser has no route to your private network, accept checks of request URLs only with `network: { access: \"public\", enforce: \"requests\" }`." : ""
      throw unsupportedOperation("BROWSER", client.capabilities, "publicNetwork", `The Definition sets \`network: "public"\`, which needs a check of each connection, but this driver checks request URLs at most. Use \`localBrowser()\` on a Node or Docker host.${requestOption}`)
    }
    if (network && !checksConnections && !checksRequests) throw unsupportedOperation("BROWSER", client.capabilities, "publicNetwork")
    const driverNetwork = checksConnections ? network : network ? undefined : requestedNetwork
    const openOptions = { ...(this.extensions ? { extensions: this.extensions } : {}), ...(viewport ? { viewport } : {}), ...sessionOptions, ...(driverNetwork ? { network: driverNetwork } : {}), ...(require ? { require } : {}) }
    const [openError, providerSession] = await client.open(openOptions)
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
      const { page } = await attachCDPPage(control.client, { ...this.pageOptions, ...(network ? { network } : {}), ...(viewport ? { viewport } : {}) })
      this.throwIfEnded()
      const session = new ManagedBrowserPageSession(providerSession, control, page, checksRequests)
      this.sessions.push(session)
      return session
    }
    catch (error) {
      const errors = [error]
      if (control) {
        const terminate = getCloudflareTerminator(control.client)
        if (terminate) {
          await boundedCleanup(terminate(), "terminate the browser session after setup failure").catch(() => {})
        }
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
    const results = await Promise.allSettled([...this.sessions].reverse().map(session => session.close()))
    const errors = results.flatMap(result => result.status === "rejected" ? [result.reason] : [])
    closeErrors(errors, "[vitehub:browser] One or more Browser Sessions failed to close.")
  }
}

export async function runDefinition<TInput, TResult>(
  definition: BrowserDefinition<TInput, TResult>,
  input: TInput,
  options: DefinitionRunTarget,
): Promise<TResult> {
  const { network } = definition
  const browser = new BrowserDefinitionBrowserImpl(
    options,
    { network: typeof network === "object" ? network.access : network, userAgent: definition.userAgent, viewport: definition.viewport },
    definition.extensions,
    typeof network === "object" ? network.enforce : undefined,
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

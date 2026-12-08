import { runtimeBinding } from "./internal/runtime-binding.ts"
import availability from "#vitehub/browser/availability"
import runtimeConfig from "#vitehub/browser/runtime"

import { browserActionsUnavailableError, browserUnavailableError } from "./availability.ts"
import { activeBrowserDriver, isCloudflareBrowserHost } from "./internal/host-provider.ts"
export { isBrowserAvailable } from "./availability.ts"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"
import { createBrowserActions } from "./internal/browser-actions.ts"
import { cdpBrowserCapabilities, cloudflareBrowserCapabilities, localBrowserCapabilities } from "./internal/capabilities.ts"
import { resolveHostClient, usesBrowserRun } from "./internal/host-client.ts"

import type { Result } from "@vite-hub/runtime"
import type { BrowserActionTarget, BrowserRunBinding } from "./internal/browser-actions.ts"
import type { BrowserCapabilities } from "./internal/capabilities.ts"
import type {
  BrowserActionErrorCode,
  BrowserActionInput,
  BrowserContentOptions,
  BrowserHandle,
} from "./types.ts"

async function resolveBinding(): Promise<BrowserRunBinding> {
  const bindingOption = runtimeConfig.binding
  if (!availability.available || runtimeConfig.driver !== "cloudflare" || !bindingOption) throw browserUnavailableError()
  const binding = await runtimeBinding(bindingOption)
  if (!binding || typeof (binding as BrowserRunBinding).quickAction !== "function") {
    if (!isCloudflareBrowserHost()) throw browserActionsUnavailableError()
    throw browserErrorDiagnostics.BROWSER_BINDING_MISSING({ binding: bindingOption })
  }
  return binding as BrowserRunBinding
}

const driverCapabilities: Readonly<Record<string, BrowserCapabilities>> = {
  cdp: cdpBrowserCapabilities,
  cloudflare: cloudflareBrowserCapabilities,
  local: localBrowserCapabilities,
}

async function connect(): Promise<BrowserActionTarget> {
  if (!availability.available) throw browserUnavailableError()
  if (!runtimeConfig.driver) throw browserActionsUnavailableError()
  return usesBrowserRun()
    ? { binding: await resolveBinding(), kind: "browser-run" }
    : { client: await resolveHostClient(), kind: "page" }
}

const browserHandle: BrowserHandle = createBrowserActions({
  get capabilities() {
    const driver = activeBrowserDriver()
    return availability.available && driver && Object.hasOwn(driverCapabilities, driver) ? driverCapabilities[driver] : undefined
  },
  connect,
})

/**
 * The Browser of this build. Each action loads one page and returns `[error, data]`: bytes for `screenshot` and `pdf`,
 * text for `content` and `markdown`, and JSON data for the others. Every driver runs the actions in `capabilities.actions`:
 * Browser Run runs them as quick actions, and local Chromium and CDP load the page in a session. A failure returns
 * `BROWSER_CONTENT_FAILED` with the provider error in `error.cause`. An action that `capabilities.actions` lacks, such
 * as `json` off Cloudflare, returns `BROWSER_OPERATION_UNSUPPORTED`.
 */
export function useBrowser(): BrowserHandle {
  return browserHandle
}

/**
 * Read a page as HTML, or as Markdown with `{ format: "markdown" }`, on any Browser driver.
 * A failed request returns `BROWSER_CONTENT_FAILED`: inspect `error.cause` on the server for the provider diagnostics or underlying error.
 */
export async function runBrowserContent(
  input: BrowserActionInput,
  options: BrowserContentOptions = {},
): Promise<Result<string, BrowserActionErrorCode>> {
  return options.format === "markdown" ? await browserHandle.markdown(input) : await browserHandle.content(input)
}

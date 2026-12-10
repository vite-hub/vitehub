import { runtimeBinding } from "./internal/runtime-binding.ts"
import availability from "#vitehub/browser/availability"
import runtimeConfig from "#vitehub/browser/runtime"

import { browserActionsUnavailableError, browserUnavailableError } from "./availability.ts"
import { activeBrowserDriver, isCloudflareBrowserHost, usesBrowserSidecar } from "./internal/host-provider.ts"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"
import { createBrowserActions } from "./internal/browser-actions.ts"
import { cdpBrowserCapabilities, cdpSidecarBrowserCapabilities, cloudflareBrowserCapabilities, localBrowserCapabilities } from "./internal/capabilities.ts"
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

export const browserHandle: BrowserHandle = createBrowserActions({
  get capabilities() {
    const driver = activeBrowserDriver()
    if (availability.available && driver === "cdp" && usesBrowserSidecar()) return cdpSidecarBrowserCapabilities
    return availability.available && driver && Object.hasOwn(driverCapabilities, driver) ? driverCapabilities[driver] : undefined
  },
  connect,
})

export async function readBrowserContent(
  input: BrowserActionInput,
  options: BrowserContentOptions = {},
): Promise<Result<string, BrowserActionErrorCode>> {
  return options.format === "markdown" ? await browserHandle.markdown(input) : await browserHandle.content(input)
}

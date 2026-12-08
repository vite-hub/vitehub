import { ViteHubError } from "@vite-hub/runtime"
import availability from "#vitehub/browser/availability"
import runtimeConfig from "#vitehub/browser/runtime"

import { browserCdpUrlVariable, hasBrowserRunBinding, missingProvider } from "./internal/host-provider.ts"

/**
 * Returns `true` when Browser is enabled and a driver is configured. Local Chromium discovery runs when opening a session.
 */
export function isBrowserAvailable(): boolean {
  if (!availability.available) return false
  if (runtimeConfig.driver === "cloudflare") return hasBrowserRunBinding()
  if (runtimeConfig.driver === "cdp") return Boolean(globalThis.process?.env?.[browserCdpUrlVariable]?.trim())
  return runtimeConfig.driver === "local"
}

export function browserUnavailableError(): ViteHubError<"BROWSER_UNAVAILABLE"> {
  const { host, reason, fix } = availability.available ? missingProvider() : availability
  return new ViteHubError(
    "BROWSER_UNAVAILABLE",
    `[vitehub:browser] Browser is not available${host ? ` on the ${host} host` : ""}. ${reason} ${fix}`,
    { details: { ...(host ? { host } : {}), reason, fix } },
  )
}

export function browserActionsUnavailableError(): ViteHubError<"BROWSER_UNAVAILABLE"> {
  const host = runtimeConfig.host
  const reason = `Quick Browser actions, such as \`runBrowserContent()\` and \`useBrowser().screenshot()\`, use Cloudflare Browser Run, which the ${host ?? "current"} host does not have.`
  const fix = "On this host, open the page in a Browser Definition, run it with `runBrowser()`, and set `BROWSER_CDP_URL` or `BROWSER_EXECUTABLE_PATH`. To use quick actions, build with `host: \"cloudflare\"`."
  return new ViteHubError(
    "BROWSER_UNAVAILABLE",
    `[vitehub:browser] Browser quick actions are not available${host ? ` on the ${host} host` : ""}. ${reason} ${fix}`,
    { details: { ...(host ? { host } : {}), reason, fix } },
  )
}

import { browserErrorDiagnostics } from "../error-diagnostics.ts"
import { cdpBrowser } from "../drivers/cdp.ts"
import { localBrowser } from "#vitehub/browser/local"

import type { BrowserDriver } from "../types.ts"
import type { CDPBrowserConnection } from "./connections.ts"

/**
 * The driver of Browser Definitions on a Node.js host. `BROWSER_CDP_URL` connects to a remote Chromium, with
 * `BROWSER_CDP_TOKEN` as its bearer token when it is set, and `BROWSER_CDP_PUBLIC_NETWORK=requests` to accept
 * `network: "public"` with request checks only. Without the URL,
 * `local` starts a Chromium on this server, and `cdp` fails with the fix. `BROWSER_SANDBOX=false` runs the local
 * Chromium without its sandbox.
 */
export function hostBrowserDriver(
  driver: "cdp" | "local",
  env: Record<string, string | undefined> = process.env,
): BrowserDriver<CDPBrowserConnection> {
  const url = env.BROWSER_CDP_URL?.trim()
  if (url) {
    const publicNetwork = env.BROWSER_CDP_PUBLIC_NETWORK?.trim()
    if (publicNetwork && publicNetwork !== "requests") throw browserErrorDiagnostics.BROWSER_CDP_PUBLIC_NETWORK_INVALID()
    return cdpBrowser({ url, token: env.BROWSER_CDP_TOKEN, ...(publicNetwork === "requests" ? { publicNetwork } : {}) })
  }
  if (driver === "cdp") {
    throw browserErrorDiagnostics.BROWSER_CDP_URL_REQUIRED()
  }
  const sandbox = env.BROWSER_SANDBOX?.trim().toLowerCase()
  return localBrowser({ executablePath: env.BROWSER_EXECUTABLE_PATH?.trim() || undefined, sandbox: sandbox !== "false" && sandbox !== "0" })
}

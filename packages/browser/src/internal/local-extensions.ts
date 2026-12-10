/*
 * Confirms that the local Chromium profile enabled every requested extension.
 * The check uses a temporary browser-owned page, never a site or an extension page.
 */
import { resolve } from "node:path"
import { isRecord } from "@vite-hub/internal/object"
import { cdp } from "../controllers/cdp.ts"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { localBrowserCapabilities } from "./capabilities.ts"
import { attachCDPPage } from "./cdp-page.ts"
import { withBrowserTimeout } from "./timeout.ts"

import type { BrowserControllerContext } from "../types.ts"
import type { CDPBrowserConnection } from "./connections.ts"

const readExtensions = `new Promise(resolve => {
  if (!globalThis.chrome?.developerPrivate) return resolve(null);
  chrome.developerPrivate.getExtensionsInfo({}, extensions => resolve(extensions?.map(({ path, state }) => ({ path, state }))));
})`

export async function confirmLocalExtensions(connection: CDPBrowserConnection, context: BrowserControllerContext, paths: string[], timeoutMs: number): Promise<void> {
  const unsupported = () => unsupportedOperation("BROWSER", localBrowserCapabilities, "extensions", "Local Chromium did not confirm that all requested extensions loaded.")
  const lease = await cdp().attach(connection, context)
  try {
    await withBrowserTimeout((async () => {
      const { targetId } = await lease.client.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })
      try {
        const { page } = await attachCDPPage({ ...lease.client, preferredTargetId: targetId })
        await page.goto("chrome://extensions/", { timeout: `${timeoutMs}ms` })
        const extensions = await page.evaluate(readExtensions)
        const loaded = Array.isArray(extensions)
          ? extensions.flatMap(extension => isRecord(extension) && extension.state === "ENABLED" && typeof extension.path === "string" ? [resolve(extension.path)] : [])
          : []
        if (!paths.every(path => loaded.includes(path))) throw unsupported()
      }
      finally {
        await lease.client.send("Target.closeTarget", { targetId })
      }
    })(), unsupported, { timeoutMs })
  }
  catch {
    throw unsupported()
  }
  finally {
    await lease.release()
  }
}

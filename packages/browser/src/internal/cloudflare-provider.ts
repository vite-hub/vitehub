import { unsupportedOperation } from "@vite-hub/runtime/capabilities"
import { parseDuration } from "@vite-hub/runtime/duration"

import { browserErrorDiagnostics } from "../error-diagnostics.ts"
import { browserProviderError } from "../errors.ts"
import { cloudflareBrowserCapabilities } from "./capabilities.ts"
import { cloudflareBrowserTerminated } from "./connections.ts"
import { fitsKitesurfViewport } from "./kitesurf.ts"
import { runtimeBinding } from "./runtime-binding.ts"

import type { BrowserDriver, BrowserDriverOpenOptions } from "../types.ts"
import type { CloudflareBrowserBindingConnection } from "./connections.ts"

interface CloudflareBrowserHandle {
  close(): Promise<void>
  newBrowserCDPSession(): Promise<{
    detach(): Promise<void>
    send(method: string): Promise<unknown>
  }>
}

export interface CloudflarePlaywrightDriver {
  acquire(binding: unknown, options?: { keep_alive?: number }): Promise<{ sessionId: string }>
  connect(binding: unknown, sessionId: string): Promise<CloudflareBrowserHandle>
}

export interface CloudflareBrowserOptions {
  binding?: string | unknown
  driver?: CloudflarePlaywrightDriver
  resolveBinding?: (name: string) => unknown | Promise<unknown>
}

export type LoadCloudflarePlaywright = () => Promise<CloudflarePlaywrightDriver>

function fitsKitesurf({ idleTimeout, require = [], viewport }: BrowserDriverOpenOptions): boolean {
  return idleTimeout === undefined && require.length === 0 && (!viewport || fitsKitesurfViewport(viewport))
}

export function createCloudflareBrowser(
  options: CloudflareBrowserOptions,
  loadCloudflarePlaywright: LoadCloudflarePlaywright,
): BrowserDriver<CloudflareBrowserBindingConnection> {
  if (Object.hasOwn(options, "engine")) {
    throw browserErrorDiagnostics.BROWSER_B0002({ message: "[vitehub:browser] cloudflareBrowser() has no `engine` option. The driver picks the engine for each session." })
  }
  const bindingOption = options.binding ?? "BROWSER"
  return {
    capabilities: cloudflareBrowserCapabilities,
    features: {
      liveHandoff: true,
    },
    isolation: "provider",
    name: "cloudflare",
    async open(openOptions = {}) {
      const keepAlive = openOptions.idleTimeout === undefined ? undefined : parseDuration(openOptions.idleTimeout, "idleTimeout")
      if (openOptions.network === "public") throw unsupportedOperation("BROWSER", this.capabilities, "publicNetwork", "Use a Browser Definition to install request checks on Cloudflare Browser Run.")
      const binding = typeof bindingOption === "string"
        ? await options.resolveBinding?.(bindingOption) ?? await runtimeBinding(bindingOption)
        : bindingOption
      if (typeof (binding as { fetch?: unknown } | null | undefined)?.fetch !== "function") {
        throw browserErrorDiagnostics.BROWSER_BINDING_MISSING({ binding: String(bindingOption) })
      }
      if (fitsKitesurf(openOptions)) {
        return {
          close() {},
          connection: {
            binding,
            engine: "kitesurf",
            kind: "cloudflare-binding",
          },
          features: { liveHandoff: false },
          id: crypto.randomUUID(),
        }
      }
      const driver = options.driver || await loadCloudflarePlaywright()
      let acquired: { sessionId: string }
      try {
        acquired = keepAlive !== undefined
          ? await driver.acquire(binding, { keep_alive: keepAlive })
          : await driver.acquire(binding)
      }
      catch (error) {
        throw browserProviderError("cloudflare", "acquire a Browser Run session", { cause: error })
      }
      if (!acquired || !isCloudflareSessionId(acquired.sessionId)) {
        throw browserProviderError("cloudflare", "acquire a Browser Run session", { cause: "Cloudflare Browser Run returned an invalid session id." })
      }
      let closed = false
      const connection: CloudflareBrowserBindingConnection = {
        binding,
        kind: "cloudflare-binding",
        sessionId: acquired.sessionId,
      }
      return {
        async close() {
          if (closed) return
          if (connection[cloudflareBrowserTerminated]) {
            closed = true
            return
          }
          try {
            const browser = await driver.connect(binding, acquired.sessionId)
            const cdp = await browser.newBrowserCDPSession()
            await cdp.send("Browser.close")
            connection[cloudflareBrowserTerminated] = true
            closed = true
          }
          catch (error) {
            throw browserProviderError("cloudflare", "terminate a Browser Run session", { cause: error })
          }
        },
        connection,
        id: acquired.sessionId,
      }
    },
  }
}

function isCloudflareSessionId(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && isWellFormedUnicode(value)
    && value !== "."
    && value !== ".."
    && !/[\\/?#%\s\p{Cc}]/u.test(value)
}

function isWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const codeUnit = value.charCodeAt(index)
    if (codeUnit >= 0xD800 && codeUnit <= 0xDBFF) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return false
      index++
    }
    else if (codeUnit >= 0xDC00 && codeUnit <= 0xDFFF) {
      return false
    }
  }
  return true
}

export type { CloudflareBrowserBindingConnection } from "../internal/connections.ts"

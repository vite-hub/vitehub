import { isPlainObject } from "@vite-hub/internal/object"
import { getViteHubErrorShape, parseDuration } from "@vite-hub/runtime"
import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { cdp } from "../controllers/cdp.ts"
import { browserErrorDiagnostics } from "../error-diagnostics.ts"
import { browserProviderError } from "../errors.ts"
import { cdpBrowserCapabilities, cdpSidecarBrowserCapabilities } from "../internal/capabilities.ts"
import { attachManagedCDP } from "../internal/connections.ts"
import { withBrowserTimeout } from "../internal/timeout.ts"

import type { CDPClient } from "../controllers/cdp.ts"
import type { CDPBrowserConnection } from "../internal/connections.ts"
import type { BrowserControllerLease, BrowserDriver } from "../types.ts"

export interface CDPBrowserOptions {
  /**
   * The Chromium to connect to. A `ws://` or `wss://` URL is the browser WebSocket, such as a Browserless URL with its
   * token. An `http://` or `https://` URL is a Chromium that runs with `--remote-debugging-port`.
   */
  url: string
  /** A bearer token for the Chromium. ViteHub sends it as `Authorization: Bearer` on the HTTP and WebSocket requests. */
  token?: string
  /**
   * `"vitehub-sidecar"` when the URL is a ViteHub Browser sidecar from `startBrowserSidecar()`. Its Chromium sends every
   * connection through the ViteHub egress proxy, so `open({ network: "public" })` checks each connection. The session
   * first asks the sidecar to confirm it, and fails with `BROWSER_SIDECAR_UNAVAILABLE` when it does not.
   */
  egress?: "vitehub-sidecar"
}

function readUrl(value: unknown): URL {
  const text = typeof value === "string" ? value.trim() : ""
  const url = URL.canParse(text) ? new URL(text) : undefined
  if (!url || !["http:", "https:", "ws:", "wss:"].includes(url.protocol)) {
    throw browserErrorDiagnostics.BROWSER_CDP_URL_INVALID()
  }
  return url
}

function readTokenHeaders(value: string | undefined): Record<string, string> | undefined {
  const token = value?.trim()
  if (!token) return undefined
  try {
    return Object.fromEntries(new Headers({ Authorization: `Bearer ${token}` }))
  }
  catch {
    throw browserErrorDiagnostics.BROWSER_CDP_TOKEN_INVALID()
  }
}

function devtoolsUrl(base: URL, path: string): URL {
  const url = new URL(base)
  url.pathname = `${base.pathname.replace(/\/$/, "")}${path}`
  return url
}

async function readJson(response: Response, operation: string): Promise<Record<string, unknown>> {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {})
    throw browserProviderError("cdp", operation, { status: response.status })
  }
  const value: unknown = await response.json()
  if (!isPlainObject(value)) throw browserProviderError("cdp", operation)
  return value
}

const hostCheckRejection = "Host header is specified and is not an IP address or localhost."

async function readVersion(base: URL, headers: Record<string, string> | undefined): Promise<Record<string, unknown> | "host refused"> {
  const operation = "read the CDP version endpoint"
  const abort = new AbortController()
  return await withBrowserTimeout(
    fetch(devtoolsUrl(base, "/json/version"), { headers, signal: abort.signal }).then(async (response) => {
      if (response.status === 500 && (await response.clone().text()).trim() === hostCheckRejection) return "host refused"
      return await readJson(response, operation)
    }),
    () => browserProviderError("cdp", operation),
    { onTimeout: error => abort.abort(error) },
  )
}

async function readVersionByAddress(endpoint: URL, headers: Record<string, string> | undefined): Promise<{ base: URL, version: Record<string, unknown> }> {
  const operation = "read the CDP version endpoint"
  const abort = new AbortController()
  return await withBrowserTimeout(
    (async () => {
      const { lookup } = await import("node:dns/promises")
      for (const { address, family } of await lookup(endpoint.hostname, { all: true })) {
        const base = new URL(endpoint)
        base.hostname = family === 6 ? `[${address}]` : address
        const response = await fetch(devtoolsUrl(base, "/json/version"), { headers, signal: abort.signal }).catch(() => undefined)
        if (response) return { base, version: await readJson(response, operation) }
      }
      throw browserProviderError("cdp", operation)
    })(),
    () => browserProviderError("cdp", operation),
    { onTimeout: error => abort.abort(error) },
  )
}

async function browserSocketUrlOnEndpointHost(endpoint: URL, headers: Record<string, string> | undefined): Promise<string> {
  const direct = await readVersion(endpoint, headers)
  const { base, version } = direct === "host refused"
    ? await readVersionByAddress(endpoint, headers)
    : { base: endpoint, version: direct }
  const advertised = typeof version.webSocketDebuggerUrl === "string" && URL.canParse(version.webSocketDebuggerUrl)
    ? new URL(version.webSocketDebuggerUrl)
    : undefined
  if (!advertised || !["ws:", "wss:"].includes(advertised.protocol)) {
    throw browserProviderError("cdp", "read webSocketDebuggerUrl from the CDP version endpoint")
  }
  const socket = new URL(base)
  socket.protocol = base.protocol === "https:" ? "wss:" : "ws:"
  socket.pathname = advertised.pathname
  socket.hash = ""
  for (const key of new Set(advertised.searchParams.keys())) {
    socket.searchParams.delete(key)
    for (const value of advertised.searchParams.getAll(key)) socket.searchParams.append(key, value)
  }
  return socket.href
}

function sidecarSocketUrl(base: URL, browserPath: string): string {
  const socket = new URL(base)
  socket.protocol = base.protocol === "https:" ? "wss:" : "ws:"
  socket.pathname = browserPath
  socket.hash = ""
  return socket.href
}

async function confirmSidecar(base: URL, headers: Record<string, string> | undefined): Promise<string> {
  const handshake = base.protocol === "http:" || base.protocol === "https:"
    ? devtoolsUrl(base, "/vitehub/sidecar")
    : new URL("/vitehub/sidecar", base.origin.replace(/^ws/, "http"))
  const unavailable = (reason: string) => browserErrorDiagnostics.BROWSER_SIDECAR_UNAVAILABLE({ reason, url: base.origin })
  const abort = new AbortController()
  return await withBrowserTimeout(
    fetch(handshake, { headers, redirect: "manual", signal: abort.signal }).then(async (response) => {
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {})
        throw unavailable(`HTTP ${response.status}`)
      }
      const value: unknown = await response.json().catch(() => undefined)
      if (isPlainObject(value) && value.egress === "connections" && typeof value.browser === "string" && value.browser.startsWith("/devtools/")) return value.browser
      throw unavailable("unexpected answer")
    }, () => {
      throw unavailable("no answer")
    }),
    () => unavailable("timeout"),
    { onTimeout: error => abort.abort(error) },
  )
}

function command(client: CDPClient, method: string, params?: object) {
  return withBrowserTimeout(client.send(method, params), () => browserProviderError("cdp", method))
}

function leasePage(client: CDPClient, preferredTargetId: string): BrowserControllerLease<CDPClient> {
  const subscriptions = new Set<() => void>()
  const attachments = new Set<string>()
  let released = false
  return {
    client: {
      preferredTargetId,
      on(method, listener) {
        if (released) throw browserProviderError("cdp", "subscribe after release")
        const stop = client.on(method, listener)
        subscriptions.add(stop)
        return () => {
          subscriptions.delete(stop)
          stop()
        }
      },
      async send<TResult>(method: string, params?: object, sessionId?: string) {
        if (released) throw browserProviderError("cdp", "send a command after release")
        const result = await client.send<TResult>(method, params, sessionId)
        if (method === "Target.attachToTarget" && isPlainObject(result) && typeof result.sessionId === "string") {
          if (released) await command(client, "Target.detachFromTarget", { sessionId: result.sessionId })
          else attachments.add(result.sessionId)
        }
        return result
      },
    },
    preservesSessionOnRelease: true,
    async release() {
      released = true
      for (const stop of subscriptions) stop()
      subscriptions.clear()
      for (const sessionId of attachments) {
        await command(client, "Target.detachFromTarget", { sessionId })
        attachments.delete(sessionId)
      }
    },
  }
}

/**
 * Connects Browser Sessions to a remote Chromium over the Chrome DevTools Protocol. Both endpoint forms require
 * support for creating a fresh Browser Context per session. Use the CDP controller to attach.
 */
export function cdpBrowser(options: CDPBrowserOptions): BrowserDriver<CDPBrowserConnection> {
  const base = readUrl(options?.url)
  const http = base.protocol === "http:" || base.protocol === "https:"
  const headers = readTokenHeaders(options.token)
  let nextSession = 0
  return {
    capabilities: options.egress === "vitehub-sidecar" ? cdpSidecarBrowserCapabilities : cdpBrowserCapabilities,
    features: {
      liveHandoff: false,
    },
    isolation: "provider",
    name: "cdp",
    async open(openOptions = {}) {
      const sidecarBrowser = openOptions.network === "public" && options.egress === "vitehub-sidecar" ? await confirmSidecar(base, headers) : undefined
      if (openOptions.network === "public" && !sidecarBrowser) throw unsupportedOperation("BROWSER", this.capabilities, "publicNetwork", "Use a Browser Definition to install request checks on a remote browser.")
      if (openOptions.idleTimeout !== undefined) {
        parseDuration(openOptions.idleTimeout, "idleTimeout")
        throw browserProviderError("cdp", "configure an idle timeout for a remote CDP browser")
      }
      const id = `cdp:${++nextSession}`
      try {
        const endpoint = http
          ? sidecarBrowser
            ? sidecarSocketUrl(base, sidecarBrowser)
            : await browserSocketUrlOnEndpointHost(base, headers)
          : base.href
        if (sidecarBrowser && new URL(endpoint).pathname !== sidecarBrowser) {
          throw browserErrorDiagnostics.BROWSER_SIDECAR_UNAVAILABLE({ reason: "the handshake names another browser", url: base.origin })
        }
        const control = await cdp().attach({ endpoint, ...(headers ? { headers } : {}), kind: "cdp" }, { driver: this, sessionId: id })
        const { client } = control
        const release = () => withBrowserTimeout(Promise.resolve(control.release()), () => browserProviderError("cdp", "disconnect from the browser"))
        try {
          const context = await command(client, "Target.createBrowserContext", { disposeOnDetach: true })
          if (!isPlainObject(context) || typeof context.browserContextId !== "string" || !context.browserContextId) {
            throw browserProviderError("cdp", "create a Browser Context")
          }
          const { browserContextId } = context
          const target = await command(client, "Target.createTarget", { browserContextId, url: "about:blank" })
          if (!isPlainObject(target) || typeof target.targetId !== "string" || !target.targetId) {
            throw browserProviderError("cdp", "open a page target")
          }
          const { targetId } = target
          let disposed = false
          let closing: Promise<void> | undefined
          const close = async () => {
            if (!disposed) {
              const contexts = await command(client, "Target.getBrowserContexts")
              if (!isPlainObject(contexts) || !Array.isArray(contexts.browserContextIds)) {
                throw browserProviderError("cdp", "list Browser Contexts before cleanup")
              }
              if (contexts.browserContextIds.includes(browserContextId)) await command(client, "Target.disposeBrowserContext", { browserContextId })
              disposed = true
            }
            await release()
          }
          return {
            close() {
              return closing ??= close().catch((error) => {
                closing = undefined
                throw error
              })
            },
            connection: { [attachManagedCDP]: () => leasePage(client, targetId), endpoint, ...(headers ? { headers } : {}), kind: "cdp", preferredTargetId: targetId },
            id,
            ...(openOptions.network === "public" ? { networkEnforcement: "connections" as const } : {}),
          }
        }
        catch (error) {
          await release().catch(() => {})
          throw error
        }
      }
      catch (error) {
        if (getViteHubErrorShape(error)?.code === "BROWSER_PROVIDER_ERROR" || browserErrorDiagnostics.BROWSER_SIDECAR_UNAVAILABLE.is(error)) throw error
        throw browserProviderError("cdp", `connect to ${base.origin}`, { cause: error })
      }
    },
  }
}

export type { CDPBrowserConnection } from "../internal/connections.ts"

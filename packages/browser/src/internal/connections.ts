import type { CDPClient } from "../controllers/cdp.ts"
import type { BrowserControllerLease } from "../types.ts"

export const attachManagedCDP: unique symbol = Symbol("vitehub.browser.cdp.attach")
export const remoteManagedCDP: unique symbol = Symbol("vitehub.browser.cdp.remote")

export interface CDPBrowserConnection {
  [attachManagedCDP]?: () => BrowserControllerLease<CDPClient>
  [remoteManagedCDP]?: true
  endpoint: string
  headers?: Record<string, string>
  kind: "cdp"
  /** Subscribes to the connections that the egress proxy of the browser refuses. Returns a function that stops it. */
  onNetworkBlocked?: (listener: (block: { reason: string, url: string }) => void) => () => void
  preferredTargetId?: string
}

export const cloudflareBrowserTerminated: unique symbol = Symbol("vitehub.browser.cloudflare.terminated")

const cloudflareTerminators = new WeakMap<CDPClient, () => Promise<void>>()

export function registerCloudflareTerminator(client: CDPClient, terminate: () => Promise<void>): void {
  cloudflareTerminators.set(client, terminate)
}

export function getCloudflareTerminator(client: CDPClient): (() => Promise<void>) | undefined {
  return cloudflareTerminators.get(client)
}

interface CloudflareBrowserBindingConnectionBase {
  [cloudflareBrowserTerminated]?: boolean
  binding: unknown
  kind: "cloudflare-binding"
  preferredTargetId?: string
}

interface CloudflareChromiumConnection extends CloudflareBrowserBindingConnectionBase {
  engine?: "chromium"
  sessionId: string
}

interface CloudflareKitesurfConnection extends CloudflareBrowserBindingConnectionBase {
  engine: "kitesurf"
  sessionId?: never
}

export type CloudflareBrowserBindingConnection = CloudflareChromiumConnection | CloudflareKitesurfConnection

export type PlaywrightBrowserConnection = CDPBrowserConnection | CloudflareBrowserBindingConnection

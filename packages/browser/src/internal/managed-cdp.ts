/*
 * Shared managed-CDP helpers for drivers that multiplex isolated Browser Contexts over one browser-level
 * CDP WebSocket. Owns tracked WebSocket setup, per-page CDP leases, and context-disposal error classification.
 * Does not manage process lifecycles or driver pooling policy.
 */
import { isPlainObject } from "@vite-hub/internal/object"
import { getViteHubErrorShape } from "@vite-hub/runtime"
import { isNativeError } from "@vite-hub/runtime/internal/runtime-type"

import { cdp } from "../controllers/cdp.ts"
import { browserProviderError } from "../errors.ts"
import { withBrowserTimeout } from "./timeout.ts"

import type { CDPClient } from "../controllers/cdp.ts"
import type { BrowserControllerContext, BrowserControllerLease } from "../types.ts"
import type { CDPBrowserConnection } from "./connections.ts"

const CDP_SOCKET_SETUP_TIMEOUT_MS = 30_000

const missingContextPattern = /failed to find.*context|no browser context|cannot find context/i

export function isContextMissingError(error: unknown): boolean {
  const shape = getViteHubErrorShape(error)
  if (shape?.code === "BROWSER_PROVIDER_ERROR" && typeof shape.details?.operation === "string") {
    return missingContextPattern.test(shape.details.operation)
  }
  return isNativeError(error) && missingContextPattern.test(error.message)
}

export function cdpCommand(
  client: CDPClient,
  provider: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<unknown> {
  return withBrowserTimeout(client.send(method, params), () => browserProviderError(provider, method))
}

async function openTrackedSocket(
  connection: Extract<CDPBrowserConnection, { kind: "cdp" }>,
  onClose: () => void,
): Promise<WebSocket> {
  // SAFETY: Node's WebSocket takes request headers in an options object, which the DOM type does not list.
  const socket = new (WebSocket as unknown as new (url: string, options?: { headers?: Record<string, string> }) => WebSocket)(
    connection.endpoint,
    connection.headers ? { headers: connection.headers } : undefined,
  )
  await new Promise<void>((resolve, reject) => {
    let setupTimer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const cleanup = () => {
      socket.removeEventListener("open", onOpen)
      socket.removeEventListener("error", onFailure)
      socket.removeEventListener("close", onFailure)
      if (setupTimer !== undefined) clearTimeout(setupTimer)
    }
    const onOpen = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const onFailure = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(browserProviderError("cdp", "connect to the browser"))
    }
    const onTimeout = () => {
      if (settled) return
      settled = true
      cleanup()
      try {
        socket.close()
        reject(browserProviderError("cdp", "connect to the browser"))
      }
      catch (cause) {
        reject(browserProviderError("cdp", "connect to the browser", { cause }))
      }
    }
    setupTimer = setTimeout(onTimeout, CDP_SOCKET_SETUP_TIMEOUT_MS)
    socket.addEventListener("open", onOpen, { once: true })
    socket.addEventListener("error", onFailure, { once: true })
    socket.addEventListener("close", onFailure, { once: true })
  })
  socket.addEventListener("close", onClose, { once: true })
  return socket
}

export function connectTrackedCDP(
  connection: CDPBrowserConnection,
  context: BrowserControllerContext,
  onClose: () => void,
): Promise<BrowserControllerLease<CDPClient>> {
  return Promise.resolve(cdp({
    connect: () => openTrackedSocket(connection, onClose),
  }).attach(connection, context))
}

const browserAutoAttachCount = new WeakMap<CDPClient, number>()

export function leaseManagedPage(
  client: CDPClient,
  provider: string,
  preferredTargetId: string,
  onNetworkBlocked?: CDPClient["onNetworkBlocked"],
): BrowserControllerLease<CDPClient> {
  const subscriptions = new Set<() => void>()
  const attachments = new Set<string>()
  let browserAutoAttached = false
  let released = false
  const track = (stop: () => void) => {
    subscriptions.add(stop)
    return () => {
      if (subscriptions.delete(stop)) stop()
    }
  }
  return {
    client: {
      ...(onNetworkBlocked ? {
        onNetworkBlocked(listener: Parameters<NonNullable<CDPClient["onNetworkBlocked"]>>[0]) {
          if (released) throw browserProviderError(provider, "subscribe after release")
          return track(onNetworkBlocked(listener))
        },
      } : {}),
      preferredTargetId,
      on(method, listener) {
        if (released) throw browserProviderError(provider, "subscribe after release")
        return track(client.on(method, listener))
      },
      async send<TResult>(method: string, params?: Parameters<CDPClient["send"]>[1], sessionId?: string) {
        if (released) throw browserProviderError(provider, "send a command after release")
        const enablesBrowserAutoAttach = !sessionId && method === "Target.setAutoAttach" && isPlainObject(params) && params.autoAttach === true
        if (enablesBrowserAutoAttach && !browserAutoAttached) {
          browserAutoAttached = true
          browserAutoAttachCount.set(client, (browserAutoAttachCount.get(client) ?? 0) + 1)
        }
        const result = await client.send<TResult>(method, params, sessionId)
        if (method === "Target.attachToTarget" && isPlainObject(result) && typeof result.sessionId === "string") {
          if (released) await cdpCommand(client, provider, "Target.detachFromTarget", { sessionId: result.sessionId })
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
      const tasks: Array<Promise<unknown>> = []
      if (browserAutoAttached) {
        browserAutoAttached = false
        const remaining = Math.max(0, (browserAutoAttachCount.get(client) ?? 1) - 1)
        browserAutoAttachCount.set(client, remaining)
        if (remaining === 0) {
          tasks.push(cdpCommand(client, provider, "Target.setAutoAttach", { autoAttach: false, waitForDebuggerOnStart: false }).catch(() => {}))
        }
      }
      const ids = [...attachments]
      attachments.clear()
      for (const sessionId of ids) {
        tasks.push(cdpCommand(client, provider, "Target.detachFromTarget", { sessionId }))
      }
      await Promise.all(tasks)
    },
  }
}

import { privateDestination } from "@vite-hub/runtime/internal/egress"
import { privateHostAnswer } from "@vite-hub/runtime/internal/egress-resolve"

import type { CDPClient } from "../controllers/cdp.ts"

const localSchemes = new Set(["about:", "blob:", "data:"])
const DNS_CACHE_TTL_MS = 5_000
const DNS_CACHE_MAX_ENTRIES = 256

export type HostCheck = (hostname: string) => Promise<string | undefined>

export interface GuardPublicNetworkOptions {
  checkHost?: HostCheck
  /** Skip per-request DNS resolution when an in-process egress proxy enforces every connection. */
  skipHostResolution?: boolean
}

/**
 * Per-session bounded short-TTL cache of public DNS answers. Caches only verified public hosts (`undefined` result)
 * and coalesces concurrent lookups for the same host; private or failed answers are never cached.
 */
export function createPublicHostCache(
  resolveHost: HostCheck = privateHostAnswer,
  ttlMs = DNS_CACHE_TTL_MS,
  maxEntries = DNS_CACHE_MAX_ENTRIES,
): HostCheck {
  const allowed = new Map<string, number>()
  const inflight = new Map<string, Promise<string | undefined>>()
  return (hostname: string) => {
    const key = hostname.toLowerCase()
    const expiresAt = allowed.get(key)
    if (expiresAt !== undefined) {
      if (expiresAt > Date.now()) return Promise.resolve(undefined)
      allowed.delete(key)
    }
    const existing = inflight.get(key)
    if (existing) return existing
    const lookup = Promise.resolve(resolveHost(hostname)).then((reason) => {
      inflight.delete(key)
      if (reason === undefined && ttlMs > 0 && maxEntries > 0) {
        if (allowed.size >= maxEntries) {
          const oldest = allowed.keys().next().value
          if (oldest !== undefined) allowed.delete(oldest)
        }
        allowed.set(key, Date.now() + ttlMs)
      }
      return reason
    }, (error) => {
      inflight.delete(key)
      throw error
    })
    inflight.set(key, lookup)
    return lookup
  }
}

/**
 * Why the browser must not load a URL under `network: "public"`, or `undefined` when it may. `about:`, `blob:`, and
 * `data:` URLs stay inside the browser. On Node.js the host name is also resolved, and every answer must be public.
 */
export async function blockedBrowserUrl(raw: string, checkHost: HostCheck = privateHostAnswer): Promise<string | undefined> {
  let url: URL
  try {
    url = new URL(raw)
  }
  catch {
    return `${raw} is not a valid URL`
  }
  if (localSchemes.has(url.protocol)) return undefined
  return privateDestination(url) ?? (url.hostname.startsWith("[") ? undefined : await checkHost(url.hostname))
}

interface PausedRequest {
  request?: { url?: string }
  requestId?: string
}

interface AttachedTarget {
  sessionId?: string
  targetInfo?: { openerId?: string, targetId?: string, type?: string }
}

const handledAttachments = new WeakSet<AttachedTarget>()
const autoAttach = { autoAttach: true, flatten: true, waitForDebuggerOnStart: true }
const interceptAll = { patterns: [{ urlPattern: "*" }] }
const serviceWorkerBlocked = "service workers cannot run under `network: \"public\"` with request checks"
const skipHostCheck: HostCheck = async () => undefined

/**
 * Pause every request of a page, its frames, its workers, and the windows that it opens, and fail the ones that
 * `blockedBrowserUrl()` refuses. A window counts as opened by the page when its opener is the page or a guarded child,
 * such as a fenced frame. A child target, such as a cross-site iframe or a worker, and a new window start paused
 * and run only after their requests are intercepted too. If setup fails, leave the target paused and report the
 * failure to the page. A service worker stays paused and every request of it fails, so it cannot register. CDP cannot
 * pause a WebSocket handshake, so WebSockets are not checked. `onBlocked` receives each refused URL and the reason.
 */
export async function guardPublicNetwork(
  client: CDPClient,
  page: { sessionId: string, targetId: string },
  onBlocked: (url: string, reason: string) => void,
  onUnsupportedTarget: (targetType: string) => void,
  options?: GuardPublicNetworkOptions,
): Promise<void> {
  const { sessionId } = page
  const checkHost = options?.skipHostResolution ? skipHostCheck : (options?.checkHost ?? createPublicHostCache())
  const guarded = new Set([sessionId])
  const targets = new Set([page.targetId])
  const serviceWorkers = new Set<string>()
  const start = (session: string, type: string, targetId?: string) => {
    guarded.add(session)
    if (targetId) targets.add(targetId)
    if (type === "service_worker") {
      serviceWorkers.add(session)
      void client.send("Fetch.enable", interceptAll, session).catch(() => {})
      return
    }
    void (async () => {
      await Promise.all([
        client.send("Fetch.enable", interceptAll, session),
        client.send("Target.setAutoAttach", autoAttach, session),
      ])
      await client.send("Runtime.runIfWaitingForDebugger", {}, session)
    })().catch(() => {
      if (guarded.has(session)) onUnsupportedTarget(type)
    })
  }
  client.on("Fetch.requestPaused", (params, eventSessionId) => {
    if (!eventSessionId || !guarded.has(eventSessionId)) return
    // SAFETY: CDP sends `Fetch.requestPaused` with `requestId` and `request.url`. Both are checked before use.
    const { request, requestId } = params as PausedRequest
    if (!requestId) return
    const url = request?.url ?? ""
    const check = serviceWorkers.has(eventSessionId) ? Promise.resolve(serviceWorkerBlocked) : blockedBrowserUrl(url, checkHost)
    void check.then((reason) => {
      if (!reason) return client.send("Fetch.continueRequest", { requestId }, eventSessionId)
      onBlocked(url, reason)
      return client.send("Fetch.failRequest", { errorReason: "BlockedByClient", requestId }, eventSessionId)
    }).catch(() => {})
  })
  client.on("Target.attachedToTarget", (params, eventSessionId) => {
    // SAFETY: CDP sends the child session ID and target info with this event. Absent fields are handled below.
    const attachment = params as AttachedTarget
    const { sessionId: child, targetInfo } = attachment
    if (!child || child === sessionId) return
    const type = targetInfo?.type ?? "unknown"
    if (eventSessionId) {
      if (!guarded.has(eventSessionId)) return
      return start(child, type, targetInfo?.targetId)
    }
    const targetId = targetInfo?.targetId
    if (type === "page" && targetId && !targets.has(targetId) && targetInfo?.openerId && targets.has(targetInfo.openerId)) {
      handledAttachments.add(attachment)
      return start(child, type, targetId)
    }
    queueMicrotask(() => {
      if (handledAttachments.has(attachment)) return
      handledAttachments.add(attachment)
      void client.send("Target.detachFromTarget", { sessionId: child }).catch(() => {})
    })
  })
  client.on("Target.detachedFromTarget", (params, eventSessionId) => {
    // SAFETY: CDP sends `Target.detachedFromTarget` with the `sessionId` of the child. It is checked before use.
    const child = (params as AttachedTarget).sessionId
    if (child && child !== sessionId && (!eventSessionId || guarded.has(eventSessionId))) {
      guarded.delete(child)
      serviceWorkers.delete(child)
    }
  })
  await Promise.all([
    client.send("Fetch.enable", interceptAll, sessionId),
    client.send("Target.setAutoAttach", autoAttach, sessionId),
    client.send("Target.setAutoAttach", { ...autoAttach, filter: [{ type: "page" }] }),
  ])
}

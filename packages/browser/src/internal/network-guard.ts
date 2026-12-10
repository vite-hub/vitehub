import { privateDestination } from "@vite-hub/runtime/internal/egress"
import { privateHostAnswer } from "@vite-hub/runtime/internal/egress-resolve"

import type { CDPClient } from "../controllers/cdp.ts"

const localSchemes = new Set(["about:", "blob:", "data:"])

/**
 * Why the browser must not load a URL under `network: "public"`, or `undefined` when it may. `about:`, `blob:`, and
 * `data:` URLs stay inside the browser. On Node.js the host name is also resolved, and every answer must be public.
 */
export async function blockedBrowserUrl(raw: string): Promise<string | undefined> {
  let url: URL
  try {
    url = new URL(raw)
  }
  catch {
    return `${raw} is not a valid URL`
  }
  if (localSchemes.has(url.protocol)) return undefined
  return privateDestination(url) ?? (url.hostname.startsWith("[") ? undefined : await privateHostAnswer(url.hostname))
}

interface PausedRequest {
  request?: { url?: string }
  requestId?: string
}

interface AttachedTarget {
  sessionId?: string
  targetInfo?: { openerId?: string, targetId?: string, type?: string }
}

const autoAttach = { autoAttach: true, flatten: true, waitForDebuggerOnStart: true }
const interceptAll = { patterns: [{ urlPattern: "*" }] }
const serviceWorkerBlocked = "service workers cannot run under `network: \"public\"` with request checks"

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
): Promise<void> {
  const { sessionId } = page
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
      await client.send("Fetch.enable", interceptAll, session)
      await client.send("Target.setAutoAttach", autoAttach, session)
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
    const check = serviceWorkers.has(eventSessionId) ? Promise.resolve(serviceWorkerBlocked) : blockedBrowserUrl(url)
    void check.then((reason) => {
      if (!reason) return client.send("Fetch.continueRequest", { requestId }, eventSessionId)
      onBlocked(url, reason)
      return client.send("Fetch.failRequest", { errorReason: "BlockedByClient", requestId }, eventSessionId)
    }).catch(() => {})
  })
  client.on("Target.attachedToTarget", (params, eventSessionId) => {
    // SAFETY: CDP sends the child session ID and target info with this event. Absent fields are handled below.
    const { sessionId: child, targetInfo } = params as AttachedTarget
    if (!child || child === sessionId) return
    const type = targetInfo?.type ?? "unknown"
    if (eventSessionId) {
      if (!guarded.has(eventSessionId)) return
      return start(child, type, targetInfo?.targetId)
    }
    const targetId = targetInfo?.targetId
    if (type === "page" && targetId && !targets.has(targetId) && targetInfo?.openerId && targets.has(targetInfo.openerId)) {
      return start(child, type, targetId)
    }
    void client.send("Target.detachFromTarget", { sessionId: child }).catch(() => {})
  })
  client.on("Target.detachedFromTarget", (params, eventSessionId) => {
    // SAFETY: CDP sends `Target.detachedFromTarget` with the `sessionId` of the child. It is checked before use.
    const child = (params as AttachedTarget).sessionId
    if (child && child !== sessionId && (!eventSessionId || guarded.has(eventSessionId))) {
      guarded.delete(child)
      serviceWorkers.delete(child)
    }
  })
  await client.send("Fetch.enable", interceptAll, sessionId)
  await client.send("Target.setAutoAttach", autoAttach, sessionId)
  await client.send("Target.setAutoAttach", { ...autoAttach, filter: [{ type: "page" }] })
}

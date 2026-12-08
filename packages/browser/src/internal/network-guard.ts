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
  targetInfo?: { type?: string }
}

const autoAttach = { autoAttach: true, flatten: true, waitForDebuggerOnStart: true }
const interceptAll = { patterns: [{ urlPattern: "*" }] }

/**
 * Pause every request of a page, its frames, and its workers, and fail the ones that `blockedBrowserUrl()` refuses.
 * A child target, such as a cross-site iframe or a worker, starts paused and runs only after its requests are
 * intercepted too. If setup fails, leave it paused and report the failure to the page. `onBlocked` receives each
 * refused URL and the reason.
 */
export async function guardPublicNetwork(
  client: CDPClient,
  sessionId: string,
  onBlocked: (url: string, reason: string) => void,
  onUnsupportedTarget: (targetType: string) => void,
): Promise<void> {
  const guarded = new Set([sessionId])
  client.on("Fetch.requestPaused", (params, eventSessionId) => {
    if (!eventSessionId || !guarded.has(eventSessionId)) return
    // SAFETY: CDP sends `Fetch.requestPaused` with `requestId` and `request.url`. Both are checked before use.
    const { request, requestId } = params as PausedRequest
    if (!requestId) return
    const url = request?.url ?? ""
    void blockedBrowserUrl(url).then((reason) => {
      if (!reason) return client.send("Fetch.continueRequest", { requestId }, eventSessionId)
      onBlocked(url, reason)
      return client.send("Fetch.failRequest", { errorReason: "BlockedByClient", requestId }, eventSessionId)
    }).catch(() => {})
  })
  client.on("Target.attachedToTarget", (params, eventSessionId) => {
    // SAFETY: CDP sends the child session ID and target info with this event. Absent fields are handled below.
    const { sessionId: child, targetInfo } = params as AttachedTarget
    if (!eventSessionId || !guarded.has(eventSessionId) || !child) return
    guarded.add(child)
    void (async () => {
      await client.send("Fetch.enable", interceptAll, child)
      await client.send("Target.setAutoAttach", autoAttach, child)
      await client.send("Runtime.runIfWaitingForDebugger", {}, child)
    })().catch(() => {
      if (guarded.has(child)) onUnsupportedTarget(targetInfo?.type ?? "unknown")
    })
  })
  client.on("Target.detachedFromTarget", (params, eventSessionId) => {
    // SAFETY: CDP sends `Target.detachedFromTarget` with the `sessionId` of the child. It is checked before use.
    const child = (params as AttachedTarget).sessionId
    if (eventSessionId && guarded.has(eventSessionId) && child) guarded.delete(child)
  })
  await client.send("Fetch.enable", interceptAll, sessionId)
  await client.send("Target.setAutoAttach", autoAttach, sessionId)
}

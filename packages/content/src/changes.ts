/**
 * An opt-in stream for pages that read editable collections. Each connection follows the same ref as a Content
 * request. The only message is a request to read again. Documents, paths and revision ids stay on the server.
 * Keep the Request alive until close. Node can stop forwarding aborts when it collects the Request.
 */
import { contentReadDenied } from "./read-gate.ts"
import { contentRequestRuntime, serveContentTenant } from "./tenant-request.ts"

import type { ContentDocumentsRuntime, ContentHandler, ContentHandlerOptions, ContentReadAccess } from "./index.ts"
import type { ContentHost } from "./tenant-request.ts"

type ChangeSource = Pick<ContentDocumentsRuntime, "collections" | "onChange" | "preview"> & ContentReadAccess

/** Serve refresh notices to EventSource clients. Reconnect once a minute to check access and catch missed changes. */
export function defineContentChangesHandler(host: ContentHost<ChangeSource>, options: ContentHandlerOptions = {}): ContentHandler {
  const content = contentRequestRuntime(host)
  return {
    async fetch(request) {
      return await serveContentTenant(content, request, async () => {
        if (request.method !== "GET") return new Response(null, { status: 405, headers: { allow: "GET" } })
        if (content.route === false || !content.collections().length) return new Response("Not Found", { status: 404 })
        const denied = await contentReadDenied(content, request, options)
        if (denied) return denied
        const preview = await content.preview.run(request, () => content.preview.active())
        let close: () => void
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder()
            let closed = false
            function refresh() {
              if (!closed && controller.desiredSize) controller.enqueue(encoder.encode("data: refresh\n\n"))
            }
            const stop = content.onChange(preview ? "draft" : "published", refresh)
            const deadline = setTimeout(finish, 60_000)
            function finish() {
              if (closed) return
              close()
              controller.close()
            }
            close = () => {
              closed = true
              stop()
              clearTimeout(deadline)
              request.signal.removeEventListener("abort", finish)
            }
            request.signal.addEventListener("abort", finish)
            if (request.signal.aborted) finish()
            else refresh()
          },
          cancel() {
            close()
          },
        })
        return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "private, no-store", "x-accel-buffering": "no" } })
      })
    },
  }
}

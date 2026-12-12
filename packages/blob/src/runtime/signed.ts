import { defineHandler } from "nitro/h3"

import type { EventHandlerWithFetch } from "h3"

import { rejectSize, rejectTooLarge, verifyFsRequest } from "../internal/fs-sign.ts"
import { blobSignedRoute } from "../internal/signed-route.ts"
import { blob } from "./storage.ts"

type RouteRequest = Request & { context?: { params?: { _?: string } } }

function signedPath(request: RouteRequest): string {
  const param = request.context?.params?._
  if (param !== undefined) return param
  const { pathname } = new URL(request.url)
  return pathname.startsWith(`${blobSignedRoute}/`) ? pathname.slice(blobSignedRoute.length + 1) : ""
}

/**
 * Answers a link that `sign()` returned for an `fs` store, as a provider answers its own signed URL. A `GET` goes
 * through `serve()`, so it gets the same headers as the serve route. A `PUT` stores the body with `put()`.
 */
export async function handleSignedBlobRequest(request: Request): Promise<Response> {
  const verified = await verifyFsRequest(request, signedPath(request))
  if (verified instanceof Response) return verified
  const storage = blob.store(verified.store)
  if (verified.method === "GET") return storage.serve(request, verified.path, verified.download ? { download: verified.download } : {})

  const { contentLength, maxSize } = verified
  let tooLarge = false
  let wrongSize = false
  let size = 0
  const body = maxSize !== undefined || contentLength !== undefined
    ? (request.body ?? new Blob([]).stream()).pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength
          if (contentLength !== undefined && size > contentLength) {
            wrongSize = true
            return controller.error(new RangeError("The body is larger than the signed Blob link binds."))
          }
          if (maxSize !== undefined && size > maxSize) {
            tooLarge = true
            return controller.error(new RangeError("The body is larger than the signed Blob link accepts."))
          }
          controller.enqueue(chunk)
        },
        flush(controller) {
          if (contentLength === undefined || size === contentLength) return
          wrongSize = true
          controller.error(new RangeError("The body is smaller than the signed Blob link binds."))
        },
      }))
    : request.body ?? ""
  const [error, object] = await storage.put(verified.path, body, { contentType: verified.contentType, ...(verified.completeUpload ? { events: false } : {}) })
  if (wrongSize && contentLength !== undefined) return rejectSize(contentLength)
  if (tooLarge && maxSize !== undefined) return rejectTooLarge(maxSize)
  if (error) throw error
  return new Response(null, { headers: object.etag ? { ETag: object.etag } : {} })
}

/**
 * The route that Nitro mounts. It is an H3 handler, so it controls the response of its event in each mount, also
 * without Standard Context. A direct call can use its `fetch`.
 */
const signedRoute: EventHandlerWithFetch = defineHandler((event) => {
  event.res.headers.delete("cache-control")
  return handleSignedBlobRequest(event.req)
})

export default signedRoute

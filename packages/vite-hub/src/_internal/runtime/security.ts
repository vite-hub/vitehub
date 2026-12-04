import { HTTPError } from "nitro/h3"
import { defineDiagnostics } from "nostics"
import type { NodeServerRequest, ServerRequest } from "srvx"
import { limitRequestBody } from "srvx/body-limit"

/** The resolved `vitehub({ security })` options that the generated Nitro plugin passes. */
export interface SecurityPolicy {
  /** Header names and values to add to every response that does not set the header itself. */
  headers: Array<[name: string, value: string]>
  /** The largest request body in bytes, or `undefined` for no limit. */
  maxBodySize?: number
}

interface NitroAppLike {
  fetch?: unknown
}

// A small catalog of its own, so the server bundle does not take the whole `vite-hub` catalog for one code.
const securityDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/development/diagnostics",
  codes: {
    VITE_HUB_REQUEST_BODY_TOO_LARGE: {
      why: ({ limit }: { limit: number }) => `The request body is larger than ${limit} bytes, the \`security.maxBodySize\` of this app.`,
      fix: "Send a smaller body. When a route must take larger bodies, such as file uploads, raise `security.maxBodySize` in `vitehub()`.",
    },
  },
})

/** The error for a body over the limit. H3 answers it with 413 and `data.code`. */
function bodyTooLargeError(limit: number): HTTPError {
  const { name: code, why, fix, docs } = securityDiagnostics.VITE_HUB_REQUEST_BODY_TOO_LARGE({ limit })
  return new HTTPError({ status: 413, statusText: "Content Too Large", message: why, data: { code, fix, docs } })
}

/** The 413 answer to a request whose `Content-Length` is over the limit, in the JSON shape that H3 gives the same error. */
export function bodyTooLargeResponse(limit: number): Response {
  return Response.json(bodyTooLargeError(limit).toJSON(), { status: 413, statusText: "Content Too Large", headers: { "cache-control": "no-store" } })
}

function declaredLength(request: Request): number {
  const value = request.headers.get("content-length")
  return value && /^\d+$/.test(value) ? Number(value) : 0
}

/**
 * srvx's `limitRequestBody()` reads `formData()` and `blob()` from a `Response` without the request headers, so a form
 * loses its `multipart/form-data` boundary and `formData()` throws. These two reads keep the headers. The other reads
 * and `body` go to srvx, which counts the bytes.
 */
function limitBody(request: Request, limit: number): Request {
  const limited = limitRequestBody(request, limit, { createError: bodyTooLargeError })
  if (limited === request) return request
  return new Proxy(limited, {
    get(target, prop) {
      if (prop === "formData" || prop === "blob") return async () => new Response(target.body, { headers: request.headers })[prop]()
      if (prop === "clone") return () => limitBody(request.clone(), limit)
      return Reflect.get(target, prop)
    },
  })
}

/**
 * Adds each header that the response does not set itself, so a route that sets a stricter value, such as
 * `X-Frame-Options: DENY`, keeps it. A WebSocket upgrade (101) is left as it is.
 */
export function addSecurityHeaders(response: Response, headers: SecurityPolicy["headers"]): Response {
  if (response.status === 101) return response
  const missing = headers.filter(([name]) => !response.headers.has(name))
  if (missing.length === 0) return response
  try {
    for (const [name, value] of missing) response.headers.set(name, value)
    return response
  }
  catch {
    // The headers of a response from `fetch()` or `Response.redirect()` are immutable. Copy the response.
    const copy = new Response(response.body, response)
    for (const [name, value] of missing) copy.headers.set(name, value)
    return copy
  }
}

function bufferedNodeRequest(source: NodeServerRequest, body: ArrayBuffer | null): NodeServerRequest {
  const { IncomingMessage } = process.getBuiltinModule("node:http")
  const request = new IncomingMessage(source.socket)
  request.httpVersion = source.httpVersion
  request.httpVersionMajor = source.httpVersionMajor
  request.httpVersionMinor = source.httpVersionMinor
  request.method = source.method
  request.url = source.url
  request.rawHeaders = source.rawHeaders
  request.headers = source.headers
  if ("headersDistinct" in source) {
    request.rawTrailers = source.rawTrailers
    request.trailers = source.trailers
    Object.defineProperties(request, {
      headersDistinct: { get: () => source.headersDistinct },
      trailersDistinct: { get: () => source.trailersDistinct },
      // Node detaches the parsed request's signal from the keep-alive socket when the response finishes.
      signal: { get: () => source.signal },
    })
  }
  request.complete = true
  if (body) request.push(Buffer.from(body))
  request.push(null)
  return request
}

/**
 * Installs `vitehub({ security })` on a Nitro app. It wraps `nitroApp.fetch`, the entry of every preset, so it covers
 * every route, middleware, error page, and static file that Nitro serves. A body whose `Content-Length` is over
 * `maxBodySize` gets 413 before any middleware or route runs. A body without `Content-Length` is counted while a route
 * reads it, and the read fails with a 413 `HTTPError` when it passes the limit. On Node, native handlers write to the
 * original response, so it gets the missing headers when it sends them. With `maxBodySize`, the Node body is checked and buffered
 * before dispatch, and native handlers read the buffered body.
 */
export function installSecurity(nitroApp: NitroAppLike, policy: SecurityPolicy): void {
  const fetch = nitroApp.fetch
  if (!(fetch instanceof Function)) return
  const { headers, maxBodySize } = policy
  nitroApp.fetch = async (request: Request, ...rest: unknown[]) => {
    const source = request as ServerRequest
    const node = source.runtime?.node
    const live = node?.res
    if (live && headers.length > 0) {
      // Add missing defaults when the headers are sent, also via `writeHeader()`, so a route can set or remove them first.
      const writeHead = live.writeHead
      live.writeHead = function (...args: unknown[]) {
        for (const [name, value] of headers) {
          if (!live.hasHeader(name)) live.setHeader(name, value)
        }
        return Reflect.apply(writeHead, this, args)
      }
      if ("writeHeader" in live) Object.assign(live, { writeHeader: live.writeHead })
    }
    let input = request
    if (maxBodySize !== undefined) {
      if (declaredLength(request) > maxBodySize) return addSecurityHeaders(bodyTooLargeResponse(maxBodySize), headers)
      input = limitBody(request, maxBodySize)
      if (node) {
        let body: ArrayBuffer | null = null
        try {
          if (input.body) body = await input.arrayBuffer()
        }
        catch (error) {
          if (error instanceof HTTPError && error.status === 413) return addSecurityHeaders(bodyTooLargeResponse(maxBodySize), headers)
          throw error
        }
        const req = bufferedNodeRequest(node.req, body)
        const res = node.res
        if (res) {
          // Node checks on finish that `res.req` is the request its parser made, so give it back first.
          const parsed = res.req
          Object.defineProperty(res, "req", { value: req })
          res.prependOnceListener("finish", () => Object.defineProperty(res, "req", { value: parsed }))
        }
        input = Object.assign(new Request(source.url, {
          method: source.method,
          headers: source.headers,
          signal: source.signal,
          body,
        }), {
          _url: source._url,
          runtime: { ...source.runtime, node: { ...node, req } },
          context: source.context,
          ip: source.ip,
          waitUntil: source.waitUntil,
        })
        // Keep the shared URL used by Nitro request hooks such as trustProxy.
        Object.defineProperty(input, "url", { get: () => source.url })
      }
    }
    const response: Response = await Reflect.apply(fetch, nitroApp, [input, ...rest])
    if (headers.length === 0) return response
    const headersNeitherResponseSets = live ? headers.filter(([name]) => !live.hasHeader(name)) : headers
    return addSecurityHeaders(response, headersNeitherResponseSets)
  }
}

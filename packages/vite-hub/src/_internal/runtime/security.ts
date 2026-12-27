import { HTTPError } from "nitro/h3"
import { defineDiagnostics } from "nostics"
import type { NodeServerRequest, NodeServerResponse, ServerRequest } from "srvx"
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

const securityDiagnostics = /*#__PURE__*/ defineDiagnostics({
  docsBase: "https://vitehub.dev/docs/development/diagnostics",
  codes: {
    VITE_HUB_REQUEST_BODY_TOO_LARGE: {
      why: ({ limit }: { limit: number }) => `The request body is larger than ${limit} bytes, the \`security.maxBodySize\` of this app.`,
      fix: "Send a smaller body. When a route must take larger bodies, such as file uploads, raise `security.maxBodySize` in `vitehub()`.",
    },
  },
})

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

function nodeRequestHasBody(req: NodeServerRequest): boolean {
  const { headers } = req
  if (headers["transfer-encoding"] !== undefined) return true
  const contentLength = headers["content-length"]
  return contentLength !== undefined && contentLength !== "0"
}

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
  if (response.status === 101 || headers.length === 0) return response
  const responseHeaders = response.headers
  let index = 0
  try {
    for (; index < headers.length; index++) {
      const header = headers[index]!
      if (!responseHeaders.has(header[0])) responseHeaders.set(header[0], header[1])
    }
    return response
  }
  catch {
    const copy = new Response(response.body, response)
    const copyHeaders = copy.headers
    for (; index < headers.length; index++) {
      const header = headers[index]!
      if (!copyHeaders.has(header[0])) copyHeaders.set(header[0], header[1])
    }
    return copy
  }
}

function isBodyTooLargeError(error: unknown): boolean {
  if (error instanceof HTTPError && error.status === 413) return true
  return typeof error === "object" && error !== null && "cause" in error && isBodyTooLargeError(Reflect.get(error, "cause"))
}

function emptyNodeRequest(source: NodeServerRequest): NodeServerRequest {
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
      signal: { get: () => source.signal },
    })
  }
  request.complete = true
  request.push(null)
  return request
}

interface NodeBodyGuard {
  overflowed: () => boolean
  answered: () => boolean
  abort: Promise<never>
  dispose: () => void
}

function guardNodeRequest(req: NodeServerRequest, res: NodeServerResponse | undefined, limit: number): NodeBodyGuard {
  let bytes = req.readableLength
  let overflow: HTTPError | undefined
  let emitted = false
  let answered = false
  let readAttempted = false
  let rejectAbort: ((error: HTTPError) => void) | undefined
  const abort = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject
  })
  abort.catch(() => {})

  const hasActiveReader = () => readAttempted || req.listenerCount("data") > 0 || req.listenerCount("readable") > 0

  const markOverflow = () => {
    if (overflow) return
    overflow = bodyTooLargeError(limit)
    req.pause()
    if (res && !res.headersSent && req.httpVersion !== "2.0") res.setHeader("connection", "close")
  }

  if (bytes > limit) markOverflow()

  const deliver = () => {
    if (!overflow || emitted || !hasActiveReader()) return
    emitted = true
    if (res && !res.headersSent && rejectAbort) {
      const body = JSON.stringify(overflow.toJSON())
      for (const name of res.getHeaderNames()) {
        if (["content-length", "content-type", "content-encoding", "content-range", "content-disposition", "content-location", "content-digest", "transfer-encoding", "trailer", "etag", "last-modified", "location"].includes(name)) res.removeHeader(name)
      }
      if (req.httpVersion !== "2.0") res.setHeader("connection", "close")
      res.setHeader("cache-control", "no-store")
      res.setHeader("content-type", "application/json")
      res.setHeader("content-length", Buffer.byteLength(body))
      res.statusCode = 413
      res.end(body)
      answered = true
      Object.assign(res, {
        writeHead: () => res,
        writeHeader: () => res,
        write: () => true,
        end: (callback?: unknown) => {
          if (typeof callback === "function") queueMicrotask(() => callback())
          return res
        },
        setHeader: () => res,
        appendHeader: () => res,
        removeHeader: () => {},
        flushHeaders: () => {},
      })
    }
    rejectAbort?.(overflow)
    if (req.listenerCount("error") > 0) req.emit("error", overflow)
  }

  const originalPush = req.push
  req.push = function (chunk: unknown, encoding?: BufferEncoding) {
    if (overflow) return false
    if (res?.writableEnded && !hasActiveReader()) return Reflect.apply(originalPush, this, [chunk, encoding])
    if (chunk !== null && chunk !== undefined) {
      bytes += typeof chunk === "string"
        ? Buffer.byteLength(chunk, encoding)
        : ArrayBuffer.isView(chunk)
          ? chunk.byteLength
          : 0
      if (bytes > limit) {
        markOverflow()
        deliver()
        return false
      }
    }
    return Reflect.apply(originalPush, this, [chunk, encoding])
  }

  const originalRead = req.read
  req.read = function (size?: number) {
    readAttempted = true
    if (overflow) {
      queueMicrotask(deliver)
      return null
    }
    return Reflect.apply(originalRead, this, size === undefined ? [] : [size])
  }

  const originalResume = req.resume
  req.resume = function () {
    if (!res?.writableEnded) readAttempted = true
    if (overflow && !res?.writableEnded) {
      queueMicrotask(deliver)
      return this
    }
    return Reflect.apply(originalResume, this, [])
  }

  const scheduleDeliver = (event: string | symbol) => {
    if (overflow && !emitted && (event === "error" || event === "data" || event === "readable")) {
      queueMicrotask(deliver)
    }
  }

  const originalOn = req.on
  function guardedOn(this: NodeServerRequest, event: string | symbol, listener: (...args: unknown[]) => void) {
    const result = Reflect.apply(originalOn, this, [event, listener])
    scheduleDeliver(event)
    return result
  }

  const originalPrepend = req.prependListener
  function guardedPrepend(this: NodeServerRequest, event: string | symbol, listener: (...args: unknown[]) => void) {
    const result = Reflect.apply(originalPrepend, this, [event, listener])
    scheduleDeliver(event)
    return result
  }

  Object.assign(req, { on: guardedOn, addListener: guardedOn, prependListener: guardedPrepend })

  return {
    overflowed: () => emitted,
    answered: () => answered,
    abort,
    dispose: () => {
      rejectAbort = undefined
    },
  }
}

/**
 * Installs `vitehub({ security })` on a Nitro app. It wraps `nitroApp.fetch`, the entry of every preset, so it covers
 * every route, middleware, error page, and static file that Nitro serves. A body whose `Content-Length` is over
 * `maxBodySize` gets 413 before any middleware or route runs. A body without `Content-Length` is counted while a route
 * reads it, and the read fails with a 413 `HTTPError` when it passes the limit. On Node, native handlers write to the
 * original response, so it gets the missing headers when it sends them. With `maxBodySize`, Node request streams are
 * enforced lazily as chunks arrive without buffering the body ahead of routing or cloning the `Request`.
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
    let nodeGuard: NodeBodyGuard | undefined
    if (maxBodySize !== undefined) {
      if (declaredLength(request) > maxBodySize) return addSecurityHeaders(bodyTooLargeResponse(maxBodySize), headers)
      if (node) {
        if ("rawBody" in node.req && Buffer.isBuffer(node.req.rawBody) && node.req.rawBody.byteLength > maxBodySize) {
          return addSecurityHeaders(bodyTooLargeResponse(maxBodySize), headers)
        }
        const method = request.method
        if (method === "GET" || method === "HEAD") {
          if (nodeRequestHasBody(node.req)) {
            const req = emptyNodeRequest(node.req)
            if (live) {
              const parsed = live.req
              Object.defineProperty(live, "req", { value: req })
              live.prependOnceListener("finish", () => Object.defineProperty(live, "req", { value: parsed }))
            }
            const runtime = { ...source.runtime, node: { ...node, req } }
            input = new Proxy(request, {
              get(target, prop) {
                if (prop === "runtime") return runtime
                const value = Reflect.get(target, prop, target)
                return typeof value === "function" ? value.bind(target) : value
              },
            })
          }
        }
        else {
          nodeGuard = guardNodeRequest(node.req, live, maxBodySize)
        }
      }
      else if (request.body !== null) {
        input = limitBody(request, maxBodySize)
      }
    }
    let response: Response
    try {
      const pending: Promise<Response> = Promise.resolve(Reflect.apply(fetch, nitroApp, [input, ...rest]))
      if (nodeGuard) {
        pending.catch(() => {})
        response = await Promise.race([pending, nodeGuard.abort])
      }
      else {
        response = await pending
      }
    }
    catch (error) {
      if (nodeGuard?.answered()) return new Response(null, { status: 413 })
      if (maxBodySize !== undefined && (nodeGuard?.overflowed() || isBodyTooLargeError(error)) && !live?.headersSent) {
        return addSecurityHeaders(bodyTooLargeResponse(maxBodySize), headers)
      }
      throw error
    }
    finally {
      nodeGuard?.dispose()
    }
    if (nodeGuard?.answered()) return new Response(null, { status: 413 })
    if (maxBodySize !== undefined && nodeGuard?.overflowed() && !live?.headersSent && (response.status === 413 || response.status === 500)) {
      return addSecurityHeaders(bodyTooLargeResponse(maxBodySize), headers)
    }
    if (headers.length === 0) return response
    if (live) {
      let hasLiveHeader = false
      for (let index = 0; index < headers.length; index++) {
        if (live.hasHeader(headers[index]![0])) {
          hasLiveHeader = true
          break
        }
      }
      if (hasLiveHeader) return addSecurityHeaders(response, headers.filter(([name]) => !live.hasHeader(name)))
    }
    return addSecurityHeaders(response, headers)
  }
}

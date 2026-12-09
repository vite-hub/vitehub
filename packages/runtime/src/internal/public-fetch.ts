/*
 * Owns the redirect loop of `publicFetch()`. It checks the URL of every hop with `privateDestination()` before the
 * transport sends it, follows redirects the way `fetch()` does (303 and POST on 301/302 become GET, cross-origin hops
 * drop credentials), and stops after 10. The transport sends one request with `redirect: "manual"`.
 */
import { runtimeErrorDiagnostics } from "../error-diagnostics.ts"
import { privateDestination } from "./egress.ts"

import type { Diagnostic } from "nostics"

export type PublicFetch = (
  input: Request | URL | string,
  init?: Pick<RequestInit, "body" | "cache" | "headers" | "method" | "redirect" | "signal">,
) => Promise<Response>

/** One request without redirects. `publicFetch()` calls it once for each hop. */
export interface PublicFetchHop {
  body: ArrayBuffer | undefined
  cache: RequestInit["cache"]
  headers: Headers
  method: string
  signal: AbortSignal
  url: string
}

export type PublicFetchTransport = (hop: PublicFetchHop) => Promise<Response>

/** The most redirects that `publicFetch()` follows for one call. */
export const maxPublicFetchRedirects = 10

const redirectStatuses = new Set([301, 302, 303, 307, 308])
const bodyHeaders = ["content-encoding", "content-language", "content-location", "content-length", "content-type"]
const credentialHeaders = ["authorization", "cookie", "proxy-authorization"]

export function blockedFetch(url: string, reason: string): Diagnostic {
  return runtimeErrorDiagnostics.RUNTIME_FETCH_BLOCKED({ reason, url })
}

export function isBlockedFetch(error: unknown): error is Diagnostic {
  return runtimeErrorDiagnostics.RUNTIME_FETCH_BLOCKED.is(error)
}

function finalResponse(response: Response, url: URL, redirects: number): Response {
  if (response.url !== url.href) Object.defineProperty(response, "url", { value: url.href })
  if (redirects > 0) Object.defineProperty(response, "redirected", { value: true })
  return response
}

/**
 * Build a `fetch` that follows redirects itself and checks the scheme and host of every hop before the transport
 * sends it. The transport must also refuse a public name that resolves to a private address when it can.
 */
export function createPublicFetch(transport: PublicFetchTransport): PublicFetch {
  return async (input, init?: RequestInit) => {
    const request = new Request(input, init)
    if (init?.integrity || request.integrity) throw runtimeErrorDiagnostics.RUNTIME_FETCH_INTEGRITY_UNSUPPORTED()
    const cache = init?.cache ?? request.cache
    const headers = new Headers(request.headers)
    let body = request.body ? await request.arrayBuffer() : undefined
    let method = request.method
    let url = new URL(request.url)
    for (let redirects = 0; ; redirects++) {
      const reason = privateDestination(url)
      if (reason) throw blockedFetch(url.href, reason)
      const response = await transport({ body, cache: cache === "default" ? undefined : cache, headers, method, signal: request.signal, url: url.href })
      const location = response.headers.get("location")
      if (request.redirect === "manual" || !redirectStatuses.has(response.status) || location === null) return finalResponse(response, url, redirects)
      await response.body?.cancel()
      if (request.redirect === "error") throw runtimeErrorDiagnostics.RUNTIME_FETCH_REDIRECT_REFUSED({ url: url.href })
      if (redirects === maxPublicFetchRedirects) throw runtimeErrorDiagnostics.RUNTIME_FETCH_TOO_MANY_REDIRECTS({ counter: String(maxPublicFetchRedirects), url: request.url })
      const next = new URL(location, url)
      if (next.origin !== url.origin) for (const name of credentialHeaders) headers.delete(name)
      if ((response.status === 303 && method !== "HEAD") || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET"
        body = undefined
        for (const name of bodyHeaders) headers.delete(name)
      }
      url = next
    }
  }
}

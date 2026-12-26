import { getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env-lookup"
import { applicationRequestOrigin, setApplicationRequestOrigin } from "@vite-hub/internal/runtime/request-origin"
import { configuredAppOrigin } from "@vite-hub/runtime/internal/public-url"

declare const __VITEHUB_PUBLIC_URL__: unknown

const hasStaticBuiltPublicUrl = typeof __VITEHUB_PUBLIC_URL__ !== "undefined"
const staticBuiltPublicOrigin = hasStaticBuiltPublicUrl ? configuredAppOrigin() : undefined
const publicUrlGlobalKey = ["__VITEHUB", "PUBLIC", "URL__"].join("_")

let hasCachedPublicOrigin = false
let cachedBuiltPublicUrl: unknown
let cachedRawPublicUrl: string | undefined
let cachedResolvedPublicOrigin: string | undefined

function cachedConfiguredAppOrigin(target: unknown, request: Pick<Request, "url">): string | undefined {
  if (hasStaticBuiltPublicUrl) return staticBuiltPublicOrigin
  const built: unknown = Reflect.get(globalThis, publicUrlGlobalKey)
  const binding = getCloudflareEnv(target)?.VITEHUB_PUBLIC_URL
  const raw = typeof binding === "string" ? binding : globalThis.process?.env?.VITEHUB_PUBLIC_URL
  if (hasCachedPublicOrigin && built === cachedBuiltPublicUrl && raw === cachedRawPublicUrl) {
    return cachedResolvedPublicOrigin
  }
  const resolved = configuredAppOrigin(request)
  cachedBuiltPublicUrl = built
  cachedRawPublicUrl = raw
  cachedResolvedPublicOrigin = resolved
  hasCachedPublicOrigin = true
  return resolved
}

/** The request options of `vitehub({ trustProxy, sameOriginWrites })` that the generated Nitro plugin passes. */
export interface RequestPolicyOptions {
  trustProxy?: boolean
  trustProxyAddress?: boolean
  /** Make the one configured public origin, such as `VITEHUB_PUBLIC_URL`, the origin of every request. */
  publicOrigin?: boolean
  /** Path prefixes that skip the same-origin check, or `false` for no check. */
  sameOriginWrites?: false | { exclude: string[] }
}

interface RequestEventLike {
  readonly req: Pick<Request, "headers" | "url">
  url: URL
}

type RequestHook = (event: RequestEventLike) => void

interface NitroAppLike {
  fetch?: unknown
  hooks?: {
    _hooks?: Record<string, unknown[] | undefined>
    hook(name: "request", handler: RequestHook): unknown
  }
}

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"])

/**
 * Behind a proxy that ends TLS, the server sees `http:` requests. When the first `X-Forwarded-Proto` value is `https`,
 * this sets the event URL to `https:`. On Node, the URL of `event.req` is the same object, so code that reads the
 * request, such as Better Auth, sees `https:` too. It never changes the host, and never turns `https:` into `http:`.
 */
export function trustForwardedProto(event: RequestEventLike): void {
  if (event.url.protocol !== "http:") return
  const raw = event.req.headers.get("x-forwarded-proto")
  if (!raw) return
  if (raw === "https") {
    event.url.protocol = "https:"
    return
  }
  const comma = raw.indexOf(",")
  const first = (comma === -1 ? raw : raw.slice(0, comma)).trim().toLowerCase()
  if (first === "https") event.url.protocol = "https:"
}

/**
 * Behind a proxy, the server sees the proxy as the peer. A proxy adds the address of its own peer, the client, at the end
 * of `X-Forwarded-For`, so this makes the last value the request's `ip`. Standard Context `runtime.clientAddress`, H3's
 * `getRequestIP()`, and Auth's rate limiter and `session.ipAddress` read it. Earlier values come from the client, so
 * they are never read.
 */
export function trustForwardedFor(event: RequestEventLike): void {
  const header = event.req.headers.get("x-forwarded-for")
  if (!header) return
  let end = header.length
  while (end > 0) {
    const comma = header.lastIndexOf(",", end - 1)
    const part = header.slice(comma + 1, end).trim()
    if (part) {
      Object.defineProperty(event.req, "ip", { configurable: true, enumerable: true, value: part })
      return
    }
    end = comma
  }
}

/** The Node `request` hook of `trustProxy`: the protocol and client address the proxy sends. */
export function trustProxyHeaders(event: RequestEventLike): void {
  trustForwardedProto(event)
  trustForwardedFor(event)
}

function normalizeExcludePrefixes(exclude: readonly string[]): readonly string[] {
  return exclude.map(prefix => prefix.endsWith("/") ? prefix.slice(0, -1) : prefix)
}

function excluded(pathname: string, exclude: readonly string[], normalized = false): boolean {
  for (let index = 0; index < exclude.length; index++) {
    const raw = exclude[index]!
    const path = normalized || !raw.endsWith("/") ? raw : raw.slice(0, -1)
    if (pathname === path || (pathname.startsWith(path) && pathname.charCodeAt(path.length) === 47)) return true
  }
  return false
}

/**
 * Tells if a request is a browser write from another origin that carries cookies: an unsafe method, a `Cookie`
 * header, and `Sec-Fetch-Site` other than `same-origin` or `none`, or an `Origin` other than the request origin. The
 * request origin honours `X-Forwarded-Proto` and `X-Forwarded-Host`, as the other origin checks of ViteHub do.
 * Requests without cookies, such as agents with bearer tokens and webhooks, are never cross-origin writes.
 */
export function isCrossOriginWrite(request: Pick<Request, "headers" | "method" | "url">, exclude: readonly string[] = [], publicOrigin?: string): boolean {
  if (safeMethods.has(request.method) || !request.headers.has("cookie")) return false
  const site = request.headers.get("sec-fetch-site")
  const origin = request.headers.get("origin")
  const crossSite = Boolean(site) && site !== "same-origin" && site !== "none"
  if (!crossSite && (!origin || origin === (publicOrigin ?? applicationRequestOrigin(request)))) return false
  return !excluded(new URL(request.url).pathname, exclude)
}

function crossOriginWriteResponse(): Response {
  return Response.json({
    error: {
      code: "VITEHUB_CROSS_ORIGIN_WRITE",
      why: "This request carries cookies and comes from another origin. The app takes writes with cookies from its own pages only.",
    },
  }, { status: 403, headers: { "cache-control": "no-store" } })
}

/** True when the `VITEHUB_TRUST_PROXY` variable of the server is `1` or `true`. It is read on each request. */
export function trustProxyFromEnv(event: RequestEventLike): boolean {
  const binding = getCloudflareEnv(event)?.VITEHUB_TRUST_PROXY
  const raw = typeof binding === "string" ? binding : globalThis.process?.env?.VITEHUB_TRUST_PROXY
  if (!raw) return false
  if (raw === "1" || raw === "true") return true
  if (raw === "0" || raw === "false") return false
  const value = raw.trim().toLowerCase()
  return value === "1" || value === "true"
}

function usePublicOrigin(event: RequestEventLike): void {
  const origin = cachedConfiguredAppOrigin(event, event.req)
  if (!origin) return
  setApplicationRequestOrigin(event.req, origin)
  if (event.url.origin === origin) return
  const url = new URL(origin)
  url.pathname = event.url.pathname
  url.search = event.url.search
  url.hash = event.url.hash
  event.url = url
}

/**
 * Installs `vitehub({ trustProxy, sameOriginWrites })` on a Nitro app. A `request` hook runs before the hooks of other
 * plugins: it trusts the proxy headers when `trustProxy` or `VITEHUB_TRUST_PROXY` is on, then applies `publicOrigin`.
 * `sameOriginWrites` wraps `nitroApp.fetch`, the entry of every preset, so a cross-origin write gets 403 before any
 * middleware or route runs.
 */
export function installRequestPolicy(nitroApp: NitroAppLike, options: RequestPolicyOptions): void {
  if (nitroApp.hooks) {
    const applyTrustProxy = options.trustProxyAddress ? trustProxyHeaders : trustForwardedProto
    const hook: RequestHook = (event) => {
      if (options.trustProxy || trustProxyFromEnv(event)) applyTrustProxy(event)
      if (options.publicOrigin) usePublicOrigin(event)
    }
    const requestHooks = nitroApp.hooks._hooks?.request
    if (Array.isArray(requestHooks)) requestHooks.unshift(hook)
    else nitroApp.hooks.hook("request", hook)
  }
  const sameOriginWrites = options.sameOriginWrites
  const fetch = nitroApp.fetch
  if (!sameOriginWrites || !(fetch instanceof Function)) return
  const normalizedExclude = normalizeExcludePrefixes(sameOriginWrites.exclude)
  const usePublic = Boolean(options.publicOrigin)
  nitroApp.fetch = (request: Request, ...rest: unknown[]) => {
    if (!safeMethods.has(request.method) && request.headers.has("cookie")) {
      const site = request.headers.get("sec-fetch-site")
      const origin = request.headers.get("origin")
      const crossSite = Boolean(site) && site !== "same-origin" && site !== "none"
      const publicOrigin = usePublic ? cachedConfiguredAppOrigin(request, request) : undefined
      if ((crossSite || (origin && origin !== (publicOrigin ?? applicationRequestOrigin(request)))) && !excluded(new URL(request.url).pathname, normalizedExclude, true)) {
        return crossOriginWriteResponse()
      }
    }
    return Reflect.apply(fetch, nitroApp, [request, ...rest])
  }
}

import { isLocalHostname, isLoopbackHostname } from "../loopback.ts"

function firstHeaderValue(headers: Headers, name: string): string | undefined {
  return headers.get(name)?.split(",", 1)[0]?.trim() || undefined
}

const applicationOriginKey = Symbol.for("vitehub.request.application-origin")
const requestGlobals: typeof globalThis & { [applicationOriginKey]?: WeakMap<object, string> } = globalThis

export function setApplicationRequestOrigin(request: Pick<Request, "headers" | "url">, origin: string): void {
  const origins = requestGlobals[applicationOriginKey] ??= new WeakMap<object, string>()
  origins.set(request, origin)
}

export function applicationRequestOrigin(request: Pick<Request, "headers" | "url">): string {
  return requestGlobals[applicationOriginKey]?.get(request) ?? forwardedRequestOrigin(request)
}

/**
 * The origin URL that the client used for `request`. Reuses `url` without allocating a second `URL` when no
 * `X-Forwarded-Proto` / `X-Forwarded-Host` header changes the origin, or when the forwarded values are invalid.
 */
export function resolveForwardedOriginURL(request: Pick<Request, "headers" | "url">, url: URL = new URL(request.url)): URL {
  const rawProto = firstHeaderValue(request.headers, "x-forwarded-proto")
  const rawHost = firstHeaderValue(request.headers, "x-forwarded-host")
  if (!rawProto && !rawHost) return url
  const forwardedProtocol = rawProto?.toLowerCase()
  const baseProtocol = url.protocol.slice(0, -1)
  const protocol = forwardedProtocol === "http" || forwardedProtocol === "https" ? forwardedProtocol : baseProtocol
  const host = rawHost ?? url.host
  if (protocol === baseProtocol && host === url.host) return url
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\s/\\?#@]/.test(host)) return url
  try {
    return new URL(`${protocol}://${host}`)
  }
  catch {
    return url
  }
}

/**
 * The origin that the client used for `request`. A TLS-terminating proxy sends the client scheme in
 * `X-Forwarded-Proto` and the client host in `X-Forwarded-Host`. Each proxy appends its value, so the first value wins.
 * Without these headers, or with values that are not valid, the result is the origin of `request.url`.
 */
export function forwardedRequestOrigin(request: Pick<Request, "headers" | "url">): string {
  return resolveForwardedOriginURL(request).origin
}

/**
 * Whether a request came in on one of the public `origins` of the app, such as the origin of `vitehub({ publicUrl })`.
 * It compares the host that the client used, so a proxy that does not forward the scheme still matches. A loopback
 * host, such as `localhost:3000` for a preview or a proxy that does not forward the host, also matches: it cannot be a
 * second public hostname. Every request matches when `origins` is empty.
 */
export function matchesPublicOrigin(request: Pick<Request, "headers" | "url">, origins: readonly string[]): boolean {
  if (origins.length === 0) return true
  const { host, hostname } = resolveForwardedOriginURL(request)
  return isLoopbackHostname(hostname) || origins.some(origin => new URL(origin).host === host)
}

/**
 * Whether a browser treats `origin` as secure: `https:`, or `http:` on a loopback host (`localhost`, `*.localhost`,
 * `127.0.0.0/8`, or `[::1]`). A route that answers with a secret, or builds a URL that carries one, needs this.
 */
export function isSecureOrigin(origin: string): boolean {
  if (!URL.canParse(origin)) return false
  const { protocol, hostname } = new URL(origin)
  if (protocol === "https:") return true
  if (protocol !== "http:") return false
  return isLocalHostname(hostname)
}

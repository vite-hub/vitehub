import { isLocalHostname, isLoopbackHostname } from "../loopback.ts"

function firstValue(raw: string): string | undefined {
  const comma = raw.indexOf(",")
  const trimmed = (comma === -1 ? raw : raw.slice(0, comma)).trim()
  return trimmed || undefined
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
 * The URL carrying the origin that the client used for `request`, reusing `parsedUrl` when already parsed and
 * fast-pathing absent or matching `X-Forwarded-Proto` and `X-Forwarded-Host` headers.
 */
export function forwardedRequestOriginUrl(request: Pick<Request, "headers" | "url">, parsedUrl?: URL): URL {
  const url = parsedUrl ?? new URL(request.url)
  const rawProtocol = request.headers.get("x-forwarded-proto")
  const rawHost = request.headers.get("x-forwarded-host")
  if (rawProtocol === null && rawHost === null) return url
  const forwardedProtocol = rawProtocol ? firstValue(rawProtocol)?.toLowerCase() : undefined
  const forwardedHost = rawHost ? firstValue(rawHost) : undefined
  const hasProtocol = forwardedProtocol === "http" || forwardedProtocol === "https"
  if (!hasProtocol && !forwardedHost) return url
  const currentProtocol = url.protocol.slice(0, -1)
  const protocol = hasProtocol ? forwardedProtocol : currentProtocol
  const host = forwardedHost ?? url.host
  if (protocol === currentProtocol && host === url.host) return url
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
export function forwardedRequestOrigin(request: Pick<Request, "headers" | "url">, parsedUrl?: URL): string {
  return forwardedRequestOriginUrl(request, parsedUrl).origin
}

/**
 * Whether a request came in on one of the public `origins` of the app, such as the origin of `vitehub({ publicUrl })`.
 * It compares the host that the client used, so a proxy that does not forward the scheme still matches. A loopback
 * host, such as `localhost:3000` for a preview or a proxy that does not forward the host, also matches: it cannot be a
 * second public hostname. Every request matches when `origins` is empty.
 */
export function matchesPublicOrigin(request: Pick<Request, "headers" | "url">, origins: readonly string[]): boolean {
  if (origins.length === 0) return true
  const { host, hostname } = forwardedRequestOriginUrl(request)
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

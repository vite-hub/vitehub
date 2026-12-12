/**
 * Contract: shared internal runtime types and helpers for `@vite-hub/compress` Nitro installers.
 * Defines `NitroAppLike`, `CompressInstallOptions`, `isExcludedPath`, and `installCompressWithCodecs`.
 * Wraps `nitroApp.fetch` to skip internal Nitro sub-requests and excluded path prefixes,
 * resolves codecs lazily on first request so `workerd` global-scope I/O limits never block startup,
 * runs response compression and ETag validation, and appends `Server-Timing` in dev mode only.
 * Not exported from the package root; does not import `node:*`.
 */
import type { CodecRegistry } from "../codecs.ts"
import { createCompressorInternal, type CompressDecision, type InternalCompressor } from "../compressor.ts"
import { DEFAULT_ENCODINGS, DEFAULT_THRESHOLD } from "../defaults.ts"
import type { CompressPolicy, Encoding } from "../types.ts"

/** Minimal Nitro application surface needed to wrap `fetch`. */
export interface NitroAppLike {
  fetch?: unknown
  h3?: { fetch?: unknown }
}

/** Resolved compression policy passed by the generated Nitro plugin to `installCompress`. */
export interface CompressInstallOptions extends CompressPolicy {
  dev?: boolean
}

/** Partial options accepted by the public `@vite-hub/compress/nitro` installer. */
export interface InstallCompressOptions {
  compressor?: CompressPolicy["compressor"]
  dev?: boolean
  encodings?: readonly Encoding[]
  etag?: boolean
  exclude?: readonly string[]
  threshold?: number
}

/** Resolves partial Nitro installer options using production or dev defaults. */
export function resolveNitroInstallOptions(options: InstallCompressOptions = {}): CompressInstallOptions {
  const dev = options.dev === true
  return {
    compressor: options.compressor ?? (dev ? "off" : "server"),
    dev,
    encodings: options.encodings ? [...options.encodings] : [...DEFAULT_ENCODINGS],
    etag: options.etag ?? true,
    exclude: options.exclude ? [...options.exclude] : [],
    threshold: options.threshold ?? DEFAULT_THRESHOLD,
  }
}

type FetchHandler = (this: unknown, request: Request, ...rest: unknown[]) => Response | Promise<Response>

function isFetchHandler(value: unknown): value is FetchHandler {
  return typeof value === "function"
}

function isExternalRequest(request: Request): boolean {
  return "runtime" in request && Reflect.get(request, "runtime") !== undefined
}

function requestPathname(url: string): string | undefined {
  try {
    return new URL(url).pathname
  }
  catch {
    try {
      return new URL(url, "http://localhost").pathname
    }
    catch {
      return undefined
    }
  }
}

function appendServerTiming(response: Response, decision: CompressDecision, durationMs: number): Response {
  if (response.status < 200) return response
  const metric = `vitehub-compress;dur=${durationMs.toFixed(1)};desc="${decision}"`
  try {
    response.headers.append("server-timing", metric)
    return response
  }
  catch {
    const headers = new Headers(response.headers)
    headers.append("server-timing", metric)
    const init: ResponseInit = response.headers.has("content-encoding")
      // SAFETY: workerd reads encodeBody: "manual" on ResponseInit so it does not double-encode bodies that already carry Content-Encoding.
      ? { status: response.status, statusText: response.statusText, headers, encodeBody: "manual" } as ResponseInit
      : { status: response.status, statusText: response.statusText, headers }
    return new Response(response.body, init)
  }
}

/**
 * Whether `pathname` matches any configured exclude prefix: either the exact path
 * or a subpath below it (for example `/api/stream` matches `/api/stream` and
 * `/api/stream/events`, but not `/api/streaming`).
 */
export function isExcludedPath(pathname: string, exclude: readonly string[]): boolean {
  return exclude.some((prefix) => {
    const path = prefix.replace(/\/+$/, "")
    return pathname === path || pathname.startsWith(`${path}/`)
  })
}

/**
 * Wraps `nitroApp.fetch` with response compression and ETag validation using `codecs`.
 * Accepts a `CodecRegistry` or a lazy factory so runtimes like `workerd` probe codecs inside
 * the first request handler rather than global scope.
 * Skips internal Nitro sub-requests (those without `request.runtime`) and excluded path prefixes.
 * In dev mode, emits `Server-Timing` and leaves `>= 400` responses unencoded so Nitro's dev
 * error overlay script is not corrupted.
 */
export function installCompressWithCodecs(
  nitroApp: NitroAppLike,
  options: CompressInstallOptions,
  codecs: CodecRegistry | (() => CodecRegistry),
): void {
  const activeEncodings = options.compressor === "server" ? options.encodings : []
  if (!options.etag && activeEncodings.length === 0) return

  const target = nitroApp.h3 && isFetchHandler(nitroApp.h3.fetch) ? nitroApp.h3 : nitroApp
  const originalFetch = target.fetch
  if (!isFetchHandler(originalFetch)) return

  const dev = options.dev === true
  let compressor: InternalCompressor | undefined
  let devFallback: InternalCompressor | undefined

  function resolveCompressors(): { compressor: InternalCompressor, devFallback: InternalCompressor | undefined } {
    if (!compressor) {
      const registry = typeof codecs === "function" ? codecs() : codecs
      compressor = createCompressorInternal(registry, {
        compressor: options.compressor,
        dev,
        encodings: activeEncodings,
        etag: options.etag,
        threshold: options.threshold,
      })
      devFallback = dev && activeEncodings.length > 0
        ? createCompressorInternal(registry, {
            compressor: options.compressor,
            dev: true,
            encodings: [],
            etag: options.etag,
            threshold: options.threshold,
          })
        : undefined
    }
    return { compressor, devFallback }
  }

  target.fetch = async function wrappedFetch(this: unknown, request: Request, ...rest: unknown[]): Promise<Response> {
    const receiver = this ?? target
    const callUpstream = () => originalFetch.call(receiver, request, ...rest)

    if (!isExternalRequest(request)) return callUpstream()

    if (options.exclude.length > 0) {
      const pathname = requestPathname(request.url)
      if (pathname !== undefined && isExcludedPath(pathname, options.exclude)) return callUpstream()
    }

    const upstream = await callUpstream()
    const resolved = resolveCompressors()

    if (!dev) return resolved.compressor.respond(request, upstream)

    const active = resolved.devFallback && upstream.status >= 400 ? resolved.devFallback : resolved.compressor
    const { response, decision, durationMs } = await active.respondWithDecision(request, upstream)
    return appendServerTiming(response, decision, durationMs)
  }
}

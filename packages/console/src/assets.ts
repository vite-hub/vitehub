/** The files that the Console serves for apps of one ViteHub version: the page tools pill parts and the hosted Comments embed. */
export interface ConsoleAssets {
  /** Set to false when the host handles compression. */
  compress?: boolean
  /** The page tools pill parts, by file name, such as `page-tool.js` and `account.js`, with a hash of each content. */
  page: Record<string, { hash: string, source: string }>
  /**
   * The hosted Comments embed of `@vite-hub/comments`, by path: `hosted-comments.js`, the script that a static site
   * loads, `hosted-comments/tools.js`, the pill that it imports when a review starts, and `hosted-comments/frame.js`, the
   * Console frame script. Each is one self-contained file.
   */
  hostedComments: Record<string, string>
  /** The version of `vite-hub` that the files come from. */
  version: string
}

const scriptHeaders = {
  "access-control-allow-origin": "*",
  "content-type": "text/javascript; charset=utf-8",
  "cross-origin-resource-policy": "cross-origin",
  "x-content-type-options": "nosniff",
}
const immutable = "public, max-age=31536000, immutable"
const shortCache = "public, max-age=300"
const encoder = new TextEncoder()

type AssetEncoding = "br" | "gzip"

interface CachedAsset {
  br?: Uint8Array<ArrayBuffer> | null
  gzip?: Uint8Array<ArrayBuffer> | null
  hash: string
  raw: Uint8Array<ArrayBuffer>
}

const encodedCache = new WeakMap<ConsoleAssets, Map<string, CachedAsset>>()

function notFound(message: string): Response {
  return Response.json({ code: "NOT_FOUND", message, ok: false, status: 404 }, { headers: { "access-control-allow-origin": "*", "cache-control": "no-store" }, status: 404 })
}

function readOnly(request: Request): Response | undefined {
  if (request.method === "GET" || request.method === "HEAD") return undefined
  return new Response(null, { headers: { allow: "GET, HEAD" }, status: 405 })
}

function contentHash(raw: Uint8Array<ArrayBuffer>): string {
  const crypto = globalThis.process?.getBuiltinModule?.("node:crypto")
  if (crypto) return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16)
  let a = 0x811c9dc5
  let b = 0x01000193
  for (const byte of raw) {
    a = Math.imul(a ^ byte, 0x01000193) >>> 0
    b = Math.imul(b ^ byte, 0x85ebca6b) >>> 0
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0")
}

function cachedAsset(assets: ConsoleAssets, key: string, source: string, knownHash?: string): CachedAsset {
  let byKey = encodedCache.get(assets)
  if (!byKey) {
    byKey = new Map()
    encodedCache.set(assets, byKey)
  }
  let entry = byKey.get(key)
  if (!entry) {
    const raw = encoder.encode(source)
    entry = { hash: knownHash ?? contentHash(raw), raw }
    byKey.set(key, entry)
  }
  return entry
}

function preferredEncoding(header: string | null): AssetEncoding | undefined {
  if (!header) return undefined
  let best: AssetEncoding | undefined
  let bestWeight = 0
  for (const part of header.split(",")) {
    const [rawName, ...params] = part.split(";")
    const name = rawName?.trim().toLowerCase()
    if (name !== "br" && name !== "gzip") continue
    const qParam = params.map(param => param.trim().split("=")).find(([key]) => key?.trim().toLowerCase() === "q")?.[1]
    const weight = qParam === undefined ? 1 : Number.parseFloat(qParam)
    if (Number.isNaN(weight) || weight <= 0) continue
    if (weight > bestWeight || (weight === bestWeight && name === "br" && best === "gzip")) {
      best = name
      bestWeight = weight
    }
  }
  return best
}

function compress(entry: CachedAsset, encoding: AssetEncoding): Uint8Array<ArrayBuffer> | null {
  const existing = entry[encoding]
  if (existing !== undefined) return existing
  const zlib = globalThis.process?.getBuiltinModule?.("node:zlib")
  if (!zlib) {
    entry[encoding] = null
    return null
  }
  const output = encoding === "br"
    ? zlib.brotliCompressSync(entry.raw, {
      params: {
        [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
        [zlib.constants.BROTLI_PARAM_QUALITY]: 6,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.raw.byteLength,
      },
    })
    : zlib.gzipSync(entry.raw)
  const result = output.byteLength < entry.raw.byteLength ? new Uint8Array(output) : null
  entry[encoding] = result
  return result
}

function matchesNoneMatch(header: string | null, etag: string): boolean {
  if (!header) return false
  const trimmed = header.trim()
  if (trimmed === "*") return true
  return trimmed.split(",").some((tag) => {
    const value = tag.trim()
    return value === etag || value === `W/${etag}`
  })
}

function serveScript(request: Request, entry: CachedAsset, cacheControl: string, compressAtOrigin: boolean): Response {
  const wanted = compressAtOrigin ? preferredEncoding(request.headers.get("accept-encoding")) : undefined
  const compressed = wanted ? compress(entry, wanted) : null
  const encoding = compressed ? wanted : undefined
  const payload = compressed ?? entry.raw
  const etag = encoding ? `"${entry.hash}-${encoding}"` : `"${entry.hash}"`
  if (matchesNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new Response(null, {
      headers: {
        "access-control-allow-origin": "*",
        "cache-control": cacheControl,
        "cross-origin-resource-policy": "cross-origin",
        etag,
        vary: "Accept-Encoding",
      },
      status: 304,
    })
  }
  const baseHeaders = {
    ...scriptHeaders,
    "cache-control": cacheControl,
    "content-length": String(payload.byteLength),
    etag,
    vary: "Accept-Encoding",
  }
  const headers = encoding ? { ...baseHeaders, "content-encoding": encoding } : baseHeaders
  return new Response(request.method === "HEAD" ? null : payload, { headers })
}

/**
 * Serve the page tools pill parts for apps. `/page/<version>/<file>` moves to `/page/<version>/<hash>/<file>`, the URL of
 * the current content, which never changes and is cached for a year. The move keeps the query, so `page-tool.js` keeps its
 * `base`. An app on another ViteHub version gets the Console's version: the Console serves one version of each part.
 */
export function serveConsolePageAsset(request: Request, assets: ConsoleAssets): Response {
  const refused = readOnly(request)
  if (refused) return refused
  const url = new URL(request.url)
  const match = /^\/page\/([^/]+)\/(?:([0-9a-f]+)\/)?([^/]+)$/.exec(url.pathname)
  const asset = match && Object.hasOwn(assets.page, match[3] ?? "") ? assets.page[match[3] ?? ""] : undefined
  if (!match || !asset) return notFound("The Console has no such page tools file.")
  const [, version, hash, file] = match
  if (version === assets.version && hash === asset.hash) {
    return serveScript(request, cachedAsset(assets, `page:${file}`, asset.source, asset.hash), immutable, assets.compress !== false)
  }
  return new Response(null, {
    headers: {
      "access-control-allow-origin": "*",
      "cache-control": version === assets.version && hash === undefined ? shortCache : "no-store",
      location: `/page/${assets.version}/${asset.hash}/${file}${url.search}`,
    },
    status: 307,
  })
}

/**
 * Serve the hosted Comments embed: `/hosted-comments.js` and `/hosted-comments/<file>`. Any site may load them as
 * module scripts. Their names stay the same across deploys, so they are cached for a short time. No file imports another
 * file by a hashed name, so a file that a page keeps from an earlier deploy works with the files of the current one.
 */
export function serveHostedComments(request: Request, assets: ConsoleAssets): Response {
  const refused = readOnly(request)
  if (refused) return refused
  const path = new URL(request.url).pathname.slice(1)
  const source = Object.hasOwn(assets.hostedComments, path) ? assets.hostedComments[path] : undefined
  if (source === undefined) return notFound("The Console has no such hosted Comments file.")
  return serveScript(request, cachedAsset(assets, `hosted:${path}`, source), shortCache, assets.compress !== false)
}

/** The files that the Console serves for apps of one ViteHub version: the page tools pill parts and the hosted Comments embed. */
export interface ConsoleAssets {
  /** The page tools pill parts, by file name, such as `page-tool.js` and `account.js`, with a hash of each content. */
  page: Record<string, { hash: string, source: string }>
  /**
   * The hosted Comments embed of `@vite-hub/comments`, by path: `hosted-comments.js`, the script that a static site
   * loads, and `hosted-comments/<file>`, the Console frame script and the chunks.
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

function notFound(message: string): Response {
  return Response.json({ code: "NOT_FOUND", message, ok: false, status: 404 }, { headers: { "access-control-allow-origin": "*", "cache-control": "no-store" }, status: 404 })
}

function readOnly(request: Request): Response | undefined {
  if (request.method === "GET" || request.method === "HEAD") return undefined
  return new Response(null, { headers: { allow: "GET, HEAD" }, status: 405 })
}

function body(request: Request, source: string): string | null {
  return request.method === "HEAD" ? null : source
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
    return new Response(body(request, asset.source), { headers: { ...scriptHeaders, "cache-control": immutable } })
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

/** The paths of the hosted Comments embed whose name stays the same across versions, so they are cached for a short time. */
export const hostedCommentsStablePaths = ["hosted-comments.js", "hosted-comments/frame.js"]

/**
 * Serve the hosted Comments embed: `/hosted-comments.js` and `/hosted-comments/<file>`. Any site may load them as
 * module scripts. The two stable names are cached for a short time, and the hashed chunks for a year.
 */
export function serveHostedComments(request: Request, assets: ConsoleAssets): Response {
  const refused = readOnly(request)
  if (refused) return refused
  const path = new URL(request.url).pathname.slice(1)
  const source = Object.hasOwn(assets.hostedComments, path) ? assets.hostedComments[path] : undefined
  if (source === undefined) return notFound("The Console has no such hosted Comments file.")
  return new Response(body(request, source), { headers: { ...scriptHeaders, "cache-control": hostedCommentsStablePaths.includes(path) ? shortCache : immutable } })
}

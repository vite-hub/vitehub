/** The Cache Storage name that the runtime and the service worker share. The entry module exports it as `cacheName`. */
export const vivariCacheName = "vitehub-vivari"

/**
 * Returns the source of the service worker that `prepareVivariAssets()` serves in front of Vivari's own `sw.js`.
 *
 * Its fetch listener runs before Vivari's, and it does four things for previews on the same origin as the page:
 * - It serves the preview script from Cache Storage, where the `vivari()` runtime writes it, and puts a tag for it at
 *   the start of the `<head>` of every preview HTML page, so the script runs before the page's own scripts. Vivari has
 *   already put inline scripts in the page, and their text has a `<head>` in it, so only a tag before the first script
 *   counts. A page without one gets the script first, after a doctype that keeps it in standards mode.
 * - A preview page often changes its address to a path without `/preview/<port>` (a router's `history.replaceState`).
 *   A reload of that frame, or a link from it, is a frame navigation to that path. The wrapper sends it back to the
 *   preview with a 307 that keeps the method and body. Navigations from a preview address stay with Vivari's own
 *   redirect. A frame navigation that a page of another origin, or no page, started is the runner page itself, so it
 *   goes to the network.
 * - A request from such a page for a path without `/preview/<port>` goes to the server of that port, as Vivari does for
 *   a page whose address still has the prefix.
 * - A request for one of the `networkPaths` goes to the network, so a preview page reaches what the host serves there.
 *
 * The port of each preview frame is kept in Cache Storage, so a service worker that the browser stopped and started
 * again still knows it.
 */
export function vivariServiceWorkerSource(options: { assets: string, base: string, networkPaths: readonly string[], vivari: string }): string {
  return `const CACHE = ${JSON.stringify(vivariCacheName)}
const NETWORK_PATHS = ${JSON.stringify([options.assets, `${options.base}vivari.js`, ...options.networkPaths])}
const PREVIEW_SCRIPT = ${JSON.stringify(`${options.assets}preview.js`)}
const STATE = new URL(${JSON.stringify(`${options.assets}state.json`)}, location.origin).href
const PREVIEW_PATH = /^\\/preview\\/(\\d+)(?=\\/|$)/
const frames = new Map()
let lastPort = null
let restored = null
let loaded = false

function restore() {
  restored ??= caches.open(CACHE).then(cache => cache.match(STATE)).then(response => response ? response.json() : {}).then((state) => {
    if (lastPort === null && Number.isInteger(state.port)) lastPort = state.port
    // Saved frames are older than the ones this worker has seen since it started, so they go first and the cap drops them first.
    const current = [...frames]
    frames.clear()
    for (const [id, port] of Array.isArray(state.frames) ? state.frames : []) frames.set(id, port)
    for (const [id, port] of current) {
      frames.delete(id)
      frames.set(id, port)
    }
    while (frames.size > 64) frames.delete(frames.keys().next().value)
  }).catch(() => {}).then(() => { loaded = true })
  return restored
}
restore()

function remember(event, port) {
  lastPort = port
  const id = event.resultingClientId
  if (id) {
    frames.delete(id)
    frames.set(id, port)
    while (frames.size > 64) frames.delete(frames.keys().next().value)
  }
  event.waitUntil(restore().then(() => caches.open(CACHE)).then(cache => cache.put(STATE, new Response(JSON.stringify({ port: lastPort, frames: [...frames] })))).catch(() => {}))
}

function sameOriginPath(href) {
  try {
    const url = new URL(href)
    return url.origin === location.origin ? url.pathname : null
  }
  catch {
    return null
  }
}

function redirectToPreview(port, url) {
  return new Response(null, {
    status: 307,
    headers: {
      location: "/preview/" + port + url.pathname + url.search,
      "cross-origin-embedder-policy": "require-corp",
      "cross-origin-resource-policy": "same-origin",
    },
  })
}

function previewRedirect(event, url) {
  const request = event.request
  if (request.mode === "navigate") {
    if (request.destination !== "iframe") return null
    const referrer = sameOriginPath(request.referrer)
    if (referrer === null || PREVIEW_PATH.test(referrer)) return null
    if (lastPort !== null) return redirectToPreview(lastPort, url)
    return restore().then(() => lastPort === null ? fetch(request) : redirectToPreview(lastPort, url))
  }
  const id = event.clientId
  if (!id) return null
  if (frames.has(id)) return handlePreview(event, frames.get(id), url.pathname + url.search)
  if (loaded) return null
  return restore().then(() => frames.has(id) ? handlePreview(event, frames.get(id), url.pathname + url.search) : routeByClient(event, url))
}

async function previewScript() {
  const cached = await caches.open(CACHE).then(cache => cache.match(new URL(PREVIEW_SCRIPT, location.origin).href)).catch(() => undefined)
  return new Response(cached ? await cached.text() : "", {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-store",
      "cross-origin-resource-policy": "same-origin",
    },
  })
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== location.origin) return
  if (url.pathname === PREVIEW_SCRIPT) {
    event.stopImmediatePropagation()
    event.respondWith(previewScript())
    return
  }
  if (NETWORK_PATHS.some(path => url.pathname.startsWith(path))) {
    event.stopImmediatePropagation()
    return
  }
  const preview = PREVIEW_PATH.exec(url.pathname)
  if (preview) {
    if (event.request.mode === "navigate" && event.request.destination === "iframe") remember(event, Number(preview[1]))
    return
  }
  const response = previewRedirect(event, url)
  if (response === null) return
  event.stopImmediatePropagation()
  event.respondWith(response)
})

const TAG = "<script src=\\"" + PREVIEW_SCRIPT + "\\"></script>"
const respondWith = FetchEvent.prototype.respondWith
FetchEvent.prototype.respondWith = function (response) {
  const request = this.request
  const preview = request.mode === "navigate" && PREVIEW_PATH.test(new URL(request.url).pathname)
  return respondWith.call(this, preview ? Promise.resolve(response).then(withPreviewScript) : response)
}

async function withPreviewScript(response) {
  if (!(response instanceof Response) || !(response.headers.get("content-type") || "").includes("text/html")) return response
  const html = await response.text()
  const script = html.search(/<script/i)
  const tag = /<head(?:\\s[^>]*)?>/i.exec(html) ?? /<html(?:\\s[^>]*)?>/i.exec(html)
  const at = tag && (script === -1 || tag.index < script) ? tag.index + tag[0].length : 0
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  return new Response((at === 0 && /<!doctype html>/i.test(html) ? "<!doctype html>" : html.slice(0, at)) + TAG + html.slice(at), { status: response.status, statusText: response.statusText, headers })
}

importScripts(${JSON.stringify(options.vivari)})
`
}

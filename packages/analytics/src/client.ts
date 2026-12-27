import type { AnalyticsProperties } from "./types.ts"

export type { AnalyticsProperties, AnalyticsProperty } from "./types.ts"

declare const __VITEHUB_APP_BASE_URL__: string | undefined

const startedKey = Symbol.for("vitehub.analytics.pageviews")

function send(name: string, props: AnalyticsProperties, referrer: string): void {
  const base = typeof __VITEHUB_APP_BASE_URL__ === "undefined" ? "" : __VITEHUB_APP_BASE_URL__.replace(/\/$/, "")
  const body = JSON.stringify({ name, props, url: location.href, referrer })
  fetch(`${base}/_vitehub/analytics`, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {})
}

/**
 * Records an event from the browser, such as `track("signup_opened", { plan: "pro" })`. It returns nothing and never
 * throws: a blocked or failed request must not break the page. On the server it does nothing.
 */
export function track(name: string, props: AnalyticsProperties = {}): void {
  if (typeof window !== "undefined") send(name, props, document.referrer)
}

/**
 * Records a `pageview` now and each time the path changes. ViteHub calls it in Nuxt apps and in apps with an
 * `index.html`. Call it once in the client entry of another framework. A second call does nothing.
 */
export function trackPageviews(): void {
  if (typeof window === "undefined" || Reflect.has(globalThis, startedKey)) return
  Reflect.set(globalThis, startedKey, true)
  let path: string | undefined
  const view = () => {
    if (location.pathname === path) return
    send("pageview", {}, path === undefined ? document.referrer : location.origin)
    path = location.pathname
  }
  const start = () => {
    view()
    for (const method of ["pushState", "replaceState"] as const) {
      const change = history[method]
      history[method] = function (...args) {
        change.apply(this, args)
        view()
      }
    }
    addEventListener("popstate", view)
  }
  if (Reflect.get(document, "prerendering") === true) document.addEventListener("prerenderingchange", start, { once: true })
  else start()
}

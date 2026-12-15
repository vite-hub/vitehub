import { readFileSync } from "node:fs"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { Plugin } from "vite"

import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { cloudflareWebContainerHeaders } from "./cloudflare.ts"
import { webContainerErrorDiagnostics } from "./error-diagnostics.ts"
import { matchesWebContainerRoute, normalizeWebContainerPath, webContainerHeaders } from "./routes.ts"

export { matchesWebContainerRoute, webContainerHeaders } from "./routes.ts"

/** `webContainer` options of `vitehub()`. */
export interface WebContainerOptions {
  /**
   * Pages that boot a WebContainer. `/playground` matches that path only. `/playground/**` matches it and every path below it.
   * Other pages keep their headers, so cross-origin embeds there keep working.
   */
  routes: readonly string[]
}

interface NitroRouteRule {
  headers?: Record<string, string>
  [key: string]: unknown
}

const connectRoute = "/webcontainer/connect/:id"
const connectPath = /^\/webcontainer\/connect\/[^/]+$/
const connectPolicies = {
  "Cross-Origin-Opener-Policy": "unsafe-none",
  "Cross-Origin-Embedder-Policy": "unsafe-none",
}

/** Checks the routes and returns a copy. Throws a coded error for a missing or relative route. */
export function resolveWebContainerRoutes(options: WebContainerOptions): string[] {
  const routes = [...options.routes ?? []]
  if (!routes.length) throw webContainerErrorDiagnostics.WEB_CONTAINER_ROUTES_MISSING()
  for (const route of routes) {
    if (typeof route !== "string" || !route.startsWith("/")) throw webContainerErrorDiagnostics.WEB_CONTAINER_ROUTE_INVALID({ route: String(route) })
  }
  return routes
}

/**
 * The Nitro route rules that send the isolation headers on `routes`. `/playground/**` gives a rule for `/playground` and
 * one for the paths below it. A rule that the app already has keeps its other keys and headers.
 */
export function webContainerRouteRules(routes: readonly string[], existing: Record<string, NitroRouteRule> = {}): Record<string, NitroRouteRule> {
  const rules: Record<string, NitroRouteRule> = {}
  for (const route of routes) {
    const path = normalizeWebContainerPath(route)
    const base = path.endsWith("/**") ? path.slice(0, -3) : undefined
    for (const pattern of base === undefined ? [path] : [base || "/", path]) {
      const rule = existing[pattern] ?? {}
      rules[pattern] = { ...rule, headers: { ...rule.headers, ...webContainerHeaders } }
    }
  }
  if (matchesWebContainerRoute(connectRoute, routes)) {
    const rule = existing[connectRoute]
    rules[connectRoute] = { ...rule, headers: { ...rule?.headers, ...connectPolicies } }
  }
  return rules
}

/**
 * Makes the WebContainer pages cross-origin isolated. `vitehub({ webContainer })` adds it for you. It sets the headers in
 * `vite dev` and `vite preview`, and adds Nitro route rules for the built server and for Nuxt.
 * The connection page for a preview in a new tab must keep its cross-origin opener, even when `routes` includes `/**`.
 */
export function webContainerVitePlugin(options: WebContainerOptions): Plugin {
  const routes = resolveWebContainerRoutes(options)
  const staticHeaders = cloudflareWebContainerHeaders(routes, Object.keys(webContainerRouteRules(routes)))

  const connectModule = readFileSync(new URL(import.meta.resolve("@webcontainer/api/connect")), "utf8")
  const connectPage = `<!doctype html><title>Connect preview</title><body><script type="module">${connectModule}\nsetupConnect()</script>`
  const connectHeaders = { "Content-Type": "text/html; charset=utf-8", ...connectPolicies }

  function serve(request: IncomingMessage, response: ServerResponse, next: () => void) {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname
    if (request.method === "GET" && connectPath.test(pathname)) {
      response.writeHead(200, connectHeaders)
      response.end(connectPage)
      return
    }
    if (matchesWebContainerRoute(pathname, routes)) {
      for (const [name, value] of Object.entries(webContainerHeaders)) response.setHeader(name, value)
    }
    next()
  }

  return {
    name: "@vite-hub/web-container/vite",
    config(config, { command }) {
      // SAFETY: Nitro reads its options from the `nitro` key of the Vite config.
      const viteConfig = config as typeof config & { nitro?: { modules?: unknown[], routeRules?: Record<string, NitroRouteRule>, virtual?: Record<string, unknown> } }
      const nitro = (viteConfig.nitro ??= {})
      nitro.routeRules = { ...nitro.routeRules, ...webContainerRouteRules(routes, nitro.routeRules) }
      const handler = "#vitehub/web-container/connect"
      const kit = createNitroServerKit(nitro)
      kit.addHandler({ handler, middleware: true })
      Object.assign(nitro, kit.config)
      const virtual = (nitro.virtual ??= {})
      virtual[handler] = `export default (event) => {
  const { method } = event.req;
  if ((method !== "GET" && method !== "HEAD") || !${connectPath}.test(event.url.pathname)) return;
  return new Response(method === "HEAD" ? null : ${JSON.stringify(connectPage)}, { headers: ${JSON.stringify(connectHeaders)} });
}`
      if (command === "build") {
        const modules = (nitro.modules ??= [])
        if (!modules.includes(staticHeaders)) modules.push(staticHeaders)
      }
    },
    configureServer(server) {
      server.middlewares.use(serve)
    },
    configurePreviewServer(server) {
      server.middlewares.use(serve)
    },
  }
}

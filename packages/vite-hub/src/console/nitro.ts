import { join } from "node:path"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { viteHubBasePath } from "@vite-hub/internal/runtime/page-tools-shared"
import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"

export function mountPath(base: string | undefined, path: string): string {
  return `${viteHubBasePath(base)}${path}`
}

type NitroHandler = { handler: string; lazy?: boolean; meta?: Record<string, unknown>; method?: string | string[]; middleware?: boolean; route?: string }

/**
 * The route `meta` of the Console handler. App Auth access routes leave a request that Nitro routes to it to the
 * Console's own check (`authAccessHandlerMeta` of `@vite-hub/auth/runtime/server`). The exception follows the dispatch,
 * so an app route file on the same path keeps the app Auth access routes.
 */
export const consoleRouteMeta = { vitehubAuthAccess: "handler" } as const

const consoleRouteGuardName = "vite-hub/console-route-guard"

interface ConsoleRouteGuardNitro {
  hooks: { hook: (name: "build:before", callback: () => void) => unknown }
  options: { handlers: ReadonlyArray<NitroHandler> }
  scannedHandlers: ReadonlyArray<{ handler: string, middleware?: boolean, route?: string }>
}

function takesConsoleRoute(routes: ReadonlyArray<string | undefined>, route: string): boolean {
  const path = withoutTrailingSlashes(route)
  return routes.some((taken) => {
    if (taken === path) return true
    if (!taken?.endsWith("/_vitehub/rpc/**")) return false
    const rpc = taken.slice(0, -"/**".length)
    return path === rpc || path.startsWith(`${rpc}/`)
  })
}

function consoleRouteGuard(handler: string): { name: string, setup: (nitro: ConsoleRouteGuardNitro) => void } {
  return {
    name: consoleRouteGuardName,
    setup(nitro) {
      nitro.hooks.hook("build:before", () => {
        const routes = nitro.options.handlers.filter(candidate => candidate.handler === handler).map(candidate => candidate.route)
        const conflict = nitro.scannedHandlers.find(candidate => !candidate.middleware && candidate.route !== undefined && takesConsoleRoute(routes, candidate.route))
        if (!conflict) return
        throw viteHubErrorDiagnostics.VITE_HUB_R0040({ message: `Cannot mount the ViteHub Console handler at "${conflict.route}" because the app route "${conflict.handler}" uses that path. Move the app route to another path.` })
      })
    },
  }
}

function withoutTrailingSlashes(path: string): string {
  return path.replace(/\/+$/, "")
}

function isConsoleRouteGuard(value: unknown): boolean {
  return value instanceof Object && "name" in value && value.name === consoleRouteGuardName
}

/**
 * Add the Console route of the app: lazy handlers under `<base>/_vitehub`. The ViteHub Console and the CLI `POST` signed
 * calls to `/_vitehub/rpc/<operation>`. A browser that opens `/_vitehub` or `/_vitehub/<page>` goes to the page of the app with the
 * pill. In an app without Comments, `hostedComments` adds the Hosted Comments pill of the ViteHub Console to the pages,
 * and the browser goes back to the page with it. Without either, the browser goes to that page of the app in the ViteHub
 * Console. See `server/site-entry.ts`.
 * `/_vitehub/site` takes the tokens of the Console: impersonation and Content preview in every app, and with
 * `siteAccess`, in an app with Comments, Site access. See `server/site.ts`.
 */
export function addConsoleRpcHandler(
  nitro: { handlers?: Array<{ handler: string; route?: string }>; modules?: unknown[]; plugins?: string[]; routes?: Record<string, unknown> },
  consoleRuntimeRoot: string,
  base?: string,
  options: { siteAccess?: boolean, hostedComments?: boolean } = {},
): void {
  const kit = createNitroServerKit(nitro)
  // SAFETY: The Console adds Nitro handlers with a string handler and an optional route.
  const handlers = kit.config.handlers as NitroHandler[]
  const consoleEntry = join(consoleRuntimeRoot, "server/entry.js")
  const siteAccessEntry = join(consoleRuntimeRoot, "server/entry-site-access.js")
  const hostedCommentsEntry = join(consoleRuntimeRoot, "server/entry-hosted-comments.js")
  const entries = [consoleEntry, siteAccessEntry, hostedCommentsEntry]
  const hostedComments = !options.siteAccess && options.hostedComments === true
  const handler = options.siteAccess ? siteAccessEntry : hostedComments ? hostedCommentsEntry : consoleEntry
  const suffixes = ["/_vitehub/**", "/_vitehub", "/_vitehub/rpc/**", "/_vitehub/site"]
  const retainedHandlers = handlers.filter(candidate => !entries.includes(candidate.handler) || !suffixes.some(suffix => candidate.route?.endsWith(suffix)))
  handlers.splice(0, handlers.length, ...retainedHandlers)

  const routes = suffixes.map(path => mountPath(base, path))
  const taken = (path: string) => takesConsoleRoute(routes, path)
  const conflict = retainedHandlers.find(candidate => candidate.route !== undefined && taken(candidate.route))
  if (conflict) {
    throw viteHubErrorDiagnostics.VITE_HUB_R0040({ message: `Cannot mount the ViteHub Console handler at "${conflict.route}" because that route already uses "${conflict.handler}".` })
  }
  const routeConflict = Object.keys(nitro.routes ?? {}).find(taken)
  if (routeConflict) {
    throw viteHubErrorDiagnostics.VITE_HUB_R0040({ message: `Cannot mount the ViteHub Console handler at "${routeConflict}" because the Nitro routes option uses that path. Move the app route to another path.` })
  }
  for (const route of routes) kit.addHandler({ handler, lazy: true, meta: { ...consoleRouteMeta }, route }, "end")
  const operationLoader = join(consoleRuntimeRoot, "operation-loader.js")
  const hostedCommentsLoader = join(consoleRuntimeRoot, "hosted-comments-loader.js")
  const plugins = (nitro.plugins ?? []).filter(plugin => plugin !== hostedCommentsLoader)
  nitro.plugins = [...new Set([...hostedComments ? [hostedCommentsLoader] : [], ...plugins, operationLoader])]

  // SAFETY: The kit preserves the caller's Nitro handler array while adding the Console routes.
  nitro.handlers = kit.config.handlers as Array<{ handler: string; route?: string }>
  nitro.modules = [...(nitro.modules ?? []).filter(module => !isConsoleRouteGuard(module)), consoleRouteGuard(handler)]
}

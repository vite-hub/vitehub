import { resolveAccessRoutePath } from "./application-path.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { cachedMethods, createCachingRouteRuleFinder, hasCachingRouteRules, type RouteRuleEntry, type RouteRules } from "./route-rule-cache.ts"

import type { ResolvedAuthAccessRoute } from "./types.ts"

function accessRoutePattern(route: string, baseURL: string, authRoute = false): string {
  const { path, recursive } = resolveAccessRoutePath(route, baseURL, authRoute)
  const literal = path.replace(/[\\:(){}*?+]/g, "\\$&")
  return recursive ? `${literal}/**` : literal
}

/**
 * Stops the build when a route rule caches or prerenders a path that `access.routes` guards. The cache would keep the
 * response of one visitor and serve it to others. `createCachingRouteRuleFinder` holds the rules of the check. A rule
 * whose paths are all in one route of `publicRoutes` passes, because the middleware guards none of them.
 */
export async function assertNoCachedAccessRoutes(routes: readonly ResolvedAuthAccessRoute[], routeRules: RouteRules, baseURL = "/", publicRoutes: readonly string[] = [], registersAuthRoute = false): Promise<void> {
  const guards = routes.filter(route => !route.method || cachedMethods.includes(route.method.toUpperCase()))
  if (!guards.length || !Object.keys(routeRules).length) return
  const base = baseURL.replace(/\/$/, "")
  const findCachingRule = await createCachingRouteRuleFinder(routeRules, path => `${base}${path}`)
  if (!hasCachingRouteRules(findCachingRule)) return
  const { compareRoutes } = await import("rou3")
  const exceptions = publicRoutes.map((route, index) => accessRoutePattern(route, baseURL, index === 0 && registersAuthRoute))
  const isPublic = (entry: RouteRuleEntry) => exceptions.some(pattern => ["equal", "superset"].includes(compareRoutes(pattern, entry.pattern)))

  for (const guard of guards) {
    const method = guard.method?.toUpperCase()
    const cached = findCachingRule(accessRoutePattern(guard.route, baseURL), { exempt: isPublic, ...method && method !== "GET" ? { methods: [method] } : {} })
    if (!cached) continue
    throw authErrorDiagnostics.AUTH_B0002({
      message: `[vitehub] Route rule ${JSON.stringify(cached.key)} sets \`${cached.name}\` on ${cached.method} requests to paths that the \`access.routes\` entry ${JSON.stringify(guard.route)} guards. A cached or prerendered response is made for one visitor and served to others.`,
    })
  }
}

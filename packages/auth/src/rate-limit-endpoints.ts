import type { Auth, BetterAuthOptions } from "better-auth"
import { getBaseURL, isDynamicBaseURLConfig, resolveBaseURL, trimTrailingSlashes } from "better-auth"
import { addRoute, createRouter, findRoute } from "better-auth-rou3"

type CustomRules = NonNullable<NonNullable<BetterAuthOptions["rateLimit"]>["customRules"]>
type CustomRule = CustomRules[string]
type EndpointMatch = "static" | "pattern" | undefined

const binders = new WeakMap<CustomRules, (auth: Auth) => void>()

function endpointRouter(api: Auth["api"]) {
  const router = createRouter<string>()
  for (const endpoint of Object.values(api)) {
    const { path, options } = endpoint
    if (!path || !options) continue
    const metadata: Record<string, unknown> | undefined = "metadata" in options ? options.metadata : undefined
    if (metadata?.SERVER_ONLY) continue
    const methods = Array.isArray(options.method) ? options.method : [options.method]
    for (const method of methods) addRoute(router, method, path, path)
  }
  return router
}

function matchEndpoint(auth: Auth): (request: Request) => Promise<EndpointMatch> {
  let router: ReturnType<typeof endpointRouter> | undefined
  return async (request) => {
    const context = await auth.$context
    const { advanced, baseURL } = context.options
    const basePath = context.options.basePath || "/api/auth"
    const resolved = isDynamicBaseURLConfig(auth.options.baseURL)
      ? resolveBaseURL(baseURL, basePath, request, undefined, advanced?.trustedProxyHeaders ?? false)
      : context.baseURL || getBaseURL(undefined, basePath, request, undefined, advanced?.trustedProxyHeaders)
    if (!resolved) return
    const mount = trimTrailingSlashes(new URL(resolved).pathname)
    const pathname = new URL(request.url).pathname
    if (mount && !pathname.startsWith(`${mount}/`)) return
    const path = pathname.slice(mount.length)
    if (!path || path.includes("//")) return
    router ??= endpointRouter(auth.api)
    const route = findRoute(router, request.method, path, { params: false })?.data
    if (!route || (!auth.options.advanced?.skipTrailingSlashes && path.endsWith("/") !== route.endsWith("/"))) return
    return !/[:*(){\\]/.test(route) && trimTrailingSlashes(route) === trimTrailingSlashes(path) ? "static" : "pattern"
  }
}

/**
 * These rules count a request only when its path is a static endpoint path of the instance, so that each client
 * address has a fixed set of counters. Exact rules of the app apply as declared; wildcard rules also match parameterized endpoints. Each
 * wildcard rule object also stays under a key that no request path matches, because Better Auth reads the windows of
 * rule objects to decide which stored counters have expired.
 * {@link withEndpointRateLimits} gives the rules the endpoints of the instance; until then, every request counts.
 */
export function endpointRateLimitRules(rules: CustomRules | undefined): CustomRules {
  let match: ((request: Request) => Promise<EndpointMatch>) | undefined
  const guard = (rule: CustomRule): CustomRule => async (request, current) => {
    if (match && !await match(request)) return false
    return typeof rule === "function" ? rule(request, current) : rule
  }
  const guarded: CustomRules = {}
  for (const [path, rule] of Object.entries(rules ?? {})) {
    if (!path.includes("*")) {
      guarded[path] = rule
      continue
    }
    guarded[path] = guard(rule)
    if (rule && typeof rule === "object") guarded[`vitehub:window:${rule.window}`] = rule
  }
  if (!Object.hasOwn(guarded, "**")) guarded["**"] = async (request, current) => !match || await match(request) === "static" ? current : false
  binders.set(guarded, (auth) => {
    match ??= matchEndpoint(auth)
  })
  return guarded
}

/** Give the rules of {@link endpointRateLimitRules} the endpoints of the instance that uses them. */
export function withEndpointRateLimits(auth: Auth): Auth {
  const rules = auth.options?.rateLimit?.customRules
  if (rules) binders.get(rules)?.(auth)
  return auth
}

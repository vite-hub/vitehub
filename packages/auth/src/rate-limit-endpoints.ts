import type { Auth, BetterAuthOptions } from "better-auth"

type CustomRules = NonNullable<NonNullable<BetterAuthOptions["rateLimit"]>["customRules"]>
type CustomRule = CustomRules[string]

const binders = new WeakMap<CustomRules, (auth: Auth) => void>()

function trimTrailingSlashes(path: string): string {
  return path.replace(/\/+$/, "") || "/"
}

function endpointPath(url: string, basePath: string): string {
  const pathname = trimTrailingSlashes(new URL(url).pathname)
  const base = basePath.replace(/\/+$/, "")
  if (!base) return pathname
  if (pathname === base) return "/"
  return pathname.startsWith(`${base}/`) ? trimTrailingSlashes(pathname.slice(base.length)) : pathname
}

function isServerOnly(options: unknown): boolean {
  const metadata: unknown = options && typeof options === "object" ? Reflect.get(options, "metadata") : undefined
  return Boolean(metadata && typeof metadata === "object" && Reflect.get(metadata, "SERVER_ONLY"))
}

function staticEndpointPaths(api: object): Set<string> {
  const paths = new Set<string>()
  for (const endpoint of Object.values(api)) {
    const path: unknown = endpoint && Reflect.get(endpoint, "path")
    if (typeof path !== "string" || /[:*]/.test(path) || isServerOnly(Reflect.get(endpoint, "options"))) continue
    paths.add(trimTrailingSlashes(path))
  }
  return paths
}

function pathOf(url: unknown): string | undefined {
  return typeof url === "string" && URL.canParse(url) ? new URL(url).pathname : undefined
}

function basePaths(auth: Auth, baseURL: string | undefined): string[] {
  const resolved = pathOf(baseURL)
  if (resolved) return [resolved]
  const configured: unknown = auth.options.baseURL
  const fallback = pathOf(configured && typeof configured === "object" ? Reflect.get(configured, "fallback") : configured)
  const basePath = new URL(auth.options.basePath || "/api/auth", "http://localhost").pathname
  return [basePath, ...(fallback && fallback !== "/" ? [fallback] : [])]
}

function servesStaticEndpoint(auth: Auth): (request: Request) => Promise<boolean> {
  let paths: Set<string> | undefined
  return async (request) => {
    if (!URL.canParse(request.url)) return true
    const { baseURL } = await auth.$context
    paths ??= staticEndpointPaths(auth.api)
    const endpoints = paths
    return basePaths(auth, baseURL).some(basePath => endpoints.has(endpointPath(request.url, basePath)))
  }
}

/**
 * These rules count a request only when its path is a static endpoint path of the instance, so that each client
 * address has a fixed set of counters. Exact rules of the app apply as declared; wildcard rules apply to endpoint paths only. Each
 * wildcard rule object also stays under a key that no request path matches, because Better Auth reads the windows of
 * rule objects to decide which stored counters have expired.
 * {@link withEndpointRateLimits} gives the rules the endpoints of the instance; until then, every request counts.
 */
export function endpointRateLimitRules(rules: CustomRules | undefined): CustomRules {
  let serves: ((request: Request) => Promise<boolean>) | undefined
  const counts = async (request: Request) => serves ? serves(request) : true
  const guard = (rule: CustomRule): CustomRule => async (request, current) => {
    if (!await counts(request)) return false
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
  if (!Object.hasOwn(guarded, "**")) guarded["**"] = async (request, current) => await counts(request) ? current : false
  binders.set(guarded, (auth) => {
    serves ??= servesStaticEndpoint(auth)
  })
  return guarded
}

/** Give the rules of {@link endpointRateLimitRules} the endpoints of the instance that uses them. */
export function withEndpointRateLimits(auth: Auth): Auth {
  const rules = auth.options?.rateLimit?.customRules
  if (rules) binders.get(rules)?.(auth)
  return auth
}

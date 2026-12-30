import { authMountRoute, canonicalAccessPath, resolveAccessRoutePath } from "../application-path.ts"
import { authErrorDiagnostics } from "../error-diagnostics.ts"
import { routedToAccessHandler } from "../own-access.ts"
import { unwrapAuthRequest } from "../request.ts"
import { getAuthRuntimeState } from "../runtime-state.ts"

export { applyAuthExtensions } from "../extension.ts"
export { authAccessHandlerMeta } from "../own-access.ts"

import type { AuthAccessIdentityResolver, AuthRuntimeEnvResolver } from "../runtime-state.ts"
import type { AuthDefinition, AuthDefinitionResolver, AuthRequestInput, ResolvedAuthAccessRoute } from "../types.ts"

export function setAuthRuntimeEnvResolver(resolver: AuthRuntimeEnvResolver | undefined, definition?: AuthDefinition): void {
  const state = getAuthRuntimeState()
  if (definition) state.envResolvers?.set(definition as object, resolver as AuthRuntimeEnvResolver)
  else state.envResolver = resolver
}

function assertSamePages(pages: Readonly<Record<string, unknown>> = {}, built: Readonly<Record<string, unknown>>): void {
  const keys = Object.keys(pages)
  if (keys.length === Object.keys(built).length && keys.every(key => Object.hasOwn(built, key) && JSON.stringify(built[key]) === JSON.stringify(pages[key]))) return
  throw authErrorDiagnostics.AUTH_PAGE_ROUTES_INVALID({ message: "`defineAuth()` access.pages is not the map that the build read from server/auth.ts, so the build guards other pages. Write `access` and `access.pages` inline in `defineAuth()`, and restart the dev server after you change them." })
}

/**
 * Stops the server when `access.pages` of the Auth Definition differs from the map that the Nuxt build read, for
 * example when `access` is a variable: the build guards only the pages that it reads. A Definition callback returns its
 * options when Auth resolves them, so the check runs on each result.
 */
export function checkBuiltAuthPages(definition: AuthDefinition, built: Readonly<Record<string, unknown>>): void {
  const { options } = definition
  if (typeof options !== "function") return assertSamePages(options.access?.pages, built)
  const resolve: AuthDefinitionResolver = (context) => {
    const resolved = options(context)
    assertSamePages(resolved.access?.pages, built)
    return resolved
  }
  definition.options = resolve
}

/**
 * Let a trusted server integration authenticate one exact mounted path without a browser session.
 * Resolved users still pass every matching Auth access route's authorize callback, with an empty session.
 */
export function setAuthAccessIdentityResolver(path: string, resolver: AuthAccessIdentityResolver | undefined): void {
  const state = getAuthRuntimeState()
  state.accessIdentityResolvers ??= new Map()
  if (resolver) state.accessIdentityResolvers.set(path, resolver)
  else state.accessIdentityResolvers.delete(path)
}

export interface AuthAccessRouteMatch {
  index: number
  authorize: boolean
  role: boolean
}

function matchesPath(rule: { path: string, recursive: boolean }, pathname: string): boolean {
  return pathname === rule.path || (rule.recursive && (rule.path === "" || pathname.startsWith(`${rule.path}/`)))
}

/**
 * Return a function that lists the access routes that match a request, in Definition order. A request to a path of
 * `publicRoutes` matches no access route.
 */
export function createAuthAccessRouteMatcher(
  routes: readonly ResolvedAuthAccessRoute[],
  publicRoutes: readonly string[] = [],
): (input: AuthRequestInput) => AuthAccessRouteMatch[] {
  const rules = routes.map((route, index) => ({
    index,
    authorize: route.authorize === true,
    role: route.role === true,
    method: route.method?.toUpperCase(),
    ...resolveAccessRoutePath(route.route),
  }))
  const exceptions = publicRoutes.map((route, index) => resolveAccessRoutePath(route, undefined, index === 0 && authMountRoute() !== false))

  return (input) => {
    if (routedToAccessHandler(input)) return []
    const request = unwrapAuthRequest(input)
    const pathname = canonicalAccessPath(new URL(request.url).pathname)
    if (exceptions.some(rule => matchesPath(rule, pathname))) return []
    const method = request.method.toUpperCase()
    return rules
      .filter(rule => (!rule.method || rule.method === method || (rule.method === "GET" && method === "HEAD")) && matchesPath(rule, pathname))
      .map(rule => ({ index: rule.index, authorize: rule.authorize, role: rule.role }))
  }
}

export const runMatchedAccessHandler: symbol = Symbol.for("vitehub.auth.run-matched-access-handler")

type AuthAccessHandler = (input: AuthRequestInput) => Promise<Response | undefined>
type MatchedAccessRunner = (input: AuthRequestInput, matched: readonly AuthAccessRouteMatch[]) => Promise<Response | undefined>

/**
 * The access middleware of generated hosts. A request that no access route matches returns without loading `load()`,
 * so the server starts without Better Auth. Requests share the loaded handler, not the promise of `load()`: a Worker
 * settles a promise only in the request that created it.
 */
export function createLazyAuthAccessHandler(
  routes: readonly ResolvedAuthAccessRoute[],
  load: () => Promise<{ createAuthAccessHandler: (routes: readonly ResolvedAuthAccessRoute[], definition?: undefined, publicRoutes?: readonly string[]) => AuthAccessHandler }>,
  publicRoutes: readonly string[] = [],
): AuthAccessHandler {
  const match = createAuthAccessRouteMatcher(routes, publicRoutes)
  let handler: AuthAccessHandler | undefined
  return async (input) => {
    const matched = match(input)
    if (matched.length === 0) return
    handler ??= (await load()).createAuthAccessHandler(routes, undefined, publicRoutes)
    const runMatched: unknown = Reflect.get(handler, runMatchedAccessHandler)
    return typeof runMatched === "function"
      // SAFETY: `createAuthAccessHandler` attaches `runMatched` with this exact signature under `runMatchedAccessHandler`.
      ? await (runMatched as MatchedAccessRunner)(input, matched)
      : await handler(input)
  }
}

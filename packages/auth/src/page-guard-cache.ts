import { accessPageBeats, createAccessPageMatcher, isUserPage, normalizePagePath } from "./access-pages.ts"
import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { cachingRuleNames, createCachingRouteRuleFinder, hasCachingRouteRules, methodOrder, staticFirstSegment, staticPrefixDisjoint, type RouteRuleEntry, type RouteRules } from "./route-rule-cache.ts"

import type { AuthPages } from "./nuxt-types.ts"
import type { RouteRecordRaw } from "vue-router"

/** A Nuxt page, as `pages:resolved` gives it after Nuxt reads the literal values of `definePageMeta()`. */
export interface NuxtPageLike {
  path: string
  alias?: string | string[]
  meta?: Record<string, unknown>
  children?: NuxtPageLike[]
}

export interface PageGuardCacheOptions {
  /** `router.options.sensitive` of Nuxt. When it is not true, Nuxt matches pages and route rules without case. */
  sensitive?: boolean
  strict?: boolean
  /** `access.pages` of the Auth Definition. It guards the pages that have no `auth` of their own. */
  accessPages?: AuthPages
}

interface AccessPage {
  key: string
  pattern: string
  paths: string
  mode: AuthPages[keyof AuthPages]
}

interface PageTarget {
  pattern: string
  path: string
  auth: unknown
  payload: boolean
  accessPage?: string
}

const guestCachingRuleNames = cachingRuleNames.filter(name => name !== "prerender")

function joinPagePath(prefix: string, path: string): string {
  if (path.startsWith("/")) return path
  if (!path) return prefix
  return `${prefix.replace(/\/$/, "")}/${path}`
}

function isGuestGuard(auth: unknown): boolean {
  return auth === "guest" || (typeof auth === "object" && auth !== null && Reflect.get(auth, "only") === "guest")
}

function isGuarded(auth: unknown): boolean {
  return auth !== undefined && auth !== false
}

const simpleStaticRoutePattern = /^\/(?:[A-Za-z0-9._~%-]+(?:\/[A-Za-z0-9._~%-]+)*)?\/?$/

function isStaticPath(path: string): boolean {
  return !/[\\:()*?+]/.test(path)
}

function payloadPattern(pattern: string): string | undefined {
  if (/\/\*\*(?::\w+)?$/.test(pattern)) return undefined
  return `${pattern.replace(/\/$/, "")}/_payload.json`
}

function parentPath(pattern: string): string {
  return pattern.replace(/\/[^/]*$/, "") || "/"
}

function payloadPages(pattern: string): string[] {
  if (pattern.endsWith("/_payload.json")) return [parentPath(pattern)]
  if (/\/(?:\*|:\w+(?:\([^)]*\))?)$/.test(pattern)) return [pattern, parentPath(pattern)]
  return [pattern]
}

function normalizePattern(pattern: string, sensitive?: boolean): string {
  return pattern.replace(/\\.|:\w+(?:\([^)]*\))?|[^\\:]+/g, token => token[0] === "\\" || token[0] === ":" ? token : normalizePagePath(token, sensitive))
}

function pageTargets(pages: readonly NuxtPageLike[], toPatterns: (path: string) => string[], prefixes: readonly string[] = ["/"], inherited?: unknown): PageTarget[] {
  const targets: PageTarget[] = []
  for (const page of pages) {
    const auth = page.meta?.auth === undefined ? inherited : page.meta.auth
    const paths = [page.path, ...[page.alias ?? []].flat()].flatMap(path => path.startsWith("/") ? [path] : prefixes.map(prefix => joinPagePath(prefix, path)))
    if (!page.children?.some(child => child.path === "")) {
      for (const path of paths) {
        for (const pattern of toPatterns(path)) {
          targets.push({ pattern, path, auth, payload: false })
          const payload = payloadPattern(pattern)
          if (payload) targets.push({ pattern: payload, path, auth, payload: true })
        }
      }
    }
    if (page.children?.length) targets.push(...pageTargets(page.children, toPatterns, paths, auth))
  }
  return targets
}

/**
 * Stops the build when a route rule caches or prerenders a page that `definePageMeta({ auth })` or `access.pages`
 * guards, or its payload.
 * The page guard runs when the server renders the page, so a cached page keeps the render, or the redirect, of one
 * visitor and serves it to all visitors. The check reads `auth` only when Nuxt reads it at build time, that is when
 * `definePageMeta()` sets it to a literal value.
 *
 * A rule that caches does not count when it keeps no guarded response:
 * - the rule key is the static path of a public page, or the payload of that path. Vue Router selects a static page
 *   before a dynamic page. A public page with a dynamic path does not exempt a rule, because rou3 can read its path
 *   only as a wider pattern, or
 * - the server does not render the cached paths, because `ssr: false` applies on them for the request method.
 */
export async function assertNoCachedPageGuards(pages: readonly NuxtPageLike[], routeRules: RouteRules, options: PageGuardCacheOptions = {}): Promise<void> {
  if (!pages.length || !Object.keys(routeRules).length) return
  const normalize = (pattern: string) => normalizePattern(pattern, options.sensitive)
  const findCachingRule = await createCachingRouteRuleFinder(routeRules, normalize)
  if (!hasCachingRouteRules(findCachingRule)) return

  const [{ vueRouterToRou3 }, { compareRoutes, routesOverlap }] = await Promise.all([import("unrouting"), import("rou3")])
  const compareCache = new Map<string, ReturnType<typeof compareRoutes>>()
  const overlapCache = new Map<string, boolean>()
  const memoCompare = (left: string, right: string) => {
    if (left === right) return "equal"
    if (staticPrefixDisjoint(left, right)) return "disjoint"
    const key = `${left}\0${right}`
    let relation = compareCache.get(key)
    if (relation === undefined) {
      relation = compareRoutes(left, right)
      compareCache.set(key, relation)
    }
    return relation
  }
  const memoOverlap = (left: string, right: string) => {
    if (left === right) return true
    if (staticPrefixDisjoint(left, right)) return false
    const key = left <= right ? `${left}\0${right}` : `${right}\0${left}`
    let overlaps = overlapCache.get(key)
    if (overlaps === undefined) {
      overlaps = routesOverlap(left, right)
      overlapCache.set(key, overlaps)
    }
    return overlaps
  }
  const covers = (pattern: string, other: string) => {
    const relation = memoCompare(pattern, other)
    return relation === "equal" || relation === "superset"
  }

  const targets = pageTargets(pages, path => simpleStaticRoutePattern.test(path)
    ? [normalize(path)]
    : vueRouterToRou3(path, { collapse: true }).patterns.map(normalize))
  const accessPages = Object.entries(options.accessPages ?? {}).flatMap(([key, mode]) => {
    const pattern = normalize(key)
    const payload = payloadPattern(pattern)
    return [pattern, ...payload ? [payload] : []].map((paths): AccessPage => ({ key, pattern, paths, mode }))
  })
  const accessGuards = accessPages.filter(page => page.mode)
  if (accessGuards.length) {
    interface IndexedAccessGuard {
      guard: AccessPage
      order: number
    }
    const guardsByFirstSegment = new Map<string, IndexedAccessGuard[]>()
    const wildcardGuards: IndexedAccessGuard[] = []
    for (let index = 0; index < accessGuards.length; index++) {
      const guard = accessGuards[index]!
      const indexed: IndexedAccessGuard = { guard, order: index }
      const segment = staticFirstSegment(guard.paths)
      if (segment) {
        let list = guardsByFirstSegment.get(segment)
        if (!list) guardsByFirstSegment.set(segment, list = [])
        list.push(indexed)
      }
      else {
        wildcardGuards.push(indexed)
      }
    }
    for (const target of targets) {
      if (target.auth !== undefined) continue
      const segment = staticFirstSegment(target.pattern)
      let source: AccessPage | undefined
      const visit = (guard: AccessPage): boolean => {
        if (!memoOverlap(guard.paths, target.pattern)) return false
        if (isUserPage(guard.mode)) {
          source = guard
          return true
        }
        source ??= guard
        return false
      }
      if (!segment) {
        for (const guard of accessGuards) if (visit(guard)) break
      }
      else {
        const specific = guardsByFirstSegment.get(segment)
        if (!wildcardGuards.length) {
          if (specific) for (const item of specific) if (visit(item.guard)) break
        }
        else if (!specific) {
          for (const item of wildcardGuards) if (visit(item.guard)) break
        }
        else {
          let i = 0
          let j = 0
          let done = false
          while (i < specific.length && j < wildcardGuards.length) {
            const item = specific[i]!.order < wildcardGuards[j]!.order ? specific[i++]! : wildcardGuards[j++]!
            if (visit(item.guard)) { done = true; break }
          }
          if (!done) while (i < specific.length) if (visit(specific[i++]!.guard)) { done = true; break }
          if (!done) while (j < wildcardGuards.length) if (visit(wildcardGuards[j++]!.guard)) break
        }
      }
      if (!source) continue
      target.auth = source.mode
      target.accessPage = source.key
    }
  }
  const guards = targets.filter(target => isGuarded(target.auth))
  if (!guards.length) return
  const open = new Set(targets.filter(target => !isGuarded(target.auth) && isStaticPath(target.path)).map(target => target.pattern))
  const accessOff = accessPages.filter(page => page.mode === false)
  const accessOffOrGuest = accessPages.filter(page => page.mode === false || page.mode === "guest")

  const mergesAfter = (on: RouteRuleEntry, off: RouteRuleEntry) => {
    const relation = memoCompare(on.pattern, off.pattern)
    return relation !== "superset" && (relation !== "equal" || methodOrder.indexOf(on.method) > methodOrder.indexOf(off.method))
  }

  const ssrRulesByApplied = new Map<readonly RouteRuleEntry[], ReadonlyArray<{ off: RouteRuleEntry, reEnabledBy: readonly RouteRuleEntry[] }>>()
  const getSsrOffRules = (applied: readonly RouteRuleEntry[]) => {
    let rules = ssrRulesByApplied.get(applied)
    if (!rules) {
      const ssrOff = applied.filter(entry => entry.rules.ssr === false)
      const ssrOn = ssrOff.length ? applied.filter(entry => entry.rules.ssr === true) : []
      rules = ssrOff.map(off => ({ off, reEnabledBy: ssrOn.filter(on => mergesAfter(on, off)) }))
      ssrRulesByApplied.set(applied, rules)
    }
    return rules
  }

  for (const guard of guards) {
    const exempt = (entry: RouteRuleEntry, applied: readonly RouteRuleEntry[], name: string): boolean => {
      if (open.has(entry.pattern) && entry.pattern !== guard.pattern) return true
      if (guard.accessPage) {
        const on = accessGuards.filter(on => memoOverlap(on.paths, entry.pattern) && memoOverlap(on.paths, guard.pattern))
        if (!on.length) return true
        const unguarding = name === "prerender" ? accessOffOrGuest : accessOff
        if (unguarding.length) {
          const pages = [payloadPages(entry.pattern), [guard.payload ? parentPath(guard.pattern) : guard.pattern]]
          if (unguarding.some(off => pages.some(paths => paths.every(path => covers(off.pattern, path))) && on.every(on => on.key === off.key || accessPageBeats(off.pattern, on.pattern)))) return true
        }
      }
      const ssrOffRules = getSsrOffRules(applied)
      if (!ssrOffRules.length) return false
      return ssrOffRules.some(({ off, reEnabledBy }) => (covers(off.pattern, entry.pattern) || covers(off.pattern, guard.pattern))
        && !reEnabledBy.some(on => memoOverlap(on.pattern, entry.pattern) && memoOverlap(on.pattern, guard.pattern)))
    }
    const cached = findCachingRule(guard.pattern, { names: isGuestGuard(guard.auth) ? guestCachingRuleNames : cachingRuleNames, exempt })
    if (!cached) continue
    throw authErrorDiagnostics.AUTH_GUARDED_PAGE_CACHED({
      message: `[vitehub] Route rule ${JSON.stringify(cached.key)} sets \`${cached.name}\` on ${cached.method} requests to the ${guard.payload ? "payload of the " : ""}page ${JSON.stringify(guard.path)}, which ${guard.accessPage ? `\`access.pages\` ${JSON.stringify(guard.accessPage)}` : "`definePageMeta({ auth })`"} guards. A cached or prerendered page is rendered for one visitor and served to all visitors.`,
    })
  }
}

/**
 * Stops the build when an `access.pages` `'user'` pattern guards the sign-in page, or the `redirectTo` page of a page
 * guard. The guard sends signed-out visitors there, then answers 401 because the page needs a session, so they can never
 * sign in. `definePageMeta({ auth })` of the page wins over `access.pages`, when Nuxt reads it at build time.
 */
export async function assertSignInPagesOpen(pages: readonly NuxtPageLike[], signInPage: string | null, options: PageGuardCacheOptions = {}): Promise<void> {
  const accessPages = options.accessPages
  if (!accessPages || !Object.values(accessPages).some(isUserPage)) return
  const [{ createRouterMatcher, START_LOCATION }, accessPageOf] = await Promise.all([
    import("vue-router"),
    createAccessPageMatcher(accessPages, options.sensitive),
  ])
  const toRoute = (page: NuxtPageLike): RouteRecordRaw => ({
    path: page.path,
    alias: page.alias ?? [],
    name: Symbol(),
    meta: page.meta,
    children: page.children?.map(toRoute) ?? [],
  })
  const matcher = createRouterMatcher(pages.map(toRoute), { sensitive: options.sensitive, strict: options.strict })
  const redirects = pageTargets(pages, path => [path]).flatMap((target) => {
    if (target.payload || isGuestGuard(target.auth) || typeof target.auth !== "object" || target.auth === null) return []
    const redirectTo = Reflect.get(target.auth, "redirectTo")
    return typeof redirectTo === "string" ? [{ path: redirectTo, source: `the \`redirectTo\` of the page ${JSON.stringify(target.path)}` }] : []
  })
  for (const { path, source } of [...signInPage ? [{ path: signInPage, source: "`access.signIn`" }] : [], ...redirects]) {
    const page = path.replace(/[?#].*$/, "")
    if (!page.startsWith("/") || page.startsWith("//")) continue
    const key = accessPageOf(page)
    if (key === undefined || !isUserPage(Reflect.get(accessPages, key))) continue
    if (matcher.resolve({ path: page }, START_LOCATION).meta.auth !== undefined) continue
    throw authErrorDiagnostics.AUTH_PAGE_ROUTES_INVALID({
      message: `\`defineAuth()\` access.pages has ${JSON.stringify(key)}: ${JSON.stringify(Reflect.get(accessPages, key))}, which guards the sign-in page ${JSON.stringify(page)} of ${source}. The page guard sends signed-out visitors there, and they cannot open it. Add ${JSON.stringify(page)}: "guest" or false to access.pages, or set \`definePageMeta({ auth: 'guest' })\` on the page.`,
    })
  }
}

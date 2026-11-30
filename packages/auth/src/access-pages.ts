import { authErrorDiagnostics } from "./error-diagnostics.ts"
import { isAuthRole } from "./roles.ts"

import type { AuthPages } from "./nuxt-types.ts"

/** Whether an `access.pages` value needs a signed-in user: `'user'` or `{ role }`. */
export function isUserPage(mode: unknown): boolean {
  return mode === "user" || (typeof mode === "object" && mode !== null)
}

/**
 * Normalizes a path as Nuxt does before it matches route rules: it decodes percent-encoding and, unless the router is
 * case sensitive, folds each UTF-16 code unit to the lower case of its upper case. That is how a Vue Router path regular
 * expression with the `i` flag and without `u` compares characters, so `σ`, `ς`, and `Σ` match.
 */
export function normalizePagePath(path: string, sensitive = false): string {
  const decoded = decodePath(path)
  if (sensitive) return decoded
  return decoded.replace(/[A-Z]+|[^\0-\x7F]/g, (char) => {
    if (char.charCodeAt(0) < 128) return char.toLowerCase()
    const upper = char.toUpperCase()
    if (upper.length !== 1 || upper.charCodeAt(0) < 128) return char
    const lower = upper.toLowerCase()
    return lower.length === 1 && lower.toUpperCase() === upper ? lower : upper
  })
}

/** Nuxt keeps a path that `decodeURI()` rejects as it is. */
function decodePath(path: string): string {
  try {
    return decodeURI(path)
  }
  catch {
    return path
  }
}

/** Nuxt orders matches by their segments from the left: a static segment, then `:name` or `*`, then `**`. */
function segmentRank(segment: string | undefined): number {
  if (segment === undefined) return 3
  if (segment.startsWith("**")) return 0
  return segment.startsWith(":") || segment === "*" ? 1 : 2
}

/** True when the pattern `a` wins over the pattern `b` on every path that both match. */
export function accessPageBeats(a: string, b: string): boolean {
  const left = a.split("/").slice(1)
  const right = b.split("/").slice(1)
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const order = segmentRank(left[index]) - segmentRank(right[index])
    if (order) return order > 0
  }
  return false
}

/** Finds the winning key in Nuxt's merge order: ordinary matches, then new matches through encoded slashes. */
export async function createAccessPageMatcher(pages: AuthPages, sensitive = false): Promise<(path: string) => string | undefined> {
  const { addRoute, createRouter, findAllRoutes } = await import("rou3")
  const router = createRouter<string>()
  for (const key of Object.keys(pages)) addRoute(router, "", normalizePagePath(key, sensitive), key)
  const match = (path: string) => {
    const normalized = normalizePagePath(path, sensitive).replace(/[\0-\x20"#<>^`{}\x7F-\uFFFC]+/g, run => encodeURIComponent(run.replace(/[\uD800-\uDFFF]/gu, "�")))
    return findAllRoutes(router, "", normalized, { params: false }).map(route => route.data)
  }
  return (path) => {
    const matches = match(path)
    const split = path.replace(/%2f/gi, "/")
    if (split !== path) matches.push(...match(split).filter(key => !matches.includes(key)))
    return matches.at(-1)
  }
}

/** A static segment or `:name`. */
const pageSegment = /^(?:[^:*?+(){}/]+|:[A-Za-z_]\w*)$/

/**
 * Checks `access.pages`. The Nuxt module attaches the page guard to each pattern with an `appMiddleware` route rule,
 * and Nuxt merges the rules of all matching patterns so that the most specific pattern wins.
 *
 * Nuxt orders matches by their segments from the left: a static segment wins over `:name`, which wins over `**`.
 * Optional, repeated, and regex params and duplicate patterns break this order, because Nuxt then orders the matches by
 * position in `routeRules`. A `*` matches one segment in the middle of a pattern but every depth at its end, so
 * `access.pages` does not accept it. Only the patterns that keep the order pass, so a wider pattern never silently
 * replaces a narrower one.
 */
export function assertAuthPages(pages: unknown): asserts pages is AuthPages {
  if (typeof pages !== "object" || pages === null || Array.isArray(pages)) {
    throw authErrorDiagnostics.AUTH_PAGE_ROUTES_INVALID({ message: "`defineAuth()` access.pages must be an object of route patterns." })
  }
  const shapes = new Map<string, string>()
  for (const [path, mode] of Object.entries(pages)) {
    const invalid = (reason: string) => authErrorDiagnostics.AUTH_PAGE_ROUTES_INVALID({ message: `\`defineAuth()\` access.pages has ${JSON.stringify(path)}: ${JSON.stringify(mode)}. ${reason}` })
    if (typeof mode === "object" && mode !== null && !Array.isArray(mode)) {
      if (Object.keys(mode).some(key => key !== "role") || !isAuthRole(Reflect.get(mode, "role"))) {
        throw authErrorDiagnostics.AUTH_ACCESS_ROLE_INVALID({ message: `\`defineAuth()\` access.pages has ${JSON.stringify(path)}: ${JSON.stringify(mode)}. An object value has only \`role\`, a role name or a non-empty list of role names.` })
      }
    }
    else if (mode !== "user" && mode !== "guest" && mode !== false) throw invalid("A value must be 'user', 'guest', false, or `{ role }`.")
    const segments = path.split("/").slice(1)
    if (!path.startsWith("/") || (path !== "/" && !segments.every((segment, index) => pageSegment.test(segment) || (segment === "**" && index === segments.length - 1)))) {
      throw invalid("A key must start with `/` and have only static segments, `:name`, and a last `**`.")
    }
    // Two patterns that differ only in their param names, in case, which Vue Router ignores by default, or in
    // percent-encoding, which Nuxt decodes, match the same pages, so they have no order.
    const shape = segments.map(segment => segment.startsWith(":") ? ":" : normalizePagePath(segment)).join("/")
    const same = shapes.get(shape)
    if (same !== undefined) throw invalid(`It matches the same pages as ${JSON.stringify(same)}. Keep one of them.`)
    shapes.set(shape, path)
  }
}

declare const __VITEHUB_AUTH_MOUNT_ROUTE__: string | false | undefined
declare const __VITEHUB_AUTH_APP_BASE_URL__: string | undefined

/**
 * Prefix an application path with a base URL, such as Nitro `baseURL`. Unless marked relative, a path that starts with the base is
 * returned unchanged, so a caller such as Console Auth that mounts its own paths below the base path is not prefixed
 * twice.
 */
export function prefixApplicationPath(baseURL: string, path: string, relative = false): string {
  const segments = baseURL.split("/").filter(Boolean)
  const base = segments.length ? `/${segments.join("/")}` : ""
  if (!relative && (path === base || path.startsWith(`${base}/`))) return path
  return `${base}${path}`
}

/**
 * Prefix an application path, such as the Auth Base Path, with the application base path: `appBaseURL` when given,
 * such as Nuxt's runtime `app.baseURL`, else the base path of the build.
 */
export function resolveAuthMountPath(path: string, appBaseURL?: string): string {
  return prefixApplicationPath(appBaseURL ?? authApplicationBaseURL(), path, path === authMountRoute())
}

export function authMountRoute(): string | false {
  return typeof __VITEHUB_AUTH_MOUNT_ROUTE__ === "undefined" ? "/api/auth" : __VITEHUB_AUTH_MOUNT_ROUTE__
}

function authApplicationBaseURL(): string {
  return typeof __VITEHUB_AUTH_APP_BASE_URL__ === "undefined" ? "/" : __VITEHUB_AUTH_APP_BASE_URL__
}

const routeEncodeRE = /[^!-~]|["#<>^`]/gu

const needlessEscapeRE = /%(?:2[146-9A-E]|3[0-9ABD]|4[0-9A-F]|5[0-9ABDF]|6[1-9A-F]|7[0-9ACE])/gi

/**
 * The path as the Nitro router reads it, so that two spellings of one path give the same string. H3 decodes needless
 * escapes, such as `%62` for `b`, and rou3 ignores one trailing slash. The other escapes get upper-case hex digits.
 */
export function canonicalAccessPath(path: string): string {
  const canonical = path
    .replace(routeEncodeRE, encodeURIComponent)
    .replace(needlessEscapeRE, escape => String.fromCharCode(Number.parseInt(escape.slice(1), 16)))
    .replace(/%[\da-f]{2}/gi, escape => escape.toUpperCase())
  return canonical.length > 1 && canonical.endsWith("/") ? canonical.slice(0, -1) : canonical
}

/**
 * The error message for an access route that uses route pattern syntax or a dot segment, or undefined for a literal
 * path. Only a final `/**` is a pattern. The access middleware does not read `*`, `:name`, `(`, `{`, or `?` as
 * patterns, so such a route would guard nothing. H3 decodes escapes such as `%3A` and resolves `.` and `..` in a handler
 * route, so the check reads the route after the same decoding.
 */
export function accessRouteSyntaxError(route: string, label: string): string | undefined {
  const path = canonicalAccessPath(route.endsWith("/**") ? route.slice(0, -3) : route)
  if (path.split("/").some(segment => segment === "." || segment === ".."))
    return `\`defineAuth()\` ${label} has a \`.\` or \`..\` segment in ${JSON.stringify(route)}. Access routes match literal paths, so write the path without dot segments.`
  const syntax = /[*:(){}?\\]/.exec(path)?.[0]
  if (!syntax) return
  return `\`defineAuth()\` ${label} uses \`${syntax}\` in ${JSON.stringify(route)}. Access routes match literal paths, and only a final \`/**\` matches the paths below a route.`
}

/**
 * The path that an access route guards below the base URL, as the access middleware matches it. A route that ends with
 * `/**` is recursive: it guards `path` and every path below it, and an empty `path` guards every path. All other
 * characters of the route are literal. The path is canonical, see `canonicalAccessPath()`.
 */
export function resolveAccessRoutePath(route: string, baseURL = authApplicationBaseURL(), authRoute = false): { path: string, recursive: boolean } {
  const recursive = route.endsWith("/**")
  const literal = (recursive ? route.slice(0, -3) : route).replace(/\/+$/, "") || "/"
  const resolved = canonicalAccessPath(prefixApplicationPath(baseURL, literal, authRoute))
  return { path: recursive && resolved === "/" ? "" : resolved, recursive }
}

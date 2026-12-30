import { addRoute, createRouter, findRoute } from "rou3"

import { docsErrorDiagnostics } from "./error-diagnostics.ts"
import { docsManifestPages, docsRawPath, docsSectionForPath, isDocsPath, normalizeDocsPath } from "./navigation.ts"

import type { DocsManifest } from "./types.ts"
import type { Diagnostic } from "nostics"

/** A route rule as `routeRules` in `nuxt.config` writes it. Only `redirect` matters here. */
export interface DocsRouteRule {
  redirect?: string | false | { to?: string }
}

/** An exact redirect route rule, such as `/docs/old` to `/docs/new#intro` or another site. */
export interface DocsRedirect {
  from: string
  to: string
}

/**
 * The redirect route rules from an exact app path. Keep external targets so a chain can end at another site.
 * A wildcard rule, such as `/docs/old/**`, has no single target page, so it is left out.
 */
export function docsRedirects(routeRules: Record<string, DocsRouteRule | undefined>): DocsRedirect[] {
  return Object.entries(routeRules).flatMap(([from, rule]) => {
    const to = typeof rule?.redirect === "string" ? rule.redirect : rule?.redirect ? rule.redirect.to : undefined
    if (!to || from.includes("*") || !from.startsWith("/")) return []
    return [{ from, to }]
  })
}

function docsPaths(manifest: DocsManifest): Map<string, string> {
  const paths = new Map<string, string>()
  for (const page of docsManifestPages(manifest)) {
    for (const path of [page.path, docsRawPath(page.path)]) {
      if (!paths.has(path)) paths.set(path, page.file)
    }
  }
  return paths
}

/** A route of Nitro's routing table, `nitro.routing.routes.routes`. Nitro leaves out middleware and the handlers of other environments. */
export interface DocsServerRoute {
  route: string
  method?: string
  handler: string
}

/**
 * The server routes that answer a browser navigation, a `GET`. A catch-all at the root, such as the page renderer or
 * `server/routes/[...slug].ts`, answers every path, and the docs' own handlers below `docsRuntime` serve the docs
 * pages, so they are left out.
 */
export function docsServerRoutes(routes: readonly DocsServerRoute[], docsRuntime: string): DocsServerRoute[] {
  return routes.filter(({ route, method, handler }) => (!method || method.toUpperCase() === "GET") && !/^\/(?:\*\*(?::\w+)?|:\w+\(\.\*\))$/.test(route) && !handler.startsWith(docsRuntime))
}

/**
 * Redirects that break a link. A redirect from a docs page hides the page, as nobody can open it. A redirect into a
 * section, the docs base, or `/raw/` must open a docs page or its Markdown copy, another redirect, or one of
 * `serverRoutes`, from `docsServerRoutes()`. Other targets belong to the app, so they are not checked here. Each
 * problem is one sentence that names the fix.
 */
export function docsRedirectProblems(manifest: DocsManifest, redirects: readonly DocsRedirect[], serverRoutes: readonly DocsServerRoute[] = []): string[] {
  const pages = docsPaths(manifest)
  const routes = createRouter()
  for (const { route, method } of serverRoutes) addRoute(routes, method, route, true)
  const next = new Map(redirects.filter(redirect => !isTrailingSlashRedirect(redirect)).map(redirect => [routeRulePath(redirect.from), redirect.to]))
  const problems: string[] = []
  for (const redirect of redirects) {
    const { from, to } = redirect
    const source = routeRulePath(from)
    const trailingSlashRedirect = isTrailingSlashRedirect(redirect)
    const file = trailingSlashRedirect ? undefined : pages.get(source)
    if (file !== undefined) problems.push(`The redirect from ${from} hides the page ${file}. Remove the route rule, or move the page.`)
    const seen = new Set(trailingSlashRedirect ? [] : [source])
    let end = to
    let path = localTargetPath(end)
    while (path !== undefined) {
      const target = normalizeDocsPath(path)
      const rulePath = routeRulePath(path)
      const key = !next.has(rulePath) && path.endsWith("/") && pages.has(target) ? target : rulePath
      const redirectTarget = next.get(key)
      if (seen.has(key)) {
        problems.push(`The redirect from ${from} comes back to ${key} and never reaches a page. Point one of its route rules to a page.`)
        break
      }
      if (redirectTarget === undefined) {
        const owned = target.startsWith("/raw/") || docsSectionForPath(manifest, target) !== null || (manifest.base !== "/" && isDocsPath(target, manifest.base))
        if (owned && !pages.has(target) && !findRoute(routes, "GET", path)) problems.push(`The redirect from ${from} goes to ${end}, which is not a docs page. Point it to a page, or remove the route rule.`)
        break
      }
      seen.add(key)
      end = redirectTarget
      path = localTargetPath(end)
    }
  }
  return problems
}

function routeRulePath(path: string): string {
  return path.replace(/\/$/, "") || "/"
}

function isTrailingSlashRedirect({ from, to }: DocsRedirect): boolean {
  const target = localTargetPath(to)
  return target !== undefined && target !== from && target === routeRulePath(from)
}

function localTargetPath(to: string): string | undefined {
  if (!to.startsWith("/") || to.startsWith("//")) return undefined
  return to.replace(/[?#].*$/, "")
}

/** `DOCS_REDIRECTS_BROKEN`, with the list of problems in `problems`. */
export function docsRedirectError(problems: readonly string[]): Diagnostic & { problems: readonly string[] } {
  return Object.assign(docsErrorDiagnostics.DOCS_REDIRECTS_BROKEN({ problems }), { problems })
}

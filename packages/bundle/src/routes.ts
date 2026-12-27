import { createRouterMatcher } from "vue-router"

import { graphOf, routeOf } from "./route-graph.ts"

import type { BundleEnvironmentReport, BundleRouteExplanation, BundleRouteModule, BundleRouteOptions } from "./types.ts"

export { nuxtPageRoutes } from "./nuxt-routes.ts"
export type { NuxtPageLike, PageRoute } from "./nuxt-routes.ts"
export { routesOf } from "./route-graph.ts"

/** The route that renders `target`, using Vue Router's path grammar and ranking. */
export function matchRoute<T extends { path: string }>(routes: readonly T[], target: string, options: BundleRouteOptions = {}): T | undefined {
  if (options.unavailable) return undefined
  const path = target.replace(/[?#].*$/, "")
  const matcher = createRouterMatcher(routes.map((route, index) => ({ path: route.path, name: String(index), children: [] })), options)
  const match = matcher.getRoutes().find(route => route.re.test(path))
  return match ? routes[Number(match.record.name)] : undefined
}

/** What a first visit to the route that renders `target` loads, and the modules of its page files. */
export function explainRoute(report: BundleEnvironmentReport, target: string): BundleRouteExplanation | undefined {
  const source = matchRoute(report.routes ?? [], target, report.routeOptions)
  if (!source) return undefined
  const graph = graphOf(report)
  const route = routeOf(graph, source)
  const modules: BundleRouteModule[] = route.files
    .filter(file => !file.startup)
    .flatMap(file => graph.byFile.get(file.file)?.modules.map(module => ({ id: module.id, file: file.file, bytes: module.bytes })) ?? [])
    .sort((left, right) => right.bytes - left.bytes || left.id.localeCompare(right.id))
  return { target, route, modules }
}

import type { BundleEnvironmentReport, BundleFile, BundleRoute, BundleRouteFile, BundleRouteSource } from "./types.ts"

export interface RouteGraph {
  byFile: Map<string, BundleEnvironmentReport["chunks"][number]>
  stylesheets: Map<string, BundleFile>
  holders: Map<string, string[]>
  startup: string[]
}

export function graphOf(report: BundleEnvironmentReport): RouteGraph {
  const holders = new Map<string, string[]>()
  for (const chunk of report.chunks) {
    for (const module of chunk.modules) {
      let list = holders.get(module.id)
      if (!list) {
        list = []
        holders.set(module.id, list)
      }
      list.push(chunk.file)
    }
  }
  return {
    byFile: new Map(report.chunks.map(chunk => [chunk.file, chunk])),
    stylesheets: new Map((report.css ?? []).map(file => [file.file, file])),
    holders,
    startup: report.chunks.filter(chunk => chunk.startup).map(chunk => chunk.file),
  }
}

function routeFiles(graph: RouteGraph, source: BundleRouteSource): Set<string> {
  const files = new Set(graph.startup)
  const pending: string[] = []
  for (const id of source.components) {
    const held = graph.holders.get(id)
    if (held) for (const file of held) pending.push(file)
  }
  while (pending.length) {
    const file = pending.pop()!
    if (files.has(file)) continue
    files.add(file)
    const imports = graph.byFile.get(file)?.imports
    if (imports) for (const imported of imports) pending.push(imported)
  }
  return files
}

export function routeOf(graph: RouteGraph, source: BundleRouteSource): BundleRoute {
  const files = [...routeFiles(graph, source)].flatMap(file => graph.byFile.get(file) ?? [])
  const css = new Map<string, boolean>()
  for (const chunk of files) for (const file of chunk.css ?? []) css.set(file, (css.get(file) ?? false) || chunk.startup)
  const js: BundleRouteFile[] = files.map(chunk => ({ file: chunk.file, bytes: chunk.bytes, gzip: chunk.gzip, startup: chunk.startup }))
  const styles: BundleRouteFile[] = [...css].flatMap(([file, startup]) => {
    const size = graph.stylesheets.get(file)
    return size ? [{ ...size, startup }] : []
  })
  return {
    path: source.path,
    components: source.components,
    bytes: js.reduce((sum, file) => sum + file.bytes, 0),
    gzip: js.reduce((sum, file) => sum + file.gzip, 0),
    pageBytes: js.filter(file => !file.startup).reduce((sum, file) => sum + file.bytes, 0),
    cssBytes: styles.reduce((sum, file) => sum + file.bytes, 0),
    files: [...js, ...styles].sort((left, right) => right.bytes - left.bytes || left.file.localeCompare(right.file)),
  }
}

/** What a first visit to each route of a client report loads, largest first. */
export function routesOf(report: BundleEnvironmentReport): BundleRoute[] {
  if (report.routeOptions?.unavailable || !report.routes?.length) return []
  const graph = graphOf(report)
  return report.routes.map(source => routeOf(graph, source))
    .sort((left, right) => right.bytes - left.bytes || left.path.localeCompare(right.path))
}

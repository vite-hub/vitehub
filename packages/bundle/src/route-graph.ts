import type { BundleEnvironmentReport, BundleFile, BundleRoute, BundleRouteFile, BundleRouteSource } from "./types.ts"

export interface RouteGraph {
  byFile: Map<string, BundleEnvironmentReport["chunks"][number]>
  stylesheets: Map<string, BundleFile>
  holders: Map<string, string[]>
  startup: string[]
  startupSet: Set<string>
  startupCssSet: Set<string>
  startupFiles: BundleRouteFile[]
  startupBytes: number
  startupGzip: number
  startupCssBytes: number
}

function compareRouteFiles(left: BundleRouteFile, right: BundleRouteFile): number {
  return right.bytes - left.bytes || left.file.localeCompare(right.file)
}

function mergeSortedRouteFiles(startupFiles: readonly BundleRouteFile[], pageFiles: readonly BundleRouteFile[]): BundleRouteFile[] {
  if (!pageFiles.length) return startupFiles.slice()
  if (!startupFiles.length) return pageFiles.slice()
  const startupLength = startupFiles.length
  const pageLength = pageFiles.length
  const merged: BundleRouteFile[] = []
  let startupIndex = 0
  let pageIndex = 0
  while (startupIndex < startupLength && pageIndex < pageLength) {
    const startupFile = startupFiles[startupIndex]!
    const pageFile = pageFiles[pageIndex]!
    if (startupFile.bytes > pageFile.bytes || (startupFile.bytes === pageFile.bytes && startupFile.file.localeCompare(pageFile.file) <= 0)) {
      merged.push(startupFile)
      startupIndex++
    }
    else {
      merged.push(pageFile)
      pageIndex++
    }
  }
  while (startupIndex < startupLength) merged.push(startupFiles[startupIndex++]!)
  while (pageIndex < pageLength) merged.push(pageFiles[pageIndex++]!)
  return merged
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
  const byFile = new Map(report.chunks.map(chunk => [chunk.file, chunk]))
  const stylesheets = new Map((report.css ?? []).map(file => [file.file, file]))
  const startup: string[] = []
  const startupSet = new Set<string>()
  const startupCssSet = new Set<string>()
  const startupFiles: BundleRouteFile[] = []
  let startupBytes = 0
  let startupGzip = 0
  let startupCssBytes = 0
  for (const chunk of byFile.values()) {
    if (!chunk.startup) continue
    startup.push(chunk.file)
    startupSet.add(chunk.file)
    startupBytes += chunk.bytes
    startupGzip += chunk.gzip
    startupFiles.push({ file: chunk.file, bytes: chunk.bytes, gzip: chunk.gzip, startup: true })
    const cssList = chunk.css
    if (cssList) {
      for (let index = 0; index < cssList.length; index++) {
        const cssFile = cssList[index]!
        if (startupCssSet.has(cssFile)) continue
        startupCssSet.add(cssFile)
        const size = stylesheets.get(cssFile)
        if (size) {
          startupCssBytes += size.bytes
          startupFiles.push({ ...size, startup: true })
        }
      }
    }
  }
  startupFiles.sort(compareRouteFiles)
  return {
    byFile,
    stylesheets,
    holders,
    startup,
    startupSet,
    startupCssSet,
    startupFiles,
    startupBytes,
    startupGzip,
    startupCssBytes,
  }
}

function pageChunkFiles(graph: RouteGraph, source: BundleRouteSource): Set<string> {
  const pageFiles = new Set<string>()
  const pending: string[] = []
  for (let index = 0; index < source.components.length; index++) {
    const held = graph.holders.get(source.components[index]!)
    if (held) {
      for (let heldIndex = 0; heldIndex < held.length; heldIndex++) {
        const file = held[heldIndex]!
        if (!graph.startupSet.has(file) && !pageFiles.has(file)) pending.push(file)
      }
    }
  }
  while (pending.length) {
    const file = pending.pop()!
    if (graph.startupSet.has(file) || pageFiles.has(file)) continue
    pageFiles.add(file)
    const imports = graph.byFile.get(file)?.imports
    if (imports) {
      for (let index = 0; index < imports.length; index++) {
        const imported = imports[index]!
        if (!graph.startupSet.has(imported) && !pageFiles.has(imported)) pending.push(imported)
      }
    }
  }
  return pageFiles
}

export function routeOf(graph: RouteGraph, source: BundleRouteSource): BundleRoute {
  const pageChunks = pageChunkFiles(graph, source)
  let pageBytes = 0
  let pageGzip = 0
  let pageCssBytes = 0
  const pageFiles: BundleRouteFile[] = []
  let pageCssSeen: Set<string> | undefined
  for (const file of pageChunks) {
    const chunk = graph.byFile.get(file)
    if (!chunk) continue
    pageBytes += chunk.bytes
    pageGzip += chunk.gzip
    pageFiles.push({ file: chunk.file, bytes: chunk.bytes, gzip: chunk.gzip, startup: false })
    const cssList = chunk.css
    if (cssList) {
      for (let index = 0; index < cssList.length; index++) {
        const cssFile = cssList[index]!
        if (graph.startupCssSet.has(cssFile)) continue
        pageCssSeen ??= new Set()
        if (pageCssSeen.has(cssFile)) continue
        pageCssSeen.add(cssFile)
        const size = graph.stylesheets.get(cssFile)
        if (size) {
          pageCssBytes += size.bytes
          pageFiles.push({ ...size, startup: false })
        }
      }
    }
  }
  if (pageFiles.length > 1) pageFiles.sort(compareRouteFiles)
  return {
    path: source.path,
    components: source.components,
    bytes: graph.startupBytes + pageBytes,
    gzip: graph.startupGzip + pageGzip,
    pageBytes,
    cssBytes: graph.startupCssBytes + pageCssBytes,
    files: mergeSortedRouteFiles(graph.startupFiles, pageFiles),
  }
}

/** What a first visit to each route of a client report loads, largest first. */
export function routesOf(report: BundleEnvironmentReport): BundleRoute[] {
  if (report.routeOptions?.unavailable || !report.routes?.length) return []
  const graph = graphOf(report)
  return report.routes.map(source => routeOf(graph, source))
    .sort((left, right) => right.bytes - left.bytes || left.path.localeCompare(right.path))
}

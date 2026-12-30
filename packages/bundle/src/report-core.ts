import { posix } from "node:path"

import { allocateBytes } from "./bytes.ts"
import { checkBundle } from "./checks.ts"
import { moduleGroup } from "./groups.ts"
import { routesOf } from "./route-graph.ts"

import type { BundleChainStep, BundleChunk, BundleEnvironmentReport, BundleExplanation, BundleGroup, BundleModule, BundleReport, BundleSide } from "./types.ts"

interface PlacedModule extends BundleModule {
  environment: string
  startup: boolean
}

interface ModuleGraph {
  entries: string[]
  next: Map<string, Set<string>>
}

interface SideIndex {
  inner: BundleEnvironmentReport[]
  outer: BundleEnvironmentReport[]
  own: BundleEnvironmentReport[]
  placed: PlacedModule[]
}

interface BundleIndex {
  current: BundleEnvironmentReport[]
  groupOf: (id: string) => ReturnType<typeof moduleGroup>
  graphFor: (report: BundleEnvironmentReport, dynamic: boolean) => ModuleGraph
  sides: Record<"client" | "server", SideIndex>
}

/** The reports of the newest build. Reports that an older build left behind are ignored. */
export function latestBuild(reports: readonly BundleEnvironmentReport[]): BundleEnvironmentReport[] {
  const build = reports.map(report => report.build).sort().at(-1)
  return reports.filter(report => report.build === build).sort((left, right) => left.environment.localeCompare(right.environment))
}

function outputPath(report: BundleEnvironmentReport, file: string): string {
  return report.outDir === "." ? file : `${report.outDir}/${file}`
}

function innerOutputs(reports: readonly BundleEnvironmentReport[]) {
  const outputs = new Map<string, { environment: string, chunk: BundleChunk }>()
  for (const report of reports) {
    if (report.side !== "server") continue
    for (const chunk of report.chunks) outputs.set(outputPath(report, chunk.file), { environment: report.environment, chunk })
  }
  return outputs
}

function isInner(report: BundleEnvironmentReport, reports: readonly BundleEnvironmentReport[]): boolean {
  if (report.side !== "server") return false
  const files = new Set(report.chunks.map(chunk => outputPath(report, chunk.file)))
  return reports.some(other => other !== report && other.side === "server" && other.chunks.some(chunk => chunk.modules.some(module => files.has(module.id))))
}

function placedModules(outer: readonly BundleEnvironmentReport[], all: readonly BundleEnvironmentReport[]): PlacedModule[] {
  const inner = innerOutputs(all.filter(report => !outer.includes(report)))
  const placed: PlacedModule[] = []
  for (const report of outer) {
    for (const chunk of report.chunks) {
      for (const module of chunk.modules) {
        const source = inner.get(module.id)
        const total = source?.chunk.modules.reduce((sum, part) => sum + part.bytes, 0) ?? 0
        if (!source || total === 0) {
          placed.push({ ...module, environment: report.environment, startup: chunk.startup })
          continue
        }
        const shares = allocateBytes(source.chunk.modules.map(part => part.bytes), module.bytes)
        for (const [index, part] of source.chunk.modules.entries()) {
          placed.push({ ...part, bytes: shares[index]!, environment: source.environment, startup: chunk.startup })
        }
      }
    }
  }
  return placed
}

function buildModuleGraph(report: BundleEnvironmentReport, dynamic: boolean): ModuleGraph {
  const entries = new Set<string>()
  const next = new Map<string, Set<string>>()
  for (const chunk of report.chunks) {
    for (const module of chunk.modules) {
      let edges = next.get(module.id)
      if (!edges) {
        edges = new Set<string>()
        next.set(module.id, edges)
      }
      if (module.entry) entries.add(module.id)
      for (const target of module.imports) edges.add(target)
      if (dynamic) for (const target of module.dynamicImports) edges.add(target)
    }
  }
  return { entries: [...entries], next }
}

function createBundleIndex(current: BundleEnvironmentReport[]): BundleIndex {
  const groupCache = new Map<string, ReturnType<typeof moduleGroup>>()
  const groupOf = (id: string) => {
    let cached = groupCache.get(id)
    if (!cached) {
      cached = moduleGroup(id)
      groupCache.set(id, cached)
    }
    return cached
  }
  const graphs = new Map<BundleEnvironmentReport, { static?: ModuleGraph, dynamic?: ModuleGraph }>()
  const graphFor = (report: BundleEnvironmentReport, dynamic: boolean): ModuleGraph => {
    let entry = graphs.get(report)
    if (!entry) {
      entry = {}
      graphs.set(report, entry)
    }
    if (dynamic) return entry.dynamic ??= buildModuleGraph(report, true)
    return entry.static ??= buildModuleGraph(report, false)
  }
  const sideIndex = (side: "client" | "server"): SideIndex => {
    const own = current.filter(report => report.side === side)
    const outer = own.filter(report => !isInner(report, current))
    const inner = own.filter(report => !outer.includes(report))
    const placed = outer.length ? placedModules(outer, current) : []
    return { inner, outer, own, placed }
  }
  return {
    current,
    groupOf,
    graphFor,
    sides: {
      client: sideIndex("client"),
      server: sideIndex("server"),
    },
  }
}

function groupsOf(modules: readonly PlacedModule[], groupOf: BundleIndex["groupOf"]): BundleGroup[] {
  const groups = new Map<string, BundleGroup & { ids: Set<string> }>()
  for (const module of modules) {
    const { name, kind } = groupOf(module.id)
    const group = groups.get(name) ?? { name, kind, bytes: 0, startupBytes: 0, modules: 0, ids: new Set<string>() }
    group.bytes += module.bytes
    if (module.startup) group.startupBytes += module.bytes
    group.ids.add(module.id)
    groups.set(name, group)
  }
  return [...groups.values()]
    .map(({ ids, ...group }) => ({ ...group, modules: ids.size }))
    .sort((left, right) => right.bytes - left.bytes || left.name.localeCompare(right.name))
}

function sideOf(side: "client" | "server", index: BundleIndex): BundleSide | undefined {
  const { outer, own, placed } = index.sides[side]
  if (!outer.length) return undefined
  const chunks = outer.flatMap(report => report.chunks)
  const startup = chunks.filter(chunk => chunk.startup)
  return {
    environments: own.map(report => report.environment),
    bytes: chunks.reduce((sum, chunk) => sum + chunk.bytes, 0),
    gzip: chunks.reduce((sum, chunk) => sum + chunk.gzip, 0),
    chunks: chunks.length,
    startup: {
      bytes: startup.reduce((sum, chunk) => sum + chunk.bytes, 0),
      gzip: startup.reduce((sum, chunk) => sum + chunk.gzip, 0),
      chunks: startup.length,
    },
    groups: groupsOf(placed, index.groupOf),
    ...routesField(outer),
  }
}

function routesField(reports: readonly BundleEnvironmentReport[]): Pick<BundleSide, "routes" | "routesUnavailable"> {
  const unavailable = reports.find(report => report.routeOptions?.unavailable)?.routeOptions?.unavailable
  if (unavailable) return { routesUnavailable: unavailable }
  const routes = reports.flatMap(routesOf).sort((left, right) => right.bytes - left.bytes || left.path.localeCompare(right.path))
  return routes.length ? { routes } : {}
}

function moduleMatcher(target: string, index: BundleIndex): (id: string) => boolean {
  if (target.startsWith("./") || target.startsWith(".\\")) {
    const literal = index.current.some(report => report.chunks.some(chunk => chunk.modules.some(module => module.id === target)))
    const file = literal ? target : posix.normalize(target.replaceAll("\\", "/"))
    return id => id === file
  }
  return (id) => {
    if (id === target) return true
    if (id.startsWith("node_modules/")) {
      return index.groupOf(id).name === target || id.startsWith(`node_modules/${target}/`)
    }
    return id.startsWith(`${target}/`) || id.endsWith(`/${target}`)
  }
}

function searchChain(graph: ModuleGraph, found: (id: string) => boolean): string[] | undefined {
  const previous = new Map<string, string | undefined>()
  const queue = [...graph.entries]
  for (const id of queue) previous.set(id, undefined)
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]!
    if (found(id)) {
      const chain = [id]
      for (let step = previous.get(id); step !== undefined; step = previous.get(step)) chain.unshift(step)
      return chain
    }
    for (const next of graph.next.get(id) ?? []) {
      if (previous.has(next) || !graph.next.has(next)) continue
      previous.set(next, id)
      queue.push(next)
    }
  }
  return undefined
}

function chainIn(index: BundleIndex, report: BundleEnvironmentReport, found: (id: string) => boolean): string[] | undefined {
  return searchChain(index.graphFor(report, false), found) ?? searchChain(index.graphFor(report, true), found)
}

function explainWithIndex(index: BundleIndex, target: string): BundleExplanation[] {
  const matches = moduleMatcher(target, index)
  const explanations: BundleExplanation[] = []
  for (const side of ["client", "server"] as const) {
    const { inner, outer, placed } = index.sides[side]
    const hits = placed.filter(module => matches(module.id))
    if (!hits.length) continue
    let chain: BundleChainStep[] = []
    for (const report of outer) {
      const direct = chainIn(index, report, matches)
      if (direct) {
        chain = direct.map(id => ({ environment: report.environment, id }))
        break
      }
      for (const nested of inner) {
        const innerChain = chainIn(index, nested, matches)
        if (!innerChain) continue
        const entryFiles = new Set(nested.chunks.filter(chunk => chunk.entry).map(chunk => outputPath(nested, chunk.file)))
        const outerChain = chainIn(index, report, id => entryFiles.has(id))
        if (!outerChain) continue
        chain = [...outerChain.map(id => ({ environment: report.environment, id })), ...innerChain.map(id => ({ environment: nested.environment, id }))]
        break
      }
      if (chain.length) break
    }
    explanations.push({
      target: hits.find(module => module.id === target)?.id ?? chain.at(-1)?.id ?? hits[0]!.id,
      group: index.groupOf(hits[0]!.id).name,
      side,
      bytes: hits.reduce((sum, module) => sum + module.bytes, 0),
      startup: hits.some(module => module.startup),
      chain,
    })
  }
  return explanations
}

/** Joins the environment reports of one build into the report of the app. */
export function createBundleReport(reports: readonly BundleEnvironmentReport[]): BundleReport | undefined {
  const current = latestBuild(reports)
  if (!current.length) return undefined
  const index = createBundleIndex(current)
  const client = sideOf("client", index)
  const server = sideOf("server", index)
  const host = current.find(report => report.host)?.host
  const findings = checkBundle(current, server, host, target => explainWithIndex(index, target), id => index.groupOf(id).name)
  return { schemaVersion: 1, build: current[0]!.build, ...(host ? { host } : {}), ...(client ? { client } : {}), ...(server ? { server } : {}), findings }
}

/**
 * Says why a package, a file, or a group is in the output: its bytes on each side, whether it loads at startup, and
 * the shortest import chain from the entry. A chain through Nuxt's SSR output continues inside the SSR build.
 */
export function explainBundle(reports: readonly BundleEnvironmentReport[], target: string): BundleExplanation[] {
  const current = latestBuild(reports)
  if (!current.length) return []
  return explainWithIndex(createBundleIndex(current), target)
}

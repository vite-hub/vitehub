import { promisify } from "node:util"
import { gzip, gzipSync } from "node:zlib"

import { allocateBytes } from "./bytes.ts"
import { moduleId } from "./groups.ts"

import type { PageRoute } from "./nuxt-routes.ts"
import type { BundleChunk, BundleEnvironmentReport, BundleFile, BundleModule, BundleRouteOptions } from "./types.ts"

const gzipAsync = promisify(gzip)

/** The parts of a Rolldown output chunk that the report reads. */
export interface OutputChunkLike {
  type: "chunk"
  fileName: string
  code: string
  isEntry: boolean
  facadeModuleId: string | null
  imports: string[]
  modules: Record<string, { renderedLength: number }>
  /** Vite adds the CSS files that load with the chunk. */
  viteMetadata?: { importedCss?: ReadonlySet<string> }
}

interface OutputAssetLike {
  type: "asset"
  fileName: string
  source: string | Uint8Array
}

/** The parts of Rolldown's `getModuleInfo()` that the report reads. */
export interface ModuleInfoLike {
  importedIds: readonly string[]
  dynamicallyImportedIds: readonly string[]
  isEntry: boolean
}

export interface CollectOptions {
  build: string
  environment: string
  side: "client" | "server"
  root: string
  /** Absolute output folder. */
  outDir: string
  getModuleInfo: (id: string) => ModuleInfoLike | null | undefined
  /** The page routes of the app, with absolute component files. Only the client report keeps them. */
  routes?: readonly PageRoute[]
  routeOptions?: BundleRouteOptions
}

function isChunk(output: unknown): output is OutputChunkLike {
  return typeof output === "object" && output !== null && Reflect.get(output, "type") === "chunk"
}

function isCssAsset(output: unknown): output is OutputAssetLike {
  return typeof output === "object" && output !== null && Reflect.get(output, "type") === "asset"
    && String(Reflect.get(output, "fileName")).endsWith(".css")
}

function relativeTo(root: string, path: string): string {
  const base = root.replace(/\\/g, "/").replace(/\/$/, "")
  const normalized = path.replace(/\\/g, "/")
  return normalized === base ? "." : normalized.startsWith(`${base}/`) ? normalized.slice(base.length + 1) : normalized
}

interface Edges {
  imports: Set<string>
  dynamicImports: Set<string>
}

function createEdgeReader(ids: ReadonlyMap<string, string>, getModuleInfo: CollectOptions["getModuleInfo"]): (raw: string) => Edges {
  const infos = new Map<string, ModuleInfoLike | null | undefined>()
  const staticMemo = new Map<string, Edges>()
  const dynamicMemo = new Map<string, ReadonlySet<string>>()
  const infoOf = (raw: string) => {
    if (!infos.has(raw)) infos.set(raw, getModuleInfo(raw))
    return infos.get(raw)
  }

  function walkSccs<T>(
    start: string,
    memo: Map<string, T>,
    neighborsOf: (raw: string) => string[],
    buildScc: (members: readonly string[]) => T,
  ): T {
    const cached = memo.get(start)
    if (cached) return cached

    let nextIndex = 0
    const index = new Map<string, number>()
    const lowlink = new Map<string, number>()
    const onStack = new Set<string>()
    const stack: string[] = []
    const frames: Array<{ raw: string, neighbors: string[], pos: number }> = []

    const enter = (raw: string) => {
      const idx = nextIndex++
      index.set(raw, idx)
      lowlink.set(raw, idx)
      stack.push(raw)
      onStack.add(raw)
      frames.push({ raw, neighbors: neighborsOf(raw), pos: 0 })
    }

    enter(start)
    while (frames.length) {
      const frame = frames[frames.length - 1]!
      if (frame.pos < frame.neighbors.length) {
        const next = frame.neighbors[frame.pos++]!
        if (memo.has(next)) continue
        const nextIdx = index.get(next)
        if (nextIdx === undefined) {
          enter(next)
        }
        else if (onStack.has(next)) {
          const currentLow = lowlink.get(frame.raw)!
          if (nextIdx < currentLow) lowlink.set(frame.raw, nextIdx)
        }
        continue
      }
      frames.pop()
      const raw = frame.raw
      const rawLow = lowlink.get(raw)!
      if (frames.length) {
        const parent = frames[frames.length - 1]!
        const parentLow = lowlink.get(parent.raw)!
        if (rawLow < parentLow) lowlink.set(parent.raw, rawLow)
      }
      if (rawLow === index.get(raw)) {
        const members: string[] = []
        let member: string
        do {
          member = stack.pop()!
          onStack.delete(member)
          members.push(member)
        } while (member !== raw)
        const value = buildScc(members)
        for (const item of members) memo.set(item, value)
      }
    }

    return memo.get(start)!
  }

  function resolveDynamic(start: string): ReadonlySet<string> {
    return walkSccs(
      start,
      dynamicMemo,
      (raw) => {
        const info = infoOf(raw)
        if (!info) return []
        const neighbors: string[] = []
        for (const next of info.importedIds) if (!ids.has(next)) neighbors.push(next)
        for (const next of info.dynamicallyImportedIds) if (!ids.has(next)) neighbors.push(next)
        return neighbors
      },
      (members) => {
        const targets = new Set<string>()
        for (const member of members) {
          const info = infoOf(member)
          if (!info) continue
          for (const next of info.importedIds) {
            const id = ids.get(next)
            if (id) {
              targets.add(id)
            }
            else {
              const sub = dynamicMemo.get(next)
              if (sub) for (const item of sub) targets.add(item)
            }
          }
          for (const next of info.dynamicallyImportedIds) {
            const id = ids.get(next)
            if (id) {
              targets.add(id)
            }
            else {
              const sub = dynamicMemo.get(next)
              if (sub) for (const item of sub) targets.add(item)
            }
          }
        }
        return targets
      },
    )
  }

  function resolveStatic(start: string): Edges {
    return walkSccs(
      start,
      staticMemo,
      (raw) => {
        const info = infoOf(raw)
        if (!info) return []
        const neighbors: string[] = []
        for (const next of info.importedIds) if (!ids.has(next)) neighbors.push(next)
        return neighbors
      },
      (members) => {
        const edges: Edges = { imports: new Set(), dynamicImports: new Set() }
        for (const member of members) {
          const info = infoOf(member)
          if (!info) continue
          for (const next of info.importedIds) {
            const id = ids.get(next)
            if (id) {
              edges.imports.add(id)
            }
            else {
              const sub = staticMemo.get(next)
              if (sub) {
                for (const item of sub.imports) edges.imports.add(item)
                for (const item of sub.dynamicImports) edges.dynamicImports.add(item)
              }
            }
          }
          for (const next of info.dynamicallyImportedIds) {
            const id = ids.get(next)
            if (id) {
              edges.dynamicImports.add(id)
            }
            else {
              for (const item of resolveDynamic(next)) edges.dynamicImports.add(item)
            }
          }
        }
        return edges
      },
    )
  }

  return (root) => {
    const result: Edges = { imports: new Set(), dynamicImports: new Set() }
    const info = infoOf(root)
    if (!info) return result
    for (const next of info.importedIds) {
      const id = ids.get(next)
      if (id) {
        result.imports.add(id)
        continue
      }
      const edges = resolveStatic(next)
      for (const item of edges.imports) result.imports.add(item)
      for (const item of edges.dynamicImports) result.dynamicImports.add(item)
    }
    for (const next of info.dynamicallyImportedIds) {
      const id = ids.get(next)
      if (id) {
        result.dynamicImports.add(id)
        continue
      }
      for (const item of resolveDynamic(next)) result.dynamicImports.add(item)
    }
    return result
  }
}

function staticChunkFiles(byFile: ReadonlyMap<string, OutputChunkLike>, pending: string[]): Set<string> {
  const loaded = new Set<string>()
  while (pending.length) {
    const file = pending.pop()!
    if (loaded.has(file)) continue
    loaded.add(file)
    const imports = byFile.get(file)?.imports
    if (imports) for (const imported of imports) pending.push(imported)
  }
  return loaded
}

interface PreparedEnvironmentReport {
  chunkBuffers: Buffer[]
  cssBuffers: Array<Buffer | Uint8Array>
  cssEntries: BundleFile[]
  report: BundleEnvironmentReport
}

function prepareEnvironmentReport(bundle: Record<string, unknown>, options: CollectOptions): PreparedEnvironmentReport {
  const chunks = Object.values(bundle).filter(isChunk)
  const byFile = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
  const startup = staticChunkFiles(byFile, chunks.filter(chunk => chunk.isEntry).map(chunk => chunk.fileName))
  const ids = new Map<string, string>()
  const packages = new Map<string, string | undefined>()
  const resolvedModuleIds = new Map<string, string>()
  const resolveModuleId = (raw: string): string => {
    let cached = resolvedModuleIds.get(raw)
    if (cached === undefined) {
      cached = moduleId(raw, options.root, packages)
      resolvedModuleIds.set(raw, cached)
    }
    return cached
  }
  const isEntry = (id: string, chunk: OutputChunkLike) => options.getModuleInfo(id)?.isEntry ?? chunk.facadeModuleId === id
  for (const chunk of chunks) {
    for (const [id, module] of Object.entries(chunk.modules)) if (module.renderedLength > 0 || isEntry(id, chunk)) ids.set(id, resolveModuleId(id))
  }
  const edges = createEdgeReader(ids, options.getModuleInfo)
  const client = options.side === "client"

  const chunkItems = chunks.map((chunk) => {
    const buffer = Buffer.from(chunk.code)
    const bytes = buffer.byteLength
    const entries = Object.entries(chunk.modules).filter(([id]) => ids.has(id))
    const merged = new Map<string, { rendered: number, imports: Set<string>, dynamicImports: Set<string>, entry: boolean }>()
    for (const [raw, module] of entries) {
      const id = ids.get(raw)!
      const row = merged.get(id) ?? { rendered: 0, imports: new Set<string>(), dynamicImports: new Set<string>(), entry: false }
      const out = edges(raw)
      row.rendered += module.renderedLength
      for (const next of out.imports) row.imports.add(next)
      for (const next of out.dynamicImports) row.dynamicImports.add(next)
      row.entry ||= isEntry(raw, chunk)
      merged.set(id, row)
    }
    const shares = allocateBytes([...merged.values()].map(row => row.rendered), bytes)
    const modules: BundleModule[] = [...merged].map(([id, row], index) => ({
      id,
      bytes: shares[index]!,
      imports: [...row.imports].filter(next => next !== id).sort(),
      dynamicImports: [...row.dynamicImports].filter(next => next !== id && !row.imports.has(next)).sort(),
      entry: row.entry,
    })).sort((left, right) => right.bytes - left.bytes || left.id.localeCompare(right.id))
    const css = client ? [...chunk.viteMetadata?.importedCss ?? []].sort() : []
    const row: BundleChunk = {
      file: chunk.fileName,
      bytes,
      gzip: 0,
      entry: chunk.isEntry,
      startup: startup.has(chunk.fileName),
      imports: [...chunk.imports].sort(),
      ...(css.length ? { css } : {}),
      modules,
    }
    return { buffer, row }
  }).sort((left, right) => right.row.bytes - left.row.bytes || left.row.file.localeCompare(right.row.file))

  const rows = chunkItems.map(item => item.row)
  const chunkBuffers = chunkItems.map(item => item.buffer)

  const cssItems = client
    ? Object.values(bundle).filter(isCssAsset).map((asset) => {
        const source = typeof asset.source === "string" ? Buffer.from(asset.source) : asset.source
        return { buffer: source, entry: { file: asset.fileName, bytes: source.byteLength, gzip: 0 } }
      }).sort((left, right) => right.entry.bytes - left.entry.bytes || left.entry.file.localeCompare(right.entry.file))
    : []
  const cssEntries = cssItems.map(item => item.entry)
  const cssBuffers = cssItems.map(item => item.buffer)

  const unavailable = options.routeOptions?.unavailable ?? options.routes?.find(route => route.unavailable)?.unavailable
  const routeOptions = unavailable ? { ...options.routeOptions, unavailable } : options.routeOptions

  let routes: BundleEnvironmentReport["routes"]
  if (client && !unavailable && options.routes?.length) {
    const moduleToChunks = new Map<string, string[]>()
    for (const chunk of rows) {
      for (const module of chunk.modules) {
        let list = moduleToChunks.get(module.id)
        if (!list) {
          list = []
          moduleToChunks.set(module.id, list)
        }
        list.push(chunk.file)
      }
    }
    routes = options.routes.map((route) => {
      let files = route.files
      const layout = route.layout
      if (layout) {
        const rendererId = resolveModuleId(layout.component)
        const rendererChunks = moduleToChunks.get(rendererId)
        let usesLayout = false
        if (rendererChunks?.length) {
          if (rendererChunks.some(file => startup.has(file))) {
            usesLayout = true
          }
          else {
            const pending: string[] = []
            for (const file of files) {
              if (file === layout.file) continue
              const held = moduleToChunks.get(resolveModuleId(file))
              if (held) for (const chunkFile of held) pending.push(chunkFile)
            }
            const loaded = staticChunkFiles(byFile, pending)
            usesLayout = rendererChunks.some(file => loaded.has(file))
          }
        }
        if (!usesLayout) files = files.filter(file => file !== layout.file)
      }
      return { path: route.path, components: files.map(resolveModuleId) }
    })
  }

  return {
    chunkBuffers,
    cssBuffers,
    cssEntries,
    report: {
      schemaVersion: 1,
      build: options.build,
      environment: options.environment,
      side: options.side,
      outDir: relativeTo(options.root, options.outDir),
      chunks: rows,
      ...(cssEntries.length ? { css: cssEntries } : {}),
      ...(routes?.length ? { routes } : {}),
      ...(client && routeOptions ? { routeOptions } : {}),
    },
  }
}

/** Reads one build's output: the bytes of each chunk, the share of each module, and the startup files. */
export function collectEnvironmentReport(bundle: Record<string, unknown>, options: CollectOptions): BundleEnvironmentReport {
  const { chunkBuffers, cssBuffers, cssEntries, report } = prepareEnvironmentReport(bundle, options)
  for (let index = 0; index < report.chunks.length; index++) {
    report.chunks[index]!.gzip = gzipSync(chunkBuffers[index]!).length
  }
  for (let index = 0; index < cssEntries.length; index++) {
    cssEntries[index]!.gzip = gzipSync(cssBuffers[index]!).length
  }
  return report
}

/** Reads one build's output and compresses chunks and stylesheets in parallel. */
export async function collectEnvironmentReportAsync(bundle: Record<string, unknown>, options: CollectOptions): Promise<BundleEnvironmentReport> {
  const { chunkBuffers, cssBuffers, cssEntries, report } = prepareEnvironmentReport(bundle, options)
  const [chunkGzips, cssGzips] = await Promise.all([
    Promise.all(chunkBuffers.map(buffer => gzipAsync(buffer))),
    Promise.all(cssBuffers.map(buffer => gzipAsync(buffer))),
  ])
  for (let index = 0; index < report.chunks.length; index++) {
    report.chunks[index]!.gzip = chunkGzips[index]!.length
  }
  for (let index = 0; index < cssEntries.length; index++) {
    cssEntries[index]!.gzip = cssGzips[index]!.length
  }
  return report
}

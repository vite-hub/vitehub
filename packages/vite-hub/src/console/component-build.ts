/*
 * Compile a plugin browser export or a local Vue page without running the app's Vite plugins a second time.
 * The ESM factory takes the Console's Vue namespace. Only local pages need Vue in the app to compile their SFCs.
 */
import { readFile, stat } from "node:fs/promises"
import { dirname, isAbsolute, matchesGlob, resolve } from "node:path"
import { findPluginVuePackage, importPackage } from "@vite-hub/internal/host-packages"
import { build, isCSSRequest, normalizePath, preprocessCSS } from "vite"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { consoleViewerMaxBytes, type ConsoleViewerBundle } from "./runtime/definitions.ts"

import type { Plugin, ResolvedConfig } from "vite"

interface FileStamp {
  file: string
  mtimeMs: number
  size: number
  source?: string
}

interface CachedViewerEntry {
  bundle: ConsoleViewerBundle
  deps: readonly FileStamp[]
  primary?: FileStamp
}

interface ViewerWatch {
  depFiles: ReadonlySet<string>
  entry: string
  globs: readonly string[]
  root: string
  section: string
}

const viewerRacyWindowMs = 2_000
const maxViewerCacheEntries = 128
const failedViewerRoots = new Set<string>()
const viewerWatches = new Map<string, ViewerWatch>()
const viewerCache = new Map<string, CachedViewerEntry>()

async function statFile(file: string): Promise<{ mtimeMs: number, size: number } | undefined> {
  try {
    const info = await stat(file)
    return info.isFile() ? { mtimeMs: info.mtimeMs, size: info.size } : undefined
  }
  catch {
    return undefined
  }
}

async function createStamp(file: string): Promise<FileStamp | undefined> {
  const info = await statFile(file)
  if (!info) return undefined
  const racy = Date.now() - info.mtimeMs < viewerRacyWindowMs
  const source = racy ? await readFile(file, "utf8").catch(() => undefined) : undefined
  return { file, mtimeMs: info.mtimeMs, size: info.size, ...(source !== undefined ? { source } : {}) }
}

async function isStampCurrent(stamp: FileStamp): Promise<boolean> {
  const info = await statFile(stamp.file)
  if (!info || info.mtimeMs !== stamp.mtimeMs || info.size !== stamp.size) return false
  if (Date.now() - info.mtimeMs < viewerRacyWindowMs) {
    if (stamp.source === undefined) return false
    const currentSource = await readFile(stamp.file, "utf8").catch(() => undefined)
    if (currentSource !== stamp.source) return false
  }
  return true
}

function setCachedViewer(key: string, entry: CachedViewerEntry): void {
  viewerCache.delete(key)
  if (viewerCache.size >= maxViewerCacheEntries) {
    const oldest = viewerCache.keys().next().value
    if (oldest !== undefined) viewerCache.delete(oldest)
  }
  viewerCache.set(key, entry)
}

async function getCachedViewer(key: string): Promise<ConsoleViewerBundle | undefined> {
  const cached = viewerCache.get(key)
  if (!cached) return undefined
  if (cached.primary && !(await isStampCurrent(cached.primary))) return undefined
  for (const dep of cached.deps) {
    if (!(await isStampCurrent(dep))) return undefined
  }
  viewerCache.delete(key)
  viewerCache.set(key, cached)
  return { ...cached.bundle }
}

function collectLocalModulePaths(moduleIds: readonly string[], input: string, primaryFile?: string): string[] {
  const paths = new Set<string>()
  const resolvedInput = resolve(input)
  for (const rawId of moduleIds) {
    if (!rawId || rawId.startsWith("\0")) continue
    const clean = rawId.split("?", 1)[0]!
    if (!isAbsolute(clean)) continue
    const resolved = resolve(clean)
    if (resolved === resolvedInput || resolved === primaryFile) continue
    if (resolved.includes("/node_modules/") || resolved.includes("\\node_modules\\")) continue
    paths.add(resolved)
  }
  return [...paths]
}

/** Whether `file` is a local dependency of any active Console viewer for `projectRoot`. */
export function isConsoleViewerDependency(projectRoot: string, file: string): boolean {
  const resolvedRoot = resolve(projectRoot)
  if (failedViewerRoots.has(resolvedRoot)) return true
  const resolvedFile = resolve(file)
  for (const watch of viewerWatches.values()) {
    if (watch.root !== resolvedRoot) continue
    if (watch.depFiles.has(resolvedFile) || watch.globs.some(pattern => matchesGlob(resolvedFile, pattern))) return true
  }
  return false
}

/** Drops cached Console viewers for `projectRoot` that are no longer part of the active catalog. */
export function pruneConsoleViewers(projectRoot: string, active: readonly Pick<ConsoleViewerBundle, "entry" | "section">[]): void {
  const resolvedRoot = resolve(projectRoot)
  failedViewerRoots.delete(resolvedRoot)
  const activeIds = new Set(active.map(viewer => `${viewer.section}\0${viewer.entry}`))
  for (const [key, cached] of viewerWatches) {
    if (cached.root === resolvedRoot && !activeIds.has(`${cached.section}\0${cached.entry}`)) {
      viewerWatches.delete(key)
      viewerCache.delete(key)
    }
  }
}

async function hostVuePlugin(root: string, page: string): Promise<Plugin> {
  const packageJson = await findPluginVuePackage(root)
  const factory = packageJson && (await importPackage(packageJson)).default
  if (typeof factory !== "function") throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_APP_VUE_PLUGIN_MISSING({ file: page })
  // SAFETY: the default export of `@vitejs/plugin-vue` is its plugin factory, and the check above proves it is a function.
  return (factory as () => Plugin)()
}

export async function buildConsoleViewer(root: string, section: string, entry: string, page?: string): Promise<ConsoleViewerBundle> {
  const primaryFile = page ? resolve(root, page) : isAbsolute(entry) ? entry : undefined
  const cacheKey = `${root}\0${section}\0${entry}\0${primaryFile ?? ""}`
  const hit = await getCachedViewer(cacheKey)
  if (hit) return hit

  try {
    return await compileConsoleViewer(root, section, entry, page, primaryFile, cacheKey)
  }
  catch (error) {
    failedViewerRoots.add(resolve(root))
    viewerCache.delete(cacheKey)
    throw error
  }
}

async function compileConsoleViewer(root: string, section: string, entry: string, page: string | undefined, primaryFile: string | undefined, cacheKey: string): Promise<ConsoleViewerBundle> {
  const started = Date.now()
  const primaryStamp = primaryFile ? await createStamp(primaryFile) : undefined
  const input = normalizePath(resolve(root, ".vitehub-console-viewer.js"))
  const globs = new Set<string>()
  const assetDependencies = new Set<string>()
  let viewerConfig: ResolvedConfig
  const result = await build({
    root,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: "error",
    plugins: [page ? await hostVuePlugin(root, page) : undefined, {
      name: "vitehub-console-viewer-dependencies",
      enforce: "pre",
      configResolved(config) {
        viewerConfig = config
      },
      async transform(source, id) {
        for (const match of source.matchAll(/import\.meta\.glob\s*(?:<[^;]*?>\s*)?\(\s*(?:["'`]([^"'`]+)["'`])?/g)) {
          const pattern = match[1]
          const base = dirname(id.split("?", 1)[0]!)
          if (pattern?.startsWith(".")) globs.add(resolve(base, pattern))
          else if (pattern?.startsWith("/")) globs.add(resolve(root, pattern.slice(1)))
          else globs.add(resolve(root, "**/*"))
        }
        for (const match of source.matchAll(/\bnew\s+URL\s*\(\s*(["'`])([^"'`]+)\1\s*,\s*import\.meta\.url/g)) {
          const path = match[2]!.split(/[?#]/, 1)[0]
          if (!path || /^(?:[a-z]+:|\/\/)/i.test(path)) continue
          const base = path.startsWith("/") ? root : dirname(id.split("?", 1)[0]!)
          if (path.includes("${")) globs.add(resolve(base, path.replace(/^\//, "").replace(/\${[^}]*\}/g, "**")))
          else assetDependencies.add(resolve(base, path.replace(/^\//, "")))
        }
        if (!isCSSRequest(id)) return
        const css = /@(?:import|use|forward)\b/i.test(source) ? await preprocessCSS(source, id, viewerConfig) : { code: source, deps: undefined }
        for (const file of css.deps ?? []) assetDependencies.add(file)
        const urls = new Set<string>()
        for (const list of css.code.matchAll(/\bimage-set\(((?:[^()]|\([^()]*\))*)\)/gi)) {
          for (const item of list[1]!.matchAll(/(?:^|,)\s*(["'])(.*?)\1/g)) urls.add(item[2]!)
        }
        for (const match of css.code.matchAll(/url\(\s*(?:"([^"]+)"|'([^']+)'|([^\s)]+))\s*\)/gi)) {
          urls.add(match[1] ?? match[2] ?? match[3]!)
        }
        for (const raw of urls) {
          const url = raw.split(/[?#]/, 1)[0]
          if (!url || /^(?:[a-z]+:|\/\/)/i.test(url)) continue
          const base = url.startsWith("/") ? root : dirname(id.split("?", 1)[0]!)
          assetDependencies.add(resolve(base, decodeURI(url.replace(/^\//, ""))))
        }
      },
    }, {
      name: "vitehub-console-viewer",
      resolveId(id) {
        if (id === input) return input
      },
      load(id) {
        if (id === input) return `export { default } from ${JSON.stringify(page ?? entry)}`
      },
    }],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      lib: { entry: input, formats: ["iife"], name: "viewer", fileName: "viewer" },
      rolldownOptions: {
        external: ["vue"],
        output: { exports: "default", globals: { vue: "Vue" }, codeSplitting: false },
      },
    },
  })
  const buildResult = Array.isArray(result) ? result[0] : result
  const files = buildResult && "output" in buildResult ? buildResult.output : []
  const script = files.find(file => file.type === "chunk")
  const style = files.find(file => file.type === "asset" && file.fileName.endsWith(".css"))
  if (script?.type !== "chunk" || files.length !== (style ? 2 : 1)) {
    throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_COMPONENTS_INVALID({ entry })
  }
  const css = style?.type === "asset" ? String(style.source) : ""
  const code = `export default function (Vue) {\n${script.code}\nreturn viewer\n}`
  if (Buffer.byteLength(code) + Buffer.byteLength(css) > consoleViewerMaxBytes) {
    throw viteHubErrorDiagnostics.VITE_HUB_CONSOLE_COMPONENTS_INVALID({ entry })
  }
  const bundle: ConsoleViewerBundle = { section, entry, code, css }
  const depPaths = collectLocalModulePaths([...(script.moduleIds ?? []), ...assetDependencies], input, primaryFile)
  const deps = (await Promise.all(depPaths.map(createStamp))).filter((stamp): stamp is FileStamp => stamp !== undefined)
  if (primaryStamp || depPaths.length || globs.size) {
    const depFiles = new Set(depPaths)
    if (primaryFile && !primaryFile.includes("/node_modules/") && !primaryFile.includes("\\node_modules\\")) {
      depFiles.add(resolve(primaryFile))
    }
    viewerWatches.set(cacheKey, { depFiles, entry, globs: [...globs], root: resolve(root), section })
    if (!globs.size && deps.length === depPaths.length && deps.every(dep => dep.mtimeMs < started)) {
      setCachedViewer(cacheKey, {
        bundle,
        deps,
        ...(primaryStamp ? { primary: primaryStamp } : {}),
      })
    }
    else viewerCache.delete(cacheKey)
  }
  return { ...bundle }
}

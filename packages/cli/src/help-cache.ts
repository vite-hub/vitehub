import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

import type { ViteHubCliCommandNamespace } from "@vite-hub/internal/cli"

export interface CachedHelpFeature {
  description?: string
  name: string
  usage?: string
}

export interface CachedHelpNamespace {
  defaultFeature?: string
  description?: string
  features: CachedHelpFeature[]
  name: string
}

export interface CachedHelp {
  commands: { description: string, group?: "console", name: string }[]
  namespaces: CachedHelpNamespace[]
}

interface CacheFile {
  dirs: string[]
  files: string[]
  help: CachedHelp
  key: string
  version: number
}

export interface HelpCacheProjectSnapshot {
  env: NodeJS.ProcessEnv
  hash: string
  lines: readonly string[]
}

export interface HelpCacheLookup {
  help?: CachedHelp
  snapshot?: HelpCacheProjectSnapshot
}

const cacheVersion = 5
const configExtensions = ["js", "mjs", "cjs", "ts", "mts", "cts"]
const maxProjectFiles = 10_000
const generatedDirs = new Set([".git", ".cache", ".data", ".netlify", ".nitro", ".nuxt", ".output", ".vercel", ".vitehub", ".wrangler", "coverage", "dist", "node_modules"])
const workspaceFiles = ["bun.lock", "bun.lockb", "npm-shrinkwrap.json", "package-lock.json", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock"]
const installMarkers = [".modules.yaml", ".package-lock.json", ".yarn-state.yml"]
const shellEnv = new Set(["_", "OLDPWD", "PWD", "SHLVL"])

function cacheFile(rootDir: string): string {
  return join(rootDir, ".vitehub/cli/help.json")
}

function projectConfigPaths(rootDir: string): string[] {
  const found: string[] = []
  for (const name of ["vite", "nuxt"]) {
    for (const extension of configExtensions) {
      const file = join(rootDir, `${name}.config.${extension}`)
      if (existsSync(file)) found.push(file)
    }
  }
  return found
}

function hasProjectConfig(rootDir: string): boolean {
  return projectConfigPaths(rootDir).length > 0
}

function statLine(path: string): string {
  try {
    const stat = statSync(path)
    return `${path}\t${stat.size}\t${stat.mtimeMs}`
  }
  catch {
    return `${path}\t-`
  }
}

function walkFiles(dir: string, lines: string[]): boolean {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  }
  catch {
    return true
  }
  for (const entry of entries.sort((left, right) => left.name < right.name ? -1 : 1)) {
    if (generatedDirs.has(entry.name)) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!walkFiles(path, lines)) return false
    }
    else {
      lines.push(statLine(path))
      if (lines.length > maxProjectFiles) return false
    }
  }
  return true
}

function configuredDefinitionDirs(root: string): string[] {
  const dirs = new Set<string>([join(root, "server")])
  for (const file of projectConfigPaths(root)) {
    let source: string
    try {
      source = readFileSync(file, "utf8")
    }
    catch {
      continue
    }
    const rootDirMatch = /\brootDir\s*:\s*["'`]([^"'`]+)["'`]/u.exec(source)
    const viteRootMatch = /\broot\s*:\s*["'`]([^"'`]+)["'`]/u.exec(source)
    const serverDirMatch = /\bserverDir\s*:\s*["'`]([^"'`]+)["'`]/u.exec(source)
    const appRoot = rootDirMatch?.[1] ? resolve(root, rootDirMatch[1]) : viteRootMatch?.[1] ? resolve(root, viteRootMatch[1]) : root
    if (serverDirMatch?.[1]) dirs.add(resolve(appRoot, serverDirMatch[1]))
    else if (appRoot !== root) dirs.add(join(appRoot, "server"))
  }
  return [...dirs].filter(dir => existsSync(dir)).sort()
}

function projectLines(rootDir: string, env: NodeJS.ProcessEnv): string[] | undefined {
  const root = resolve(rootDir)
  const lines = [`v${cacheVersion}`, root, statLine(fileURLToPath(import.meta.url)), statLine(process.argv[1] ?? ""), statLine(join(root, ".vitehub/link.json"))]
  for (const name of Object.keys(env).filter(name => !shellEnv.has(name)).sort()) lines.push(`env ${name}=${env[name]}`)
  for (let dir = root; ; dir = dirname(dir)) {
    for (const name of workspaceFiles) {
      if (existsSync(join(dir, name))) lines.push(statLine(join(dir, name)))
    }
    for (const name of installMarkers) {
      if (existsSync(join(dir, "node_modules", name))) lines.push(statLine(join(dir, "node_modules", name)))
    }
    if (dirname(dir) === dir) break
  }
  try {
    const entries = readdirSync(root, { withFileTypes: true })
    for (const entry of entries.sort((left, right) => left.name < right.name ? -1 : 1)) {
      if (generatedDirs.has(entry.name) || entry.isDirectory()) continue
      lines.push(statLine(join(root, entry.name)))
    }
  }
  catch {
    return undefined
  }
  for (const dir of configuredDefinitionDirs(root)) {
    lines.push(`def ${dir}`)
    if (!walkFiles(dir, lines)) return undefined
  }
  return lines
}

function inputLines(files: readonly string[], dirs: readonly string[], known?: ReadonlyMap<string, string>): string[] | undefined {
  const lines = files.map(file => known?.get(file) ?? statLine(file))
  for (const dir of dirs) {
    lines.push(`dir ${dir}`)
    if (!walkFiles(dir, lines)) return
  }
  return lines
}

function hash(lines: readonly string[]): string {
  return createHash("sha256").update(lines.join("\n")).digest("hex")
}

function isInside(path: string, dir: string): boolean {
  return path === dir || path.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`)
}

function isGeneratedPath(path: string): boolean {
  return path.split(sep).some(segment => generatedDirs.has(segment))
}

function trackedPaths(root: string, coveredDirs: readonly string[], paths: Iterable<string>): string[] {
  return [...new Set([...paths].map(path => resolve(path)))].filter((path) => {
    if (path === root || isGeneratedPath(path)) return false
    if (dirname(path) === root && !isDirectory(path)) return false
    return !coveredDirs.some(dir => isInside(path, dir))
  })
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  }
  catch {
    return false
  }
}

function computeSnapshot(rootDir: string, env: NodeJS.ProcessEnv): HelpCacheProjectSnapshot | undefined {
  const startEnv = { ...env }
  const lines = projectLines(rootDir, startEnv)
  return lines ? { env: startEnv, hash: hash(lines), lines } : undefined
}

export function readHelpCacheLookup(rootDir: string, env: NodeJS.ProcessEnv): HelpCacheLookup {
  if (!hasProjectConfig(rootDir)) return {}
  let cached: Partial<CacheFile> | undefined
  try {
    cached = JSON.parse(readFileSync(cacheFile(rootDir), "utf8"))
  }
  catch {
    cached = undefined
  }
  const snapshot = computeSnapshot(rootDir, env)
  if (!snapshot || !cached || cached.version !== cacheVersion || !cached.help || !Array.isArray(cached.files) || !Array.isArray(cached.dirs)) {
    return snapshot ? { snapshot } : {}
  }
  const inputs = inputLines(cached.files, cached.dirs)
  if (inputs && hash([...snapshot.lines, ...inputs]) === cached.key) return { help: cached.help, snapshot }
  return { snapshot }
}

export function readHelpCache(rootDir: string, env: NodeJS.ProcessEnv): CachedHelp | undefined {
  return readHelpCacheLookup(rootDir, env).help
}

export interface HelpCacheRecording {
  stop: () => void
  write: (namespaces: readonly ViteHubCliCommandNamespace[], commands: CachedHelp["commands"], inputs: readonly string[]) => void
}

export function recordHelpCache(rootDir: string, env: NodeJS.ProcessEnv, precomputed?: HelpCacheProjectSnapshot): HelpCacheRecording | undefined {
  if (!precomputed && !hasProjectConfig(rootDir)) return
  const before = precomputed ?? computeSnapshot(rootDir, env)
  if (!before) return
  const imported = new Map<string, string>()
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context)
      const path = result.url.startsWith("file:") ? fileURLToPath(result.url) : undefined
      if (path && !imported.has(path)) imported.set(path, statLine(path))
      return result
    },
  })
  return {
    stop: () => hooks.deregister(),
    write(namespaces, commands, inputs) {
      hooks.deregister()
      const after = projectLines(rootDir, before.env)
      if (!after || hash(after) !== before.hash) return
      const root = resolve(rootDir)
      const coveredDirs = configuredDefinitionDirs(root)
      const inputPaths = trackedPaths(root, coveredDirs, inputs)
      const dirs = inputPaths.filter(isDirectory).sort()
      const files = [...new Set([
        ...trackedPaths(root, [...coveredDirs, ...dirs], imported.keys()),
        ...inputPaths.filter(path => !dirs.includes(path)),
      ])].sort()
      const extra = inputLines(files, dirs, imported)
      if (!extra) return
      const help: CachedHelp = {
        commands,
        namespaces: namespaces.map(namespace => ({
          ...(namespace.defaultFeature ? { defaultFeature: namespace.defaultFeature } : {}),
          ...(namespace.description ? { description: namespace.description } : {}),
          features: namespace.features.map(feature => ({
            ...(feature.description ? { description: feature.description } : {}),
            name: feature.name,
            ...(feature.usage ? { usage: feature.usage } : {}),
          })),
          name: namespace.name,
        })),
      }
      const content: CacheFile = { dirs, files, help, key: hash([...after, ...extra]), version: cacheVersion }
      const file = cacheFile(rootDir)
      const temporary = `${file}.${process.pid}.tmp`
      try {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(temporary, JSON.stringify(content))
        renameSync(temporary, file)
      }
      catch {
        return
      }
    },
  }
}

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
  commands: { description: string, name: string }[]
  namespaces: CachedHelpNamespace[]
}

interface CacheFile {
  dirs: string[]
  files: string[]
  help: CachedHelp
  key: string
  version: number
}

const cacheVersion = 3
const configExtensions = ["js", "mjs", "cjs", "ts", "mts", "cts"]
const maxProjectFiles = 10_000
const generatedDirs = new Set([".git", ".cache", ".data", ".netlify", ".nitro", ".nuxt", ".output", ".vercel", ".vitehub", ".wrangler", "coverage", "dist", "node_modules"])
const workspaceFiles = ["bun.lock", "bun.lockb", "npm-shrinkwrap.json", "package-lock.json", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock"]
const installMarkers = [".modules.yaml", ".package-lock.json", ".yarn-state.yml"]
const shellEnv = new Set(["_", "OLDPWD", "PWD", "SHLVL"])

function cacheFile(rootDir: string): string {
  return join(rootDir, ".vitehub/cli/help.json")
}

function hasCacheableProjectConfig(rootDir: string): boolean {
  return configExtensions.some(extension => existsSync(join(rootDir, `vite.config.${extension}`)))
    && !configExtensions.some(extension => existsSync(join(rootDir, `nuxt.config.${extension}`)))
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
  return walkFiles(root, lines) ? lines : undefined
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

function outsideProject(rootDir: string, paths: Iterable<string>): string[] {
  const root = resolve(rootDir)
  return [...new Set([...paths].map(path => resolve(path)))].filter(path => !isInside(path, root) && !path.split(sep).includes("node_modules"))
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  }
  catch {
    return false
  }
}

export function readHelpCache(rootDir: string, env: NodeJS.ProcessEnv): CachedHelp | undefined {
  if (!hasCacheableProjectConfig(rootDir)) return
  let cached: Partial<CacheFile>
  try {
    cached = JSON.parse(readFileSync(cacheFile(rootDir), "utf8"))
  }
  catch {
    return
  }
  if (cached.version !== cacheVersion || !cached.help || !Array.isArray(cached.files) || !Array.isArray(cached.dirs)) return
  const project = projectLines(rootDir, env)
  const inputs = project && inputLines(cached.files, cached.dirs)
  return inputs && hash([...project, ...inputs]) === cached.key ? cached.help : undefined
}

export interface HelpCacheRecording {
  stop: () => void
  write: (namespaces: readonly ViteHubCliCommandNamespace[], commands: CachedHelp["commands"], inputs: readonly string[]) => void
}

export function recordHelpCache(rootDir: string, env: NodeJS.ProcessEnv): HelpCacheRecording | undefined {
  if (!hasCacheableProjectConfig(rootDir)) return
  const startEnv = { ...env }
  const before = projectLines(rootDir, startEnv)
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
      const after = projectLines(rootDir, startEnv)
      if (!after || hash(after) !== hash(before)) return
      const inputPaths = outsideProject(rootDir, inputs)
      const dirs = inputPaths.filter(isDirectory).sort()
      const files = [...new Set([...outsideProject(rootDir, imported.keys()), ...inputPaths.filter(path => !dirs.includes(path))])].sort()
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

import { basename, isAbsolute, relative, resolve } from "node:path"

import { isDefinitionSourceFile } from "@vite-hub/internal/definition-catalog"

import { isConsoleViewerDependency } from "./component-build.ts"

const ignoredWatchDirs = new Set([".vitehub", ".nuxt", ".output", ".nitro", ".vercel", ".git", "node_modules", "dist"])
const rootConfigPattern = /^(?:package\.json|(?:vitehub|nuxt|vite)\.config\.[cm]?[jt]s)$/i
const suffixDefinitionPattern = /\.(?:agent|browser|channel|connection|daemon|database|queue|sandbox-task|schedule|workflow|workspace)\.[cm]?[jt]s$/i
const testFilePattern = /\.(?:test|spec)\.[cm]?[jt]sx?$/i

export interface ConsoleWatchFilterContext {
  discoveryRoot?: string
  extraRoots?: readonly (string | undefined)[]
  projectRoot?: string
  rateLimit?: { root?: string, scanDirs?: readonly string[], serverDirs?: readonly string[] }
  scanDirs?: readonly (string | undefined)[]
  serverDirs?: readonly string[]
}

function normalizeSlashes(value: string): string {
  return value.replaceAll("\\", "/")
}

function isInsideDir(file: string, dir: string): boolean {
  const rel = normalizeSlashes(relative(dir, file))
  return rel === "" || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel))
}

function hasIgnoredSegment(file: string, roots: readonly string[]): boolean {
  for (const root of roots) {
    if (!isInsideDir(file, root)) continue
    const rel = normalizeSlashes(relative(root, file))
    if (rel.split("/").some(segment => ignoredWatchDirs.has(segment))) return true
  }
  return false
}

function uniqueResolvedDirs(values: readonly (string | undefined)[]): string[] {
  const unique = new Set<string>()
  for (const value of values) {
    if (value) unique.add(resolve(value))
  }
  return [...unique]
}

/** Whether a dev watcher path can affect the generated Console catalog or local Console apps. */
export function shouldRefreshConsoleForPath(filePath: string | undefined, context: ConsoleWatchFilterContext): boolean {
  if (typeof filePath !== "string" || !filePath) return true
  const baseRoot = context.projectRoot ?? context.discoveryRoot
  if (!baseRoot) return true
  const file = resolve(baseRoot, filePath)
  const roots = uniqueResolvedDirs([context.projectRoot, context.discoveryRoot, ...(context.extraRoots ?? [])])
  if (hasIgnoredSegment(file, roots)) return false

  const primaryRoots = uniqueResolvedDirs([context.projectRoot, context.discoveryRoot])
  const serverDirs = context.serverDirs?.length ? context.serverDirs : ["server"]

  for (const root of primaryRoots) {
    if (isInsideDir(file, resolve(root, "console"))) return true
    if (isConsoleViewerDependency(root, file)) return true
    const rel = normalizeSlashes(relative(root, file))
    if (!rel.includes("/") && rootConfigPattern.test(rel)) return true
  }

  for (const root of roots) {
    for (const serverDir of serverDirs) {
      if (isInsideDir(file, resolve(root, serverDir))) return true
    }
  }

  for (const scanDir of context.scanDirs ?? []) {
    if (!scanDir) continue
    const resolved = resolve(baseRoot, scanDir)
    if (roots.includes(resolved)) continue
    if (isInsideDir(file, resolved)) return true
  }

  const name = basename(file)
  if (testFilePattern.test(name)) return false
  if (context.rateLimit && isDefinitionSourceFile(name)) {
    const { root, scanDirs, serverDirs } = context.rateLimit
    const project = root ?? baseRoot
    const dirs = root || !serverDirs ? [project] : serverDirs
    for (const dir of [...dirs, ...(scanDirs ?? [])]) {
      const target = resolve(project, dir)
      if (!isInsideDir(file, target)) continue
      const exclusionRoot = !root && serverDirs && isInsideDir(target, project) ? project : target
      const segments = normalizeSlashes(relative(exclusionRoot, file)).split("/").slice(0, -1)
      if (segments[0] !== "test" && !segments.some(segment => segment === "tests" || segment === "__tests__" || segment.startsWith("."))) return true
    }
  }
  if (suffixDefinitionPattern.test(name)) {
    return roots.some(root => isInsideDir(file, root))
  }
  return false
}

export function serializeConsoleRefresh<Result>(refresh: () => Promise<Result>): () => Promise<Result> {
  let active = false
  let pending: { promise: Promise<Result>, reject: (reason: unknown) => void, resolve: (value: Result) => void } | undefined

  function drain(): void {
    const next = pending
    pending = undefined
    if (next) run(next.resolve, next.reject)
    else active = false
  }

  function run(resolve: (value: Result) => void, reject: (reason: unknown) => void): void {
    active = true
    Promise.resolve().then(refresh).then(
      (value) => {
        drain()
        resolve(value)
      },
      (reason: unknown) => {
        drain()
        reject(reason)
      },
    )
  }

  return () => {
    if (!active) {
      return new Promise<Result>((resolve, reject) => {
        run(resolve, reject)
      })
    }
    if (!pending) {
      let resolve!: (value: Result) => void
      let reject!: (reason: unknown) => void
      const promise = new Promise<Result>((res, rej) => {
        resolve = res
        reject = rej
      })
      pending = { promise, reject, resolve }
    }
    return pending.promise
  }
}

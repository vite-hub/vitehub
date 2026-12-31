import { mapWithLimit } from "@vite-hub/internal/concurrency"
import { markSourceOrigin } from "@vite-hub/internal/object"
import { glob as tinyglobby } from "tinyglobby"

import { globSourceCapabilities } from "../capabilities.ts"
import { sourceError } from "../core/errors.ts"
import { sourceErrorDiagnostics } from "../error-diagnostics.ts"
import { normalizeSafeSourcePath, normalizeSourcePath } from "../core/path.ts"
import { createPathMatcher } from "./path.ts"

import type { Stats } from "node:fs"
import type { FileSource, SourceContext, SourceFile } from "../core/types.ts"

const globFollowSymlinksConcurrency = 32
const globReadConcurrency = 32

function globDigest(info: Stats) {
  return `${info.size}:${info.mtimeMs}`
}

let nodeFs: typeof import("node:fs/promises") | undefined
let nodePath: typeof import("node:path") | undefined
let nodeFsPromise: Promise<typeof import("node:fs/promises")> | undefined
let nodePathPromise: Promise<typeof import("node:path")> | undefined

function loadNodeFs() {
  return nodeFsPromise ??= import("node:fs/promises").then(mod => (nodeFs = mod))
}

function loadNodePath() {
  return nodePathPromise ??= import("node:path").then(mod => (nodePath = mod))
}

export interface GlobSourceOptions {
  cwd?: string
  dot?: boolean
  followSymlinks?: boolean
  /** Portable glob patterns: backslashes are separators, never escapes. Use [*], [?], [[] for literals. */
  include: string | string[]
  /** Uses the same portable separator and literal syntax as include. */
  ignore?: string | readonly string[]
  keyCache?: boolean
  prefix?: string
}

/** A pattern such as `content/docs/**\/*.md`, or the options. */
export type GlobInput = string | GlobSourceOptions

/**
 * The options a pattern stands for: the folders before its first wildcard are `cwd`, so keys are the paths below
 * them (`content/docs/**\/*.md` keys `guide/setup.md`). A pattern without a wildcard names a folder: every file in it.
 */
export function resolveGlobInput(input: GlobInput): GlobSourceOptions {
  if (typeof input !== "string") return input
  const parts = input.replaceAll("\\", "/").replace(/^\.\//, "").split("/").filter(Boolean)
  const wild = parts.findIndex(part => /[*?[\]{}()!]/.test(part))
  if (wild === -1) return { cwd: parts.join("/") || ".", include: "**/*" }
  return { cwd: parts.slice(0, wild).join("/") || ".", include: parts.slice(wild).join("/") }
}

/** The project's files a glob matches, sorted, and where they sit. Shared by `glob()` and the build that bundles it. */
export async function collectGlobFiles(rootDir: string, options: GlobSourceOptions): Promise<{ paths: ResolvedGlobPaths, keys: string[] }> {
  const paths = await resolveGlobPaths(rootDir, options.cwd)
  return await collectGlobFilesWithPaths(paths, options)
}

async function collectGlobFilesWithPaths(paths: ResolvedGlobPaths, options: GlobSourceOptions): Promise<{ paths: ResolvedGlobPaths, keys: string[] }> {
  const include = normalizePatterns(options.include).map(normalizeGlobPattern)
  const ignore = normalizePatterns(options.ignore).map(normalizeGlobPattern)
  const files = await tinyglobby(include, {
    cwd: paths.cwd,
    dot: options.dot ?? false,
    followSymbolicLinks: options.followSymlinks ?? false,
    ignore: ["**/.git/**", "**/node_modules/**", ...ignore],
    onlyFiles: true,
  })
  const matchesInclude = createPathMatcher(include)
  const matchesIgnore = createPathMatcher(ignore)
  let keys = files
    .map(file => normalizeSafeSourcePath(file, { allowReserved: true }))
    .filter(file => matchesInclude(file) && !matchesIgnore(file))
  if (options.followSymlinks) {
    const resolved = await mapWithLimit(keys, globFollowSymlinksConcurrency, key => resolveRootedGlobFilePath(key, paths, true))
    keys = keys.filter((_, index) => Boolean(resolved[index]))
  }
  return { paths, keys: keys.sort((left, right) => left.localeCompare(right)) }
}

/** Where a key's file is, or undefined when glob() would not read it (a symbolic link it does not follow, say). */
export function globFilePath(key: string, paths: ResolvedGlobPaths, followSymlinks: boolean): Promise<string | undefined> {
  return resolveRootedGlobFilePath(key, paths, followSymlinks)
}

interface GlobKeyListing {
  keys: string[]
  keySet: Set<string>
}

type PendingDirChecks = Map<string, Promise<boolean>>

interface GlobKeyCache {
  paths?: { rootDir: string, promise: Promise<ResolvedGlobPaths> }
  pendingDirs?: { cwd: string, dirs: PendingDirChecks }
  snapshot?: { key: string, listing: Promise<GlobKeyListing> }
  latest?: { key: string, listing: GlobKeyListing }
}

/**
 * Project files that match a pattern, such as `glob("content/docs/**\/*.md")`. Under `vite dev` they are read from
 * disk, so new files show up at once. A ViteHub build bundles a call with literal options into the server, so hosts
 * without a file system, such as Cloudflare Workers, serve the same files.
 */
export function glob(input: GlobInput): FileSource<string> {
  const options = resolveGlobInput(input)
  const prefix = normalizeSafeSourcePath(options.prefix || "", { allowEmpty: true })
  const caches = new WeakMap<SourceContext, GlobKeyCache>()

  function cacheFor(ctx: SourceContext) {
    let cache = caches.get(ctx)
    if (!cache) {
      cache = {}
      caches.set(ctx, cache)
    }
    return cache
  }

  async function getResolvedPaths(ctx: SourceContext): Promise<ResolvedGlobPaths> {
    const rootDir = resolveSourceRoot(ctx)
    const cache = cacheFor(ctx)
    if (cache.paths?.rootDir === rootDir) return await cache.paths.promise
    const entry = { rootDir, promise: resolveGlobPaths(rootDir, options.cwd) }
    cache.paths = entry
    try {
      return await entry.promise
    }
    finally {
      if (cache.paths === entry) cache.paths = undefined
    }
  }

  function getPendingDirs(ctx: SourceContext, cwd: string): PendingDirChecks {
    const cache = cacheFor(ctx)
    if (!cache.pendingDirs || cache.pendingDirs.cwd !== cwd) {
      cache.pendingDirs = { cwd, dirs: new Map() }
    }
    return cache.pendingDirs.dirs
  }

  function contextKeyFor(paths: ResolvedGlobPaths) {
    return `${paths.root}\0${paths.cwd}`
  }

  async function refreshListing(ctx: SourceContext, resolvedPaths?: ResolvedGlobPaths): Promise<{ listing: GlobKeyListing, paths: ResolvedGlobPaths }> {
    const cache = cacheFor(ctx)
    const paths = resolvedPaths ?? await getResolvedPaths(ctx)
    const key = contextKeyFor(paths)
    const keys = (await collectGlobFilesWithPaths(paths, options)).keys
    const listing = { keys, keySet: new Set(keys) }
    cache.latest = { key, listing }
    return { listing, paths }
  }

  async function getCachedListing(ctx: SourceContext, resolvedPaths?: ResolvedGlobPaths): Promise<{ listing: GlobKeyListing, paths: ResolvedGlobPaths }> {
    if (options.keyCache === false) return await refreshListing(ctx, resolvedPaths)
    const paths = resolvedPaths ?? await getResolvedPaths(ctx)
    const key = contextKeyFor(paths)
    const cache = cacheFor(ctx)
    if (!cache.snapshot || cache.snapshot.key !== key) {
      const listing = refreshListing(ctx, paths).then(result => result.listing)
      const entry = { key, listing }
      cache.snapshot = entry
      listing.catch(() => {
        if (cache.snapshot === entry) cache.snapshot = undefined
      })
    }
    return { listing: await cache.snapshot.listing, paths }
  }

  async function getKnownListing(ctx: SourceContext): Promise<{ listing: GlobKeyListing, paths: ResolvedGlobPaths }> {
    const paths = await getResolvedPaths(ctx)
    const key = contextKeyFor(paths)
    const { latest } = cacheFor(ctx)
    if (latest?.key === key) return { listing: latest.listing, paths }
    return await getCachedListing(ctx, paths)
  }

  async function assertKey(key: string, ctx: SourceContext): Promise<ResolvedGlobPaths> {
    const { listing, paths } = await getKnownListing(ctx)
    if (listing.keySet.has(key)) return paths
    if (options.keyCache !== false) {
      throw missingKeyError(key)
    }
    if ((await refreshListing(ctx, paths)).listing.keySet.has(key)) return paths
    throw missingKeyError(key)
  }

  async function resolveGlobFile(
    key: string,
    ctx: SourceContext,
    paths: ResolvedGlobPaths,
    safeDirs?: PendingDirChecks,
  ): Promise<ResolvedGlobFile> {
    const followSymlinks = options.followSymlinks === true
    const dirChecks = followSymlinks
      ? undefined
      : safeDirs
        ? { dirs: safeDirs, retain: true }
        : { dirs: getPendingDirs(ctx, paths.cwd), retain: false }
    const file = await resolveRootedGlobFile(key, paths, followSymlinks, dirChecks)
    if (!file) throw missingKeyError(key)
    return file
  }

  async function readGlobItem(
    key: string,
    ctx: SourceContext,
    paths: ResolvedGlobPaths,
    safeDirs?: PendingDirChecks,
  ): Promise<SourceFile<string>> {
    const { path: filePath, stats } = await resolveGlobFile(key, ctx, paths, safeDirs)
    const { readFile, stat } = nodeFs ?? await loadNodeFs()
    const [bytes, info] = stats
      ? [await readFile(filePath), stats]
      : await Promise.all([readFile(filePath), stat(filePath)])
    return {
      key,
      path: normalizeSourcePath(prefix ? `${prefix}/${key}` : key),
      content: bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? new Uint8Array(bytes.buffer)
        : new Uint8Array(bytes),
      metadata: { digest: globDigest(info), mtime: info.mtimeMs },
    }
  }

  const source: FileSource<string> = {
    name: "glob",
    capabilities: globSourceCapabilities,
    async prepare(ctx: SourceContext) {
      const cache = cacheFor(ctx)
      cache.snapshot = undefined
      cache.paths = undefined
      cache.pendingDirs = undefined
      await getCachedListing(ctx)
    },
    async getKeys(ctx: SourceContext) {
      return (await getCachedListing(ctx)).listing.keys.slice()
    },
    async hasKey(key: string, ctx: SourceContext) {
      return (await getCachedListing(ctx)).listing.keySet.has(key)
    },
    async getMeta(key: string, ctx: SourceContext) {
      const paths = await assertKey(key, ctx)
      const { path, stats } = await resolveGlobFile(key, ctx, paths)
      const info = stats ?? await (nodeFs ?? await loadNodeFs()).stat(path)
      return {
        digest: globDigest(info),
      }
    },
    async getItem(key: string, ctx: SourceContext): Promise<SourceFile<string>> {
      const paths = await assertKey(key, ctx)
      return await readGlobItem(key, ctx, paths)
    },
    async getItems(ctx: SourceContext): Promise<SourceFile<string>[]> {
      const { listing, paths } = await getCachedListing(ctx)
      const safeDirs = options.followSymlinks === true ? undefined : new Map<string, Promise<boolean>>()
      return await mapWithLimit(listing.keys, globReadConcurrency, key => readGlobItem(key, ctx, paths, safeDirs))
    },
  }
  return markSourceOrigin(source, "glob")
}

function missingKeyError(key: string) {
  return sourceError(`[vitehub] glob could not find ${JSON.stringify(key)}.`)
}

function normalizePatterns(patterns: string | readonly string[] | undefined): readonly string[] {
  if (!patterns) return []
  return Array.isArray(patterns) ? patterns : [String(patterns)]
}

function normalizeGlobPattern(pattern: string): string {
  return pattern.replaceAll("\\", "/")
}

function resolveSourceRoot(ctx: SourceContext) {
  return ctx.sourceRootDir || ctx.rootDir
}

export interface ResolvedGlobPaths {
  root: string
  cwd: string
}

async function resolveGlobPaths(rootDir: string, cwd = "."): Promise<ResolvedGlobPaths> {
  const { realpath } = nodeFs ?? await loadNodeFs()
  const { isAbsolute, relative, resolve, sep } = nodePath ?? await loadNodePath()
  const resolvedRoot = await realpath(resolve(rootDir))
  if (cwd === ".") return { root: resolvedRoot, cwd: resolvedRoot }
  const normalizedCwd = isAbsolute(cwd)
    ? cwd
    : normalizeSafeSourcePath(cwd, { allowEmpty: true })
  const resolvedCwdPath = isAbsolute(normalizedCwd) ? resolve(normalizedCwd) : resolve(resolvedRoot, normalizedCwd)
  const resolvedCwd = await realpath(resolvedCwdPath).catch((error: unknown) => {
    if (Reflect.get(Object(error), "code") === "ENOENT") throw sourceErrorDiagnostics.SOURCE_GLOB_CWD_MISSING({ cwd, path: resolvedCwdPath, cause: error })
    throw error
  })
  const rel = relative(resolvedRoot, resolvedCwd)
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw sourceErrorDiagnostics.SOURCE_GLOB_CWD_OUTSIDE_ROOT({ cwd, root: resolvedRoot })
  }
  return { root: resolvedRoot, cwd: resolvedCwd }
}

interface ResolvedGlobFile {
  path: string
  stats?: Stats
}

interface AncestorDirChecks {
  dirs: PendingDirChecks
  retain: boolean
}

async function isSafeAncestorDir(
  dir: string,
  lstat: typeof import("node:fs/promises").lstat,
  dirChecks?: AncestorDirChecks,
): Promise<boolean> {
  if (!dirChecks) return !(await lstat(dir)).isSymbolicLink()
  const cached = dirChecks.dirs.get(dir)
  if (cached) return await cached
  const check = lstat(dir).then(stats => !stats.isSymbolicLink())
  dirChecks.dirs.set(dir, check)
  if (dirChecks.retain) return await check
  try {
    return await check
  }
  finally {
    dirChecks.dirs.delete(dir)
  }
}

async function resolveRootedGlobFile(
  key: string,
  paths: ResolvedGlobPaths,
  followSymlinks: boolean,
  dirChecks?: AncestorDirChecks,
): Promise<ResolvedGlobFile | undefined> {
  const { lstat, realpath } = nodeFs ?? await loadNodeFs()
  const { isAbsolute, relative, resolve, sep } = nodePath ?? await loadNodePath()
  const safeKey = normalizeSafeSourcePath(key, { allowReserved: true })
  const path = resolve(paths.cwd, safeKey)

  if (followSymlinks) {
    let target: string
    try {
      target = await realpath(path)
    }
    catch (error) {
      if (isUnavailablePathError(error)) return
      throw error
    }
    const rel = relative(paths.root, target)
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return
    return { path: target }
  }

  const parts = safeKey.split("/")
  let current = paths.cwd
  for (let index = 0; index < parts.length - 1; index++) {
    const part = parts[index]
    if (part === undefined) continue
    current = resolve(current, part)
    if (!(await isSafeAncestorDir(current, lstat, dirChecks))) return
  }
  const stats = await lstat(path)
  if (stats.isSymbolicLink()) return
  return { path, stats }
}

async function resolveRootedGlobFilePath(
  key: string,
  paths: ResolvedGlobPaths,
  followSymlinks: boolean,
): Promise<string | undefined> {
  return (await resolveRootedGlobFile(key, paths, followSymlinks))?.path
}

function isUnavailablePathError(error: unknown) {
  return error instanceof Error
    && ["ENOENT", "ELOOP"].includes(String(Reflect.get(error, "code")))
}

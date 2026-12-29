import { lstatSync, readdirSync, readFileSync } from "node:fs"
import { chmod, copyFile, cp, lstat, mkdir, readdir, stat } from "node:fs/promises"
import { dirname, isAbsolute, join, relative, sep } from "node:path"

import { Minimatch } from "minimatch"

import type { Stats } from "node:fs"

const alwaysPublishedFile = /^(?:package\.json|(?:readme|copying|licen[cs]e)(?:\..*[^~$])?)$/i
const rootExcluded = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", ".lock-wscript", "build/config.gypi"])
const excludedEntry = /^(?:node_modules|\.git|\.hg|\.svn|CVS|\.npmrc|\.npmignore|\.gitignore|\.DS_Store|npm-debug\.log|\._.*|.*\.orig|\..*\.swp)$/i

export function hasNodeModulesSegment(path: string): boolean {
  return path.split(/[\\/]/).includes("node_modules")
}

function isNestedPath(path: string): boolean {
  return Boolean(path) && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

/** Runs a filesystem read, and returns `undefined` when the path is gone. */
export async function unlessGone<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read()
  }
  catch (error) {
    // SAFETY: Node filesystem failures expose their stable error code through ErrnoException.
    const { code } = error as NodeJS.ErrnoException
    if (code === "ENOENT" || code === "ENOTDIR") return undefined
    throw error
  }
}

function readIfPresent<T>(read: () => T): T | undefined {
  try {
    return read()
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

function packageRule(entry: string) {
  const include = !entry.startsWith("!")
  const pattern = (include ? entry : entry.slice(1)).replace(/^\.\//, "/").replace(/\/$/, "") || "**"
  const matcher = new Minimatch(pattern, { dot: true, matchBase: true, nocase: true, nocomment: true, nonegate: true })
  return {
    include,
    matches: (path: string, partial = false): boolean => matcher.match(path, partial) || matcher.match(`/${path}`, partial),
  }
}

interface PublishedPackagePaths {
  files: Set<string>
  entries: Set<string>
}

/** Files selected for a linked package's publish list; `undefined` keeps the whole package. */
export function publishedPackagePaths(packageDir: string): PublishedPackagePaths | undefined {
  let manifest: unknown
  const contents = readIfPresent(() => readFileSync(join(packageDir, "package.json"), "utf8"))
  if (contents === undefined) return undefined
  try {
    manifest = JSON.parse(contents)
  }
  catch {
    return undefined
  }
  if (!manifest || typeof manifest !== "object" || !("files" in manifest) || !Array.isArray(manifest.files)) return undefined
  const rules: ReturnType<typeof packageRule>[] = []
  const required = new Set<string>()
  const requiredAncestors = new Set<string>()
  const requirePath = (entry: string): void => {
    const path = relative(packageDir, join(packageDir, entry))
    if (!isNestedPath(path)) return
    required.add(path)
    for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) requiredAncestors.add(parent)
  }
  for (const entry of manifest.files) {
    if (typeof entry !== "string" || !entry) continue
    const candidate = join(packageDir, entry)
    if (!entry.startsWith("!") && isNestedPath(relative(packageDir, candidate)) && readIfPresent(() => lstatSync(candidate))?.isFile()) requirePath(entry)
    else rules.push(packageRule(entry.endsWith("/*") ? `${entry}*` : entry))
  }
  if ("main" in manifest && typeof manifest.main === "string") requirePath(manifest.main)
  if ("browser" in manifest && typeof manifest.browser === "string") requirePath(manifest.browser)
  if ("bin" in manifest) {
    const bin = manifest.bin
    if (typeof bin === "string") requirePath(bin)
    else if (bin && typeof bin === "object") for (const file of Object.values(bin)) if (typeof file === "string") requirePath(file)
  }
  const files = new Set<string>()
  const entries = new Set<string>([""])
  const visit = (directory: string, ancestors: string[], inheritedIgnores: ((paths: string[], included: boolean) => boolean)[]): void => {
    const children = readIfPresent(() => readdirSync(join(packageDir, directory)))
    if (!children) return
    let ignores = inheritedIgnores
    if (directory) {
      const ignore = readIfPresent(() => readFileSync(join(packageDir, directory, ".npmignore"), "utf8"))
        ?? readIfPresent(() => readFileSync(join(packageDir, directory, ".gitignore"), "utf8"))
      if (ignore) {
        const localRules = ignore.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#")).map(packageRule)
        ignores = [...ignores, (paths, included) => {
          for (const rule of localRules) {
            if (paths.slice(ancestors.length).some(path => rule.matches(path.slice(directory.length + 1)))) included = !rule.include
          }
          return included
        }]
      }
    }
    for (const child of children) {
      const path = join(directory, child)
      const portablePath = path.replaceAll(sep, "/")
      if (excludedEntry.test(child) || rootExcluded.has(portablePath) || child.includes("*")) continue
      const prefixes = [...ancestors, portablePath]
      let included = false
      for (const rule of rules) if (prefixes.some(prefix => rule.matches(prefix))) included = rule.include
      const includeFile = (included && ignores.every(ignore => ignore(prefixes, true))) || required.has(path) || (!directory && alwaysPublishedFile.test(child))
      const includeDirectory = included || requiredAncestors.has(path) || rules.some(rule => rule.include && rule.matches(portablePath, true))
      if (!includeFile && !includeDirectory) continue
      const info = readIfPresent(() => lstatSync(join(packageDir, path)))
      if (info?.isDirectory() && includeDirectory) {
        visit(path, prefixes, ignores)
      }
      else if (info?.isFile() && includeFile) {
        files.add(path)
        for (let entry = path; entry !== "." && !entries.has(entry); entry = dirname(entry)) entries.add(entry)
      }
    }
  }
  visit("", [], [])
  return { files, entries }
}

/** A published file or a directory that contains one. */
export function isPublishedPackagePath(packageDir: string, publishedPaths: PublishedPackagePaths | undefined, path: string): boolean {
  return !publishedPaths || publishedPaths.entries.has(relative(packageDir, path))
}

/** Copies a filtered source tree, preserving symlinks, while tolerating disappearance entry by entry. */
export async function copyRetainedSourceTree(
  source: string,
  target: string,
  filter: (path: string, isDirectory?: boolean) => boolean,
): Promise<void> {
  const rootInfo = await unlessGone(() => lstat(source))
  if (!rootInfo || !filter(source, rootInfo.isDirectory())) return
  if (!rootInfo.isDirectory()) {
    await unlessGone(() => cp(source, target))
    return
  }
  const ensureDir = createDirEnsurer()
  const copies: Array<{ freshParent: boolean, kind: "file" | "other", source: string, target: string }> = []
  const dirChmods: Array<{ mode: number, target: string }> = []
  async function walkDir(srcDir: string, dstDir: string, knownInfo?: Stats): Promise<void> {
    const entries = await unlessGone(() => readdir(srcDir, { withFileTypes: true }))
    if (!entries) return
    const created = await mkdir(dstDir, { recursive: true })
    const freshParent = created !== undefined
    if (freshParent) {
      const info = knownInfo ?? await unlessGone(() => lstat(srcDir))
      if (info) dirChmods.push({ mode: info.mode, target: dstDir })
    }
    const subdirs: Array<{ info?: Stats, source: string, target: string }> = []
    for (const entry of entries) {
      const srcPath = join(srcDir, entry.name)
      const dstPath = join(dstDir, entry.name)
      if (entry.isDirectory()) {
        if (!filter(srcPath, true)) continue
        subdirs.push({ source: srcPath, target: dstPath })
      }
      else if (entry.isFile()) {
        if (!filter(srcPath, false)) continue
        copies.push({ freshParent, kind: "file", source: srcPath, target: dstPath })
      }
      else if (entry.isSymbolicLink()) {
        if (!filter(srcPath, false)) continue
        copies.push({ freshParent, kind: "other", source: srcPath, target: dstPath })
      }
      else {
        const info = await unlessGone(() => lstat(srcPath))
        if (!info || !filter(srcPath, info.isDirectory())) continue
        if (info.isDirectory()) subdirs.push({ info, source: srcPath, target: dstPath })
        else copies.push({ freshParent, kind: info.isFile() ? "file" : "other", source: srcPath, target: dstPath })
      }
    }
    for (const subdir of subdirs) await walkDir(subdir.source, subdir.target, subdir.info)
  }
  await walkDir(source, target, rootInfo)
  await runBounded(copies, copyConcurrency, async (task) => {
    await ensureDir(dirname(task.target))
    if (task.kind === "file" && task.freshParent) {
      await unlessGone(() => copyFile(task.source, task.target))
    }
    else {
      await unlessGone(() => cp(task.source, task.target))
    }
  })
  dirChmods.sort((left, right) => right.target.length - left.target.length)
  for (const { mode, target: dirTarget } of dirChmods) await chmod(dirTarget, mode)
}

const copyConcurrency = 16

/** Deduplicates `mkdir(..., { recursive: true })` calls per parent directory path. */
export function createDirEnsurer(): (directory: string) => Promise<void> {
  const pending = new Map<string, Promise<void>>()
  return (directory: string) => {
    let task = pending.get(directory)
    if (!task) {
      task = mkdir(directory, { recursive: true }).then(() => undefined)
      pending.set(directory, task)
    }
    return task
  }
}

/** Runs async work over `items` with at most `limit` in-flight tasks. */
export async function runBounded<T>(items: Iterable<T>, limit: number, work: (item: T) => Promise<void>): Promise<void> {
  const iterator = items[Symbol.iterator]()
  let failure: { error: unknown } | undefined
  const workers = Array.from({ length: limit }, async () => {
    while (!failure) {
      const next = iterator.next()
      if (next.done) return
      try {
        await work(next.value)
      }
      catch (error) {
        failure ??= { error }
      }
    }
  })
  await Promise.all(workers)
  if (failure) throw failure.error
}

async function copyTree(source: string, target: string): Promise<void> {
  const info: Stats | undefined = await unlessGone(() => stat(source))
  if (!info) return
  if (!info.isDirectory()) {
    await unlessGone(() => copyFile(source, target))
    return
  }
  const ensureDir = createDirEnsurer()
  const filesToCopy: Array<{ source: string, target: string }> = []
  async function walk(srcDir: string, dstDir: string): Promise<void> {
    const entries = await unlessGone(() => readdir(srcDir, { withFileTypes: true }))
    if (!entries) return
    await ensureDir(dstDir)
    for (const entry of entries) {
      if (entry.name === "node_modules") continue
      const srcPath = join(srcDir, entry.name)
      const dstPath = join(dstDir, entry.name)
      if (entry.isDirectory()) {
        await walk(srcPath, dstPath)
      }
      else if (entry.isFile()) {
        filesToCopy.push({ source: srcPath, target: dstPath })
      }
      else if (entry.isSymbolicLink()) {
        const linked = await unlessGone(() => stat(srcPath))
        if (!linked) continue
        if (linked.isDirectory()) await walk(srcPath, dstPath)
        else filesToCopy.push({ source: srcPath, target: dstPath })
      }
    }
  }
  await walk(source, target)
  await runBounded(filesToCopy, copyConcurrency, ({ source: src, target: dst }) => unlessGone(() => copyFile(src, dst)).then(() => undefined))
}

/**
 * Copies one runtime package into deployment output, without its `node_modules`.
 *
 * An installed package only holds its published files. A linked workspace package, such as a `link:` or `workspace:`
 * dependency, is a whole source folder with tests and fixtures, so only the files that `npm publish` would ship are
 * copied. A path that disappears during the copy, such as a temporary test folder that another process removes, is
 * skipped instead of failing the build.
 */
export async function copyRuntimePackageFiles(packageDir: string, targetDir: string): Promise<void> {
  const paths = hasNodeModulesSegment(packageDir) ? undefined : publishedPackagePaths(packageDir)
  if (!paths) {
    await copyTree(packageDir, targetDir)
    return
  }
  const ensureDir = createDirEnsurer()
  await ensureDir(targetDir)
  await runBounded(paths.files, copyConcurrency, async (path) => {
    const target = join(targetDir, path)
    await ensureDir(dirname(target))
    await unlessGone(() => copyFile(join(packageDir, path), target))
  })
}

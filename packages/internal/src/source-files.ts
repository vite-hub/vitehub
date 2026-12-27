/**
 * One process-wide view of the application source files that discovery reads. Every primitive walks the same server
 * folders and reads the same Definition files, often many times while the dev server starts. This module walks a
 * folder and reads a file once, and checks a cheap `stat` before it gives back a stored result.
 *
 * A stored result is trusted only while the `stat` of the folder or file does not change, and only when its last
 * change is older than `racyWindowMs` from when the result was stored. A newer change can share its timestamp with a
 * later write, so such a result is read again (as Git does for its index).
 */
import type { BigIntStats, Dirent } from "node:fs"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"

import { resolve } from "pathe"

const ignoredDirs = new Set(["node_modules", "dist", ".output", ".nuxt", ".vercel", ".git", ".vitehub"])
const racyWindowNs = 2_000_000_000n

interface SourceFileEntry {
  readonly hidden: boolean
  readonly name: string
  readonly path: string
}

interface DirEntry {
  readonly files: readonly SourceFileEntry[] | undefined
  readonly hasGit: boolean | undefined
  readonly signature: string
  readonly subdirs: readonly string[]
  readonly trusted: boolean
}

interface UnsettledDir {
  readonly dir: string
  readonly nested: boolean
  readonly subdirs: readonly string[]
}

interface TreeEntry {
  readonly directories: ReadonlyMap<string, string>
  readonly settledFiles: readonly SourceFileEntry[]
  readonly unsettled: readonly UnsettledDir[]
}

interface TextEntry {
  readonly signature: string
  readonly text: string
  readonly trusted: boolean
}

interface DerivedEntry {
  readonly source: string
  readonly value: unknown
}

interface SourceFilesStore {
  readonly derived: Map<string, readonly DerivedEntry[]>
  readonly dirs: Map<string, DirEntry>
  readonly texts: Map<string, TextEntry>
  readonly trees: Map<string, TreeEntry>
}

const storeKey = Symbol.for("vite-hub.source-files.v3")

function store(): SourceFilesStore {
  const existing: unknown = Reflect.get(globalThis, storeKey)
  if (isStore(existing)) return existing
  const created: SourceFilesStore = { derived: new Map(), dirs: new Map(), texts: new Map(), trees: new Map() }
  Reflect.set(globalThis, storeKey, created)
  return created
}

function isStore(value: unknown): value is SourceFilesStore {
  return typeof value === "object" && value !== null && "texts" in value && "trees" in value && "dirs" in value && "derived" in value
}

export function fileErrorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined
}

function statOrMissing(path: string): BigIntStats | undefined {
  try {
    return statSync(path, { bigint: true })
  }
  catch (error) {
    const code = fileErrorCode(error)
    if (code === "ENOENT" || code === "ENOTDIR") return
    throw error
  }
}

function signature(stats: BigIntStats): string {
  return `${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`
}

function isSettled(stats: BigIntStats): boolean {
  const changed = stats.mtimeNs > stats.ctimeNs ? stats.mtimeNs : stats.ctimeNs
  return BigInt(Date.now()) * 1_000_000n - changed > racyWindowNs
}

function readDirEntries(root: string): Dirent[] {
  try {
    return readdirSync(root, { withFileTypes: true })
  }
  catch (error) {
    if (fileErrorCode(error) === "ENOENT") return []
    throw error
  }
}

function comparePaths(left: SourceFileEntry, right: SourceFileEntry): number {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0
}

function mergeSortedFiles(left: readonly SourceFileEntry[], right: readonly SourceFileEntry[]): SourceFileEntry[] {
  if (left.length === 0) return [...right]
  if (right.length === 0) return [...left]
  const merged: SourceFileEntry[] = []
  let leftIndex = 0
  let rightIndex = 0
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftItem = left[leftIndex]!
    const rightItem = right[rightIndex]!
    if (leftItem.path <= rightItem.path) {
      merged.push(leftItem)
      leftIndex++
    }
    else {
      merged.push(rightItem)
      rightIndex++
    }
  }
  while (leftIndex < left.length) merged.push(left[leftIndex++]!)
  while (rightIndex < right.length) merged.push(right[rightIndex++]!)
  return merged
}

function walkTree(
  root: string,
  dirs: Map<string, DirEntry>,
  settledDirs: Map<string, string>,
  settledFiles: SourceFileEntry[],
  unsettled: UnsettledDir[],
  unsettledFiles: SourceFileEntry[],
  nested = false,
): boolean {
  const before = statOrMissing(root)
  if (!before) {
    dirs.delete(root)
    return false
  }
  const currentSignature = signature(before)
  const cached = dirs.get(root)
  if (
    cached
    && cached.trusted
    && cached.signature === currentSignature
    && (!nested || cached.hasGit !== undefined)
    && (nested || cached.files !== undefined)
  ) {
    settledDirs.set(root, currentSignature)
    if (nested && cached.hasGit) return true
    if (cached.files) for (const file of cached.files) settledFiles.push(file)
    for (const subdir of cached.subdirs) {
      walkTree(subdir, dirs, settledDirs, settledFiles, unsettled, unsettledFiles, true)
    }
    return true
  }

  const dirTrusted = isSettled(before)
  const hasGit = nested ? existsSync(resolve(root, ".git")) : undefined
  if (hasGit) {
    if (dirTrusted) {
      settledDirs.set(root, currentSignature)
      dirs.set(root, { files: undefined, hasGit: true, signature: currentSignature, subdirs: [], trusted: true })
    }
    else {
      if (cached) dirs.delete(root)
      unsettled.push({ dir: root, nested: true, subdirs: [] })
    }
    return true
  }

  const subdirs: string[] = []
  const dirFiles: SourceFileEntry[] = []
  for (const entry of readDirEntries(root)) {
    const path = resolve(root, entry.name)
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      if (entry.name.startsWith(".") || ignoredDirs.has(entry.name)) continue
      subdirs.push(path)
      continue
    }
    if (entry.isFile()) dirFiles.push({ hidden: entry.name.startsWith("."), name: entry.name, path })
  }

  if (dirTrusted) {
    settledDirs.set(root, currentSignature)
    dirs.set(root, { files: dirFiles, hasGit, signature: currentSignature, subdirs, trusted: true })
    for (const file of dirFiles) settledFiles.push(file)
  }
  else {
    if (cached) dirs.delete(root)
    subdirs.sort()
    unsettled.push({ dir: root, nested, subdirs })
    for (const file of dirFiles) unsettledFiles.push(file)
  }

  for (const subdir of subdirs) {
    walkTree(subdir, dirs, settledDirs, settledFiles, unsettled, unsettledFiles, true)
  }
  return true
}

function isCurrent(tree: TreeEntry): boolean {
  for (const [directory, stored] of tree.directories) {
    const stats = statOrMissing(directory)
    if (!stats || signature(stats) !== stored) return false
  }
  return true
}

function scanUnsettledDirs(unsettled: readonly UnsettledDir[]): { files: SourceFileEntry[], rebuild: boolean } {
  const files: SourceFileEntry[] = []
  for (const item of unsettled) {
    const stats = statOrMissing(item.dir)
    if (!stats || isSettled(stats)) return { files, rebuild: true }
    if (item.nested && existsSync(resolve(item.dir, ".git"))) return { files, rebuild: true }
    const subdirs: string[] = []
    for (const entry of readDirEntries(item.dir)) {
      const path = resolve(item.dir, entry.name)
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        if (entry.name.startsWith(".") || ignoredDirs.has(entry.name)) continue
        subdirs.push(path)
        continue
      }
      if (entry.isFile()) files.push({ hidden: entry.name.startsWith("."), name: entry.name, path })
    }
    subdirs.sort()
    if (subdirs.length !== item.subdirs.length || subdirs.some((subdir, index) => subdir !== item.subdirs[index])) {
      return { files, rebuild: true }
    }
  }
  files.sort(comparePaths)
  return { files, rebuild: false }
}

function sourceTreeFiles(root: string): readonly SourceFileEntry[] {
  const { dirs, trees } = store()
  const cached = trees.get(root)
  if (cached && isCurrent(cached)) {
    if (cached.unsettled.length === 0) return cached.settledFiles
    const refreshed = scanUnsettledDirs(cached.unsettled)
    if (!refreshed.rebuild) return mergeSortedFiles(cached.settledFiles, refreshed.files)
  }
  const directories = new Map<string, string>()
  const settledFiles: SourceFileEntry[] = []
  const unsettled: UnsettledDir[] = []
  const unsettledFiles: SourceFileEntry[] = []
  const exists = walkTree(root, dirs, directories, settledFiles, unsettled, unsettledFiles)
  if (!exists) {
    trees.delete(root)
    return []
  }
  settledFiles.sort(comparePaths)
  trees.set(root, { directories, settledFiles, unsettled })
  if (unsettledFiles.length === 0) return settledFiles
  unsettledFiles.sort(comparePaths)
  return mergeSortedFiles(settledFiles, unsettledFiles)
}

/**
 * The files below `root` whose name matches `predicate`, sorted by path. The walk skips hidden folders, Git
 * repositories, and build output folders such as `node_modules`, `dist`, and `.vitehub`. Hidden files need
 * `includeHidden`. Symbolic links are skipped.
 */
export function listSourceTreeFiles(root: string, predicate: (name: string) => boolean, options: { includeHidden?: boolean } = {}): string[] {
  const files: string[] = []
  for (const file of sourceTreeFiles(resolve(root))) {
    if (file.hidden && !options.includeHidden) continue
    if (predicate(file.name)) files.push(file.path)
  }
  return files
}

/** The UTF-8 text of a source file. A file that did not change since the last read is not read again. */
export function readSourceText(file: string): string {
  const texts = store().texts
  const path = texts.has(file) ? file : resolve(file)
  const stats = statOrMissing(path)
  if (!stats) return readFileSync(path, "utf8")
  const current = signature(stats)
  const cached = texts.get(path)
  if (cached?.trusted && cached.signature === current) return cached.text
  const read = readFileSync(path, "utf8")
  const text = cached?.text === read ? cached.text : read
  texts.set(path, { signature: current, text, trusted: isSettled(stats) })
  return text
}

/**
 * A value that `compute` derives from the text of a source file, such as its syntax tree. The value is computed again
 * only when the text changes. `kind` separates the values of different callers for one file. The last two texts of a
 * file are kept, because some callers read both the file and its transformed code.
 */
export function deriveFromSource<T>(kind: string, file: string, source: string, compute: () => T): T {
  const derived = store().derived
  const key = `${kind}\0${file}`
  const entries = derived.get(key) ?? []
  const cached = entries.find(entry => entry.source === source)
  // SAFETY: `kind` names one `compute` result type, so a stored value for this key was produced by the same caller.
  if (cached) return cached.value as T
  const value = compute()
  derived.set(key, [{ source, value }, ...entries.slice(0, 1)])
  return value
}

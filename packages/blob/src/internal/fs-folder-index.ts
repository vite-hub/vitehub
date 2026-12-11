import { createHash } from "node:crypto"
import { lstat, mkdir, rm } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { types } from "node:util"

import { blobErrorDiagnostics } from "../error-diagnostics.ts"

export interface FolderIndexOps {
  assertNoSymlinkPath: (root: string, path: string) => Promise<unknown>
  isReadOnly: (error: unknown) => boolean
  onWriteError: (error: unknown) => void
  readSidecarFile: (root: string, path: string) => Promise<string | undefined>
  writeAtomic: (root: string, path: string, content: string) => Promise<string>
}

export interface FolderPresenceOps extends FolderIndexOps {
  findFirstBlob: (dir: string, dirKey: string) => Promise<string | undefined>
  hasFolderObject: (key: string) => Promise<boolean>
}

const folderWitnessCaches = new Map<string, Map<string, string>>()

function cacheFor(root: string): Map<string, string> {
  let cache = folderWitnessCaches.get(root)
  if (!cache) {
    cache = new Map()
    folderWitnessCaches.set(root, cache)
  }
  return cache
}

export function clearFolderWitnessCache(root: string): void {
  folderWitnessCaches.delete(root)
}

export function ancestorFolders(pathname: string): string[] {
  const parts = pathname.split("/")
  if (parts.length <= 1) return []
  const folders: string[] = []
  let prefix = ""
  for (let index = 0; index < parts.length - 1; index++) {
    prefix += `${parts[index]}/`
    folders.push(prefix)
  }
  return folders
}

export function folderWitnessPath(root: string, folderKey: string): string {
  const hash = createHash("sha256").update(folderKey).digest("hex")
  return resolve(root, ".vitehub", "blob-folders", hash.slice(0, 2), hash)
}

function isErrno(error: unknown, code: string): boolean {
  return types.isNativeError(error) && "code" in error && error.code === code
}

function isUnsafePathError(error: unknown): boolean {
  return isErrno(error, "BLOB_FS_PATH_UNSAFE")
}

async function writeWitnessFile(root: string, folderKey: string, witness: string, ops: FolderIndexOps): Promise<void> {
  const target = folderWitnessPath(root, folderKey)
  await ops.assertNoSymlinkPath(root, target)
  await mkdir(dirname(target), { recursive: true })
  await ops.writeAtomic(root, target, witness)
}

async function isValidWitness(
  parentDir: string,
  parentKey: string,
  folderKey: string,
  witness: string,
  hasFolderObject: (key: string) => Promise<boolean>,
): Promise<boolean> {
  if (!witness.startsWith(folderKey) || witness.length <= folderKey.length) return false
  const relativeWitness = witness.slice(parentKey.length)
  const parts = relativeWitness.split("/")
  if (parts.length === 0) return false
  for (const part of parts) {
    if (!part || part === "." || part === "..") return false
  }
  if (parentKey === "" && parts[0]?.toLowerCase() === ".vitehub") return false
  let current = parentDir
  for (let index = 0; index < parts.length; index++) {
    current = resolve(current, parts[index]!)
    let stats
    try {
      stats = await lstat(current, { bigint: true })
    }
    catch (error) {
      if (isErrno(error, "ENOENT") || isErrno(error, "ENOTDIR")) return false
      throw error
    }
    if (stats.isSymbolicLink()) {
      throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob pathname crosses a symbolic link: ${current}` })
    }
    if (index < parts.length - 1) {
      if (!stats.isDirectory()) return false
      continue
    }
    if (stats.isFile()) {
      if (stats.nlink > 1n) {
        throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob pathname crosses a hard link: ${current}` })
      }
      return true
    }
    if (stats.isDirectory()) return await hasFolderObject(witness)
    return false
  }
  return false
}

export async function recordFolderWitnesses(root: string, pathname: string, ops: FolderIndexOps): Promise<void> {
  const folders = ancestorFolders(pathname)
  if (folders.length === 0) return
  const cache = cacheFor(root)
  for (const folder of folders) {
    if (cache.has(folder)) continue
    try {
      await writeWitnessFile(root, folder, pathname, ops)
      cache.set(folder, pathname)
    }
    catch (error) {
      if (isUnsafePathError(error)) throw error
      if (!ops.isReadOnly(error)) ops.onWriteError(error)
    }
  }
}

export async function invalidateFolderWitnesses(root: string, pathname: string, ops: FolderIndexOps): Promise<void> {
  const folders = ancestorFolders(pathname)
  if (folders.length === 0) return
  const cache = cacheFor(root)
  for (const folder of folders) {
    const cached = cache.get(folder)
    if (cached !== undefined && cached !== pathname) continue
    const target = folderWitnessPath(root, folder)
    if (cached === pathname) {
      cache.delete(folder)
      await rm(target, { force: true }).catch(() => {})
      continue
    }
    const current = await ops.readSidecarFile(root, target).catch((error: unknown) => {
      if (isUnsafePathError(error)) throw error
      return undefined
    })
    if (current === pathname) {
      await rm(target, { force: true }).catch(() => {})
    }
    else if (current !== undefined) {
      cache.set(folder, current)
    }
  }
}

export function createFolderPresenceCheck(root: string, ops: FolderPresenceOps) {
  let rootChecked: Promise<unknown> | undefined
  const checkFoldersRoot = () => rootChecked ??= ops.assertNoSymlinkPath(root, resolve(root, ".vitehub", "blob-folders"))

  return async (parentDir: string, parentKey: string, folderPath: string, folderKey: string): Promise<boolean> => {
    const cache = cacheFor(root)
    const cached = cache.get(folderKey)
    if (cached !== undefined) {
      if (await isValidWitness(parentDir, parentKey, folderKey, cached, ops.hasFolderObject)) return true
      cache.delete(folderKey)
    }

    const target = folderWitnessPath(root, folderKey)
    let stored: string | undefined
    try {
      await checkFoldersRoot()
      await ops.assertNoSymlinkPath(root, dirname(target))
      stored = await ops.readSidecarFile(root, target)
    }
    catch (error) {
      if (!ops.isReadOnly(error)) throw error
    }
    if (stored !== undefined && stored !== cached) {
      if (await isValidWitness(parentDir, parentKey, folderKey, stored, ops.hasFolderObject)) {
        cache.set(folderKey, stored)
        return true
      }
    }

    const found = await ops.findFirstBlob(folderPath, folderKey)
    if (found !== undefined) {
      cache.set(folderKey, found)
      try {
        await writeWitnessFile(root, folderKey, found, ops)
      }
      catch (error) {
        if (isUnsafePathError(error)) throw error
        if (!ops.isReadOnly(error)) ops.onWriteError(error)
      }
      return true
    }

    if (stored !== undefined) {
      await rm(target, { force: true }).catch(() => {})
    }
    return false
  }
}

export interface WalkChild {
  directory: boolean
  folderObject: boolean
  key: string
  name: string
}

const foldedBatchSize = 16

export async function collectFoldedFolderBatch(
  dir: string,
  children: readonly WalkChild[],
  startIndex: number,
  prefix: string,
  after: string,
  hasFolderObject: (key: string) => Promise<boolean>,
): Promise<{ batch: Array<{ key: string, path: string }>, nextIndex: number }> {
  const first = children[startIndex]!
  const batch: Array<{ key: string, path: string }> = [{ key: first.key, path: resolve(dir, first.name) }]
  let next = startIndex + 1
  while (next < children.length && batch.length < foldedBatchSize) {
    const candidate = children[next]!
    if (!candidate.directory) {
      if (candidate.key.startsWith(prefix) && candidate.key > after) {
        if (!candidate.folderObject || await hasFolderObject(candidate.key)) break
      }
      next++
      continue
    }
    const candidateBelow = candidate.key.length > prefix.length && candidate.key.startsWith(prefix)
    if (!candidateBelow && !prefix.startsWith(candidate.key)) {
      next++
      continue
    }
    if (candidate.key < after && !after.startsWith(candidate.key)) {
      next++
      continue
    }
    if (!candidateBelow) break
    batch.push({ key: candidate.key, path: resolve(dir, candidate.name) })
    next++
  }
  return { batch, nextIndex: next - 1 }
}

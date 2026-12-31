import type { BigIntStats } from "node:fs"
import { createHash } from "node:crypto"
import { lstat, stat } from "node:fs/promises"
import { relative, resolve, sep } from "node:path"
import { types } from "node:util"

import { blobErrorDiagnostics } from "../error-diagnostics.ts"
import { fileVersion } from "./fs-read.ts"

export type VerifiedDirs = Map<string, Promise<boolean>>

export function hasCode(error: unknown, code: string): boolean {
  return types.isNativeError(error) && "code" in error && error.code === code
}

export function isNotFound(error: unknown): boolean {
  return hasCode(error, "ENOENT")
}

export function isDirectoryError(error: unknown): boolean {
  return hasCode(error, "ENOTDIR")
}

export function isReadOnly(error: unknown): boolean {
  return hasCode(error, "EACCES") || hasCode(error, "EPERM") || hasCode(error, "EROFS")
}

export function ignoreNotFound(error: unknown): undefined {
  if (isNotFound(error)) return
  throw error
}

export function encodeMetaKey(pathname: string): string {
  const encoded = Buffer.from(pathname).toString("base64url")
  return encoded.length <= 250 ? encoded : `sha256.${createHash("sha256").update(pathname).digest("hex")}`
}

function isInside(root: string, path: string): boolean {
  const resolvedRoot = root.endsWith(sep) ? root : `${root}${sep}`
  return path === root || path.startsWith(resolvedRoot)
}

export function resolveBlobPath(root: string, pathname: string): string {
  const path = resolve(root, pathname)
  if (!isInside(root, path)) {
    throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob pathname escapes the configured base: ${pathname}` })
  }
  const relativePath = relative(root, path)
  const normalizedRelativePath = relativePath.toLowerCase()
  if (normalizedRelativePath === ".vitehub" || normalizedRelativePath.startsWith(`.vitehub${sep}`)) {
    throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob pathname uses a reserved internal path: ${pathname}` })
  }
  return path
}

export function normalizedPathname(root: string, pathname: string): string {
  return relative(root, resolveBlobPath(root, pathname)).split(sep).join("/")
}

export function folderObjectPath(root: string, pathname: string): string {
  return resolve(root, ".vitehub", "blob-folder-objects", encodeMetaKey(normalizedPathname(root, pathname)))
}

async function checkPathEntry(current: string, path: string): Promise<BigIntStats | undefined> {
  try {
    const stats = await lstat(current, { bigint: true })
    if (stats.isSymbolicLink()) {
      throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob pathname crosses a symbolic link: ${path}` })
    }
    if (stats.isFile() && stats.nlink > 1n) {
      throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob pathname crosses a hard link: ${path}` })
    }
    return stats
  }
  catch (error) {
    if (isNotFound(error) || isDirectoryError(error)) return
    throw error
  }
}

async function verifyIntermediateDir(current: string, path: string, verifiedDirs: VerifiedDirs): Promise<boolean> {
  let pending = verifiedDirs.get(current)
  if (!pending) {
    pending = checkPathEntry(current, path).then(stats => Boolean(stats?.isDirectory()))
    verifiedDirs.set(current, pending)
    pending.then(
      (verified) => {
        if (!verified && verifiedDirs.get(current) === pending) verifiedDirs.delete(current)
      },
      () => {
        if (verifiedDirs.get(current) === pending) verifiedDirs.delete(current)
      },
    )
  }
  return await pending
}

export async function assertNoSymlinkPath(root: string, path: string, verifiedDirs?: VerifiedDirs): Promise<BigIntStats | undefined> {
  let current = root
  let stats: BigIntStats | undefined
  const relativePath = relative(root, path)
  const components = ["", ...relativePath.split(sep).filter(Boolean)]
  for (let index = 0; index < components.length; index++) {
    current = resolve(current, components[index]!)
    if (verifiedDirs && index < components.length - 1) {
      if (!await verifyIntermediateDir(current, path, verifiedDirs)) return
      continue
    }
    stats = await checkPathEntry(current, path)
    if (!stats) return
  }
  return stats
}

export async function statFile(root: string, path: string, verifiedDirs?: VerifiedDirs): Promise<BigIntStats> {
  const checked = await assertNoSymlinkPath(root, path, verifiedDirs)
  return checked?.isFile() ? checked : await stat(path, { bigint: true })
}

export async function resolvePayload(
  root: string,
  pathname: string,
  options?: { folderObject?: boolean, verifiedDirs?: VerifiedDirs },
): Promise<{ path: string, stats: BigIntStats } | null> {
  const verifiedDirs = options?.verifiedDirs
  const readFolderObject = async () => {
    const folderObject = folderObjectPath(root, pathname)
    try {
      const folderStats = await statFile(root, folderObject, verifiedDirs)
      return folderStats.isFile() ? { path: folderObject, stats: folderStats } : null
    }
    catch (error) {
      if (isNotFound(error)) return null
      throw error
    }
  }
  if (options?.folderObject) {
    const resolved = await readFolderObject()
    if (resolved) return resolved
  }
  const path = resolveBlobPath(root, pathname)
  let stats: BigIntStats | undefined
  try {
    stats = await statFile(root, path, verifiedDirs)
  }
  catch (error) {
    if (isDirectoryError(error)) return null
    if (!isNotFound(error)) throw error
  }
  if (stats?.isFile()) return { path, stats }
  return options?.folderObject ? null : await readFolderObject()
}

export async function currentVersion(path: string): Promise<string | undefined> {
  const stats = await stat(path, { bigint: true }).catch(ignoreNotFound)
  return stats && fileVersion(stats)
}

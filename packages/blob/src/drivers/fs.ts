import type { BigIntStats, Dirent } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { constants } from "node:fs"
import { copyFile, lstat, mkdir, open, opendir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, relative, resolve, sep } from "node:path"
import { number, object, optional, parse, record, safeParse, string } from "valibot"

import { logFailure } from "@vite-hub/internal/runtime/request-log"

import type { BlobDriverAdapter, BlobDriverMultipartUpload, BlobDriverStreamOptions, BlobListOptions, BlobListResult, BlobMultipartOptions, BlobObject, BlobPutBody, BlobPutOptions, ResolvedFsBlobStoreConfig } from "../types.ts"
import { fsCapabilities } from "../capabilities.ts"
import { blobErrorDiagnostics, blobErrors } from "../error-diagnostics.ts"
import { fileVersion, readBoundedPayload, sha256File, streamPayload } from "../internal/fs-read.ts"
import { bareETag } from "../internal/etag.ts"
import { collectFoldedFolderBatch, createFolderPresenceCheck, invalidateFolderWitnesses, recordFolderWitnesses } from "../internal/fs-folder-index.ts"
import isBlob from "../internal/is-blob.ts"
import { orderedMultipartParts } from "../internal/multipart-parts.ts"
import { signFsRequest } from "../internal/fs-sign.ts"

interface FsMultipartState {
  cacheControl?: string
  contentType?: string
  customMetadata?: Record<string, string>
  pathname: string
}

const loggedFsFailures = new Set<string>()

function logFsFailure(op: string, message: string, error: unknown, fallback: () => void): void {
  if (loggedFsFailures.has(op)) return
  loggedFsFailures.add(op)
  logFailure({ field: "blob", fields: { op, driver: "fs" }, message, error }, fallback)
}

const uploadIdPattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/

function resolveMultipartDir(root: string, uploadId: string) {
  if (!uploadIdPattern.test(uploadId)) {
    throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: `Unknown multipart upload: ${uploadId}` })
  }
  return resolve(root, ".vitehub", "multipart", uploadId)
}

function partEtag(bytes: Uint8Array) {
  return `"${createHash("sha1").update(bytes).digest("hex")}"`
}

interface FsBlobMetadata {
  cacheControl?: string
  contentType?: string
  customMetadata?: Record<string, string>
}

const fsBlobMetadataSchema = object({
  cacheControl: optional(string()),
  contentType: optional(string()),
  customMetadata: optional(record(string(), string())),
})

const fsBlobGenerationSchema = object({
  ...fsBlobMetadataSchema.entries,
  contentHash: optional(string()),
  mtimeNs: optional(string()),
  size: optional(number()),
})

const fsBlobHashSchema = object({ contentHash: string(), fileVersion: string() })

const fsMultipartStateSchema = object({
  ...fsBlobMetadataSchema.entries,
  pathname: string(),
})

interface FsBlobEntry {
  contentHash: string
  meta: FsBlobMetadata
  path: string
  size: number
  uploadedAt: Date
}

const cursorPrefix = "after:"

function encodeCursor(after: string) {
  return Buffer.from(`${cursorPrefix}${after}`).toString("base64url")
}

function decodeCursor(cursor: string | null | undefined) {
  if (cursor === undefined || cursor === null) return ""
  if (!/^[A-Za-z0-9_-]*$/.test(cursor) || cursor.length % 4 === 1) throw blobErrors.BLOB_INVALID_CURSOR()
  const decodedBytes = Buffer.from(cursor, "base64url")
  const decoded = decodedBytes.toString("utf8")
  if (decodedBytes.toString("base64url") !== cursor || !Buffer.from(decoded).equals(decodedBytes) || !decoded.startsWith(cursorPrefix)) throw blobErrors.BLOB_INVALID_CURSOR()
  return decoded.slice(cursorPrefix.length)
}

function compareKeys(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}

function encodeMetaKey(pathname: string) {
  const encoded = Buffer.from(pathname).toString("base64url")
  return encoded.length <= 250 ? encoded : `sha256.${createHash("sha256").update(pathname).digest("hex")}`
}

function isInside(root: string, path: string) {
  const resolvedRoot = root.endsWith(sep) ? root : `${root}${sep}`
  return path === root || path.startsWith(resolvedRoot)
}

function resolveRoot(options: ResolvedFsBlobStoreConfig) {
  return resolve(options.base)
}

function resolveBlobPath(root: string, pathname: string) {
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

async function assertNoSymlinkPath(root: string, path: string): Promise<BigIntStats | undefined> {
  let current = root
  let stats: BigIntStats | undefined
  const relativePath = relative(root, path)
  for (const component of ["", ...relativePath.split(sep).filter(Boolean)]) {
    current = resolve(current, component)
    try {
      stats = await lstat(current, { bigint: true })
      if (stats.isSymbolicLink()) {
        throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob pathname crosses a symbolic link: ${path}` })
      }
      if (stats.isFile() && stats.nlink > 1n) {
        throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob pathname crosses a hard link: ${path}` })
      }
    }
    catch (error) {
      if (isNotFound(error) || isDirectoryError(error)) return
      throw error
    }
  }
  return stats
}

async function statFile(root: string, path: string): Promise<BigIntStats> {
  const checked = await assertNoSymlinkPath(root, path)
  return checked?.isFile() ? checked : await stat(path, { bigint: true })
}

function normalizedPathname(root: string, pathname: string) {
  return relative(root, resolveBlobPath(root, pathname)).split(sep).join("/")
}

function folderObjectPath(root: string, pathname: string) {
  return resolve(root, ".vitehub", "blob-folder-objects", encodeMetaKey(normalizedPathname(root, pathname)))
}

async function resolvePayload(root: string, pathname: string): Promise<{ path: string, stats: BigIntStats } | null> {
  const path = resolveBlobPath(root, pathname)
  let stats: BigIntStats | undefined
  try {
    stats = await statFile(root, path)
  }
  catch (error) {
    if (isDirectoryError(error)) return null
    if (!isNotFound(error)) throw error
  }
  if (stats?.isFile()) return { path, stats }
  const folderObject = folderObjectPath(root, pathname)
  try {
    const folderStats = await statFile(root, folderObject)
    return folderStats.isFile() ? { path: folderObject, stats: folderStats } : null
  }
  catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

function ignoreNotFound(error: unknown): undefined {
  if (isNotFound(error)) return
  throw error
}

async function currentVersion(path: string): Promise<string | undefined> {
  const stats = await stat(path, { bigint: true }).catch(ignoreNotFound)
  return stats && fileVersion(stats)
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code
}

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
}

function isDirectoryError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOTDIR"
}

async function bodyToBytes(body: BlobPutBody) {
  return new Uint8Array(await new Response(body as any).arrayBuffer())
}

function sidecarFolderOf(root: string, hash: string) {
  return resolve(root, ".vitehub", "blob-meta", hash.slice(0, 2), hash)
}

function pathnameHash(root: string, pathname: string) {
  return createHash("sha256").update(normalizedPathname(root, pathname)).digest("hex")
}

function sidecarFolder(root: string, pathname: string) {
  return sidecarFolderOf(root, pathnameHash(root, pathname))
}

function generationName(stats: BigIntStats) {
  return `generation-${stats.dev}-${stats.ino}-${stats.birthtimeNs}.json`
}

interface Sidecars {
  folder: string
  hash: string
  oldLayout: boolean
  pathname: string
  root: string
}

async function openSidecars(root: string, pathname: string): Promise<Sidecars> {
  const oldLayout = await migrateSidecarsOnce(root)
  const hash = pathnameHash(root, pathname)
  const folder = sidecarFolderOf(root, hash)
  await assertNoSymlinkPath(root, folder)
  if (oldLayout) await assertNoSymlinkPath(root, resolve(root, ".vitehub", "blob-hashes"))
  return { folder, hash, oldLayout, pathname: normalizedPathname(root, pathname), root }
}

function oldSidecarPath(sidecars: Sidecars, name: string) {
  const { hash, pathname, root } = sidecars
  if (name === "hash.json") return resolve(root, ".vitehub", "blob-hashes", `${encodeMetaKey(pathname)}.json`)
  if (name === "meta.json") return resolve(root, ".vitehub", "blob-meta", `${encodeMetaKey(pathname)}.json`)
  return resolve(root, ".vitehub", "blob-meta", `generation-${hash}-${name.slice("generation-".length)}`)
}

const noFollow = constants.O_NOFOLLOW ?? 0

async function readSidecarFile(root: string, path: string): Promise<string | undefined> {
  try {
    if (!noFollow) await assertNoSymlinkPath(root, path)
    const file = await open(path, constants.O_RDONLY | noFollow)
    try {
      const stats = await file.stat()
      if (stats.isFile() && stats.nlink > 1) {
        throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob metadata crosses a hard link: ${path}` })
      }
      return await file.readFile("utf8")
    }
    finally {
      await file.close()
    }
  }
  catch (error) {
    if (isNotFound(error) || hasCode(error, "EISDIR")) return
    if (hasCode(error, "ELOOP")) throw blobErrorDiagnostics.BLOB_FS_PATH_UNSAFE({ message: `Blob metadata crosses a symbolic link: ${path}` })
    throw error
  }
}

async function readSidecar(sidecars: Sidecars, name: string): Promise<string | undefined> {
  const text = await readSidecarFile(sidecars.root, resolve(sidecars.folder, name))
  return text === undefined && sidecars.oldLayout ? await readSidecarFile(sidecars.root, oldSidecarPath(sidecars, name)) : text
}

async function generationFiles(directory: string, prefix: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => {
    if (isNotFound(error)) return []
    throw error
  })
  return entries.flatMap(entry => entry.isFile() && entry.name.startsWith(prefix) && entry.name.endsWith(".json") ? [resolve(directory, entry.name)] : [])
}

async function generationSidecars(sidecars: Sidecars): Promise<string[]> {
  const files = await generationFiles(sidecars.folder, "generation-")
  if (!sidecars.oldLayout) return files
  return [...files, ...await generationFiles(resolve(sidecars.root, ".vitehub", "blob-meta"), `generation-${sidecars.hash}-`)]
}

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex")
}

function metadataKey(metadata: FsBlobMetadata) {
  const custom = Object.entries(metadata.customMetadata || {}).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
  return JSON.stringify([metadata.cacheControl ?? null, metadata.contentType ?? null, custom])
}

function singleMetadata(candidates: FsBlobMetadata[]): FsBlobMetadata | undefined {
  const [first] = candidates
  if (!first || candidates.some(candidate => metadataKey(candidate) !== metadataKey(first))) return
  return { cacheControl: first.cacheControl, contentType: first.contentType, customMetadata: first.customMetadata }
}

async function readCopiedMetadata(root: string, path: string, stats: BigIntStats, contentHash: () => Promise<string>, sidecars: Sidecars): Promise<FsBlobMetadata | undefined> {
  const candidates = (await Promise.all((await generationSidecars(sidecars)).map(async (file) => {
    const text = await readSidecarFile(root, file)
    if (text === undefined) return
    try {
      const result = safeParse(fsBlobGenerationSchema, JSON.parse(text))
      return result.success ? result.output : undefined
    }
    catch (error) {
      if (error instanceof SyntaxError) return
      throw error
    }
  }))).filter(candidate => candidate?.contentHash !== undefined && candidate.size === Number(stats.size))
  if (candidates.length === 0) return
  const hash = await contentHash()
  const mtimeNs = String(stats.mtimeNs)
  const matches = candidates.flatMap(candidate => candidate?.contentHash === hash ? [candidate] : [])
  const metadata = singleMetadata(matches) ?? singleMetadata(matches.filter(candidate => candidate.mtimeNs === mtimeNs))
  if (!metadata) return
  if (fileVersion(stats) === fileVersion(await stat(path, { bigint: true }))) {
    await writeAtomic(root, resolve(sidecars.folder, generationName(stats)), JSON.stringify({ ...metadata, contentHash: hash, mtimeNs, size: Number(stats.size) })).catch((error) => {
      logFsFailure("fs-metadata-rekey", "Blob filesystem metadata re-key failed", error, () => console.error("[vitehub/blob] Filesystem metadata re-key failed", error))
    })
  }
  return metadata
}

async function readMetadata(root: string, path: string, stats: BigIntStats, contentHash: () => Promise<string>, sidecars: Sidecars): Promise<FsBlobMetadata> {
  const generation = await readSidecar(sidecars, generationName(stats))
  if (generation !== undefined) {
    const sidecar: unknown = JSON.parse(generation)
    const recorded = parse(fsBlobGenerationSchema, sidecar)
    if (recorded.size === Number(stats.size) && recorded.contentHash === await contentHash()) {
      return parse(fsBlobMetadataSchema, sidecar)
    }
  }
  return await readCopiedMetadata(root, path, stats, contentHash, sidecars) ?? {}
}

type AtomicContent = Uint8Array | string | ((temporary: string) => Promise<void>)

async function writeAtomic(root: string, path: string | (() => Promise<string>), content: AtomicContent, beforePublish?: (temporary: string) => Promise<void>): Promise<string> {
  const temporary = resolve(root, ".vitehub", "blob-writes", randomUUID())
  await assertNoSymlinkPath(root, temporary)
  await mkdir(dirname(temporary), { recursive: true })
  try {
    if (typeof content === "function") await content(temporary)
    else await writeFile(temporary, content, { flag: "wx" })
    await beforePublish?.(temporary)
    for (let attempt = 0; ; attempt++) {
      const target = typeof path === "string" ? path : await path()
      await assertNoSymlinkPath(root, target)
      try {
        await rename(temporary, target)
        return target
      }
      catch (error) {
        if (typeof path === "string" || attempt >= 2 || !hasCode(error, "EISDIR")) throw error
      }
    }
  }
  finally {
    await rm(temporary, { force: true })
  }
}

async function moveToFolderObject(root: string, path: string) {
  const folderObject = folderObjectPath(root, relative(root, path).split(sep).join("/"))
  await assertNoSymlinkPath(root, folderObject)
  await mkdir(dirname(folderObject), { recursive: true })
  await rename(path, folderObject).catch(async (error: unknown) => {
    if (isNotFound(error)) return
    if (hasCode(error, "ENOTDIR") && (await lstat(path).catch(ignoreNotFound))?.isDirectory()) return
    throw error
  })
}

async function ensureFolders(root: string, dir: string) {
  await mkdir(root, { recursive: true })
  let current = root
  for (const part of relative(root, dir).split(sep).filter(Boolean)) {
    current = resolve(current, part)
    for (let attempt = 0; ; attempt++) {
      const stats = await lstat(current).catch(ignoreNotFound)
      if (stats?.isDirectory()) break
      if (stats?.isFile()) await moveToFolderObject(root, current)
      try {
        await mkdir(current)
        break
      }
      catch (error) {
        if (!hasCode(error, "EEXIST") || attempt >= 2) throw error
      }
    }
  }
}

async function removeMetadata(root: string, pathname: string, generation?: BigIntStats) {
  const folder = sidecarFolder(root, pathname)
  await assertNoSymlinkPath(root, folder)
  for (const name of [...generation ? [generationName(generation)] : [], "meta.json", "hash.json"]) {
    await rm(resolve(folder, name), { force: true })
  }
}

async function readHash(sidecars: Sidecars) {
  const text = await readSidecar(sidecars, "hash.json")
  if (text === undefined) return
  try {
    const result = safeParse(fsBlobHashSchema, JSON.parse(text))
    return result.success ? result.output : undefined
  }
  catch (error) {
    if (error instanceof SyntaxError) return
    throw error
  }
}

async function writeHash(root: string, pathname: string, hash: { contentHash: string, fileVersion: string }) {
  const path = resolve(sidecarFolder(root, pathname), "hash.json")
  await assertNoSymlinkPath(root, path)
  await mkdir(dirname(path), { recursive: true })
  await writeAtomic(root, path, JSON.stringify(hash))
}

const legacyGeneration = /^generation-([\da-f]{64})-(.+\.json)$/
const legacyLongKey = /^sha256\.([\da-f]{64})\.json$/
const legacyKey = /^([\w-]+)\.json$/

function legacySidecarTarget(root: string, name: string): string | undefined {
  const generation = legacyGeneration.exec(name)
  if (generation) return resolve(sidecarFolderOf(root, generation[1]!), `generation-${generation[2]}`)
  const long = legacyLongKey.exec(name)?.[1]
  if (long) return resolve(sidecarFolderOf(root, long), "meta.json")
  const key = legacyKey.exec(name)?.[1]
  if (!key) return
  const pathname = Buffer.from(key, "base64url").toString("utf8")
  if (Buffer.from(pathname).toString("base64url") !== key) return
  return resolve(sidecarFolderOf(root, createHash("sha256").update(pathname).digest("hex")), "meta.json")
}

function isReadOnly(error: unknown) {
  return hasCode(error, "EACCES") || hasCode(error, "EPERM") || hasCode(error, "EROFS")
}

async function moveFlatSidecars(root: string): Promise<boolean> {
  const directory = resolve(root, ".vitehub", "blob-meta")
  const oldHashCache = resolve(root, ".vitehub", "blob-hashes")
  await assertNoSymlinkPath(root, directory)
  const moves = (await readdir(directory).catch(ignoreNotFound) ?? []).flatMap((name) => {
    const target = legacySidecarTarget(root, name)
    return target ? [[resolve(directory, name), target] as const] : []
  })
  try {
    for (let offset = 0; offset < moves.length; offset += 64) {
      await Promise.all(moves.slice(offset, offset + 64).map(async ([from, to]) => {
        await assertNoSymlinkPath(root, to)
        await mkdir(dirname(to), { recursive: true })
        await rename(from, to).catch(ignoreNotFound)
      }))
    }
    if (await assertNoSymlinkPath(root, oldHashCache)) await rm(oldHashCache, { force: true, recursive: true })
    return false
  }
  catch (error) {
    if (isReadOnly(error)) return true
    throw error
  }
}

const migrations = new Map<string, Promise<boolean>>()

function migrateSidecarsOnce(root: string): Promise<boolean> {
  let migration = migrations.get(root)
  if (!migration) {
    migration = moveFlatSidecars(root).catch((error: unknown) => {
      migrations.delete(root)
      throw error
    })
    migrations.set(root, migration)
  }
  return migration
}

function toBlobObject(entry: FsBlobEntry): BlobObject {
  return {
    cacheControl: entry.meta.cacheControl,
    contentType: entry.meta.contentType,
    etag: `"${entry.contentHash}"`,
    metadata: entry.meta.customMetadata || {},
    pathname: entry.path,
    size: entry.size,
    uploadedAt: entry.uploadedAt,
  }
}

async function readEntry(root: string, pathname: string, resolvedPayload?: { path: string, stats: BigIntStats }): Promise<FsBlobEntry | null> {
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const payload = attempt === 0 && resolvedPayload ? resolvedPayload : await resolvePayload(root, pathname)
      if (!payload) return null
      const { path, stats } = payload
      const version = fileVersion(stats)
      const sidecars = await openSidecars(root, pathname)
      const cached = await readHash(sidecars)
      let contentHash = cached?.fileVersion === version ? cached.contentHash : undefined
      if (!contentHash) {
        const hashed = await sha256File(path, Number(stats.size)).catch(ignoreNotFound)
        if (!hashed || version !== await currentVersion(path)) continue
        contentHash = hashed
        await writeHash(root, pathname, { contentHash, fileVersion: version }).catch((error) => {
          logFsFailure("fs-hash-cache-write", "Blob filesystem hash cache write failed", error, () => console.error("[vitehub/blob] Filesystem hash cache write failed", error))
        })
      }
      const hash = contentHash
      const meta = await readMetadata(root, path, stats, async () => hash, sidecars)
      if (version !== await currentVersion(path)) continue
      return {
        contentHash,
        meta,
        path: pathname,
        size: Number(stats.size),
        uploadedAt: stats.mtime,
      }
    }
    throw blobErrorDiagnostics.BLOB_OBJECT_CHANGED_DURING_READ({ step: "metadata" })
  }
  catch (error) {
    if (isNotFound(error)) return null
    throw error
  }
}

async function readDirectory(root: string, dir: string, folder?: string): Promise<Dirent[]> {
  try {
    await assertNoSymlinkPath(root, dir)
    const missing = folder && /^[\w-]+$/.test(folder) && await lstat(resolve(dir, folder)).then(() => false, isNotFound)
    if (missing) {
      const parent = await opendir(dir)
      await parent.close()
      return []
    }
    const entries = await readdir(dir, { withFileTypes: true })
    return folder === undefined ? entries : entries.filter(entry => entry.name === folder)
  }
  catch (error) {
    if (dir !== root && (isNotFound(error) || isDirectoryError(error))) {
      await assertNoSymlinkPath(root, root)
      await readdir(root)
      return []
    }
    throw error
  }
}

interface ListScope {
  after: string
  atPageLimit: () => boolean
  folded: boolean
  folderHasBlob: (parentDir: string, parentKey: string, folderPath: string, folderKey: string) => Promise<boolean>
  hasFolderObject: (key: string) => Promise<boolean>
  prefix: string
}

const folderIndexOps = {
  assertNoSymlinkPath,
  isReadOnly,
  onWriteError: (error: unknown) => {
    logFsFailure("fs-folder-index-write", "Blob filesystem folder index write failed", error, () => console.error("[vitehub/blob] Filesystem folder index write failed", error))
  },
  readSidecarFile,
  writeAtomic,
}

function folderObjectIndex(root: string): (key: string) => Promise<boolean> {
  let names: Promise<Set<string>> | undefined
  return async (key) => {
    names ??= (async () => {
      const directory = resolve(root, ".vitehub", "blob-folder-objects")
      await assertNoSymlinkPath(root, directory)
      return new Set(await readdir(directory).catch((error: unknown) => {
        if (isNotFound(error) || isDirectoryError(error)) return []
        throw error
      }))
    })()
    return (await names).has(encodeMetaKey(key))
  }
}

interface ListItem {
  folder: boolean
  key: string
}

async function* walkKeys(root: string, scope: ListScope, dir = root, dirKey = ""): AsyncGenerator<ListItem> {
  const slash = scope.prefix.indexOf("/", dirKey.length)
  const folder = slash < 0 ? undefined : scope.prefix.slice(dirKey.length, slash)
  const children = (await readDirectory(root, dir, folder)).flatMap((entry) => {
    if (dirKey === "" && entry.name === ".vitehub") return []
    if (entry.isDirectory()) {
      return [
        { directory: false, folderObject: true, key: `${dirKey}${entry.name}`, name: entry.name },
        { directory: true, folderObject: false, key: `${dirKey}${entry.name}/`, name: entry.name },
      ]
    }
    return entry.isFile() ? [{ directory: false, folderObject: false, key: `${dirKey}${entry.name}`, name: entry.name }] : []
  }).sort((left, right) => compareKeys(left.key, right.key))
  for (let index = 0; index < children.length; index++) {
    const child = children[index]!
    if (!child.directory) {
      if (!child.key.startsWith(scope.prefix) || child.key <= scope.after) continue
      if (!child.folderObject || await scope.hasFolderObject(child.key)) yield { folder: false, key: child.key }
      continue
    }
    const belowPrefix = child.key.length > scope.prefix.length && child.key.startsWith(scope.prefix)
    if (!belowPrefix && !scope.prefix.startsWith(child.key)) continue
    if (child.key < scope.after && !scope.after.startsWith(child.key)) continue
    const path = resolve(dir, child.name)
    if (scope.folded && belowPrefix) {
      if (scope.atPageLimit()) {
        if (await scope.folderHasBlob(dir, dirKey, path, child.key)) yield { folder: true, key: child.key }
        continue
      }
      const { batch, nextIndex } = await collectFoldedFolderBatch(dir, children, index, scope.prefix, scope.after, scope.hasFolderObject)
      index = nextIndex
      const present = await Promise.all(batch.map(entry => scope.folderHasBlob(dir, dirKey, entry.path, entry.key)))
      for (let item = 0; item < batch.length; item++) {
        if (present[item]) yield { folder: true, key: batch[item]!.key }
      }
      continue
    }
    yield* walkKeys(root, scope, path, child.key)
  }
}

async function findFirstBlob(root: string, dir: string, dirKey: string, hasFolderObject: ListScope["hasFolderObject"]): Promise<string | undefined> {
  const entries = await readDirectory(root, dir)
  const file = entries.find(entry => entry.isFile())
  if (file) return `${dirKey}${file.name}`
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const key = `${dirKey}${entry.name}`
    if (await hasFolderObject(key)) return key
    const nested = await findFirstBlob(root, resolve(dir, entry.name), `${key}/`, hasFolderObject)
    if (nested !== undefined) return nested
  }
  return undefined
}

async function listEntries(root: string, paths: string[]) {
  const entries = await Promise.all(paths.map(path => readEntry(root, path)))
  return entries.filter((entry): entry is FsBlobEntry => Boolean(entry))
}

async function listKeys(root: string, options: BlobListOptions, after: string): Promise<BlobListResult> {
  const limit = options.limit ?? 1000
  const folded = Boolean(options.folded)
  const folders: string[] = []
  const selected: string[] = []
  const atPageLimit = () => selected.length >= limit && (limit > 0 || !folded)
  const hasFolderObject = folderObjectIndex(root)
  const folderHasBlob = createFolderPresenceCheck(root, {
    ...folderIndexOps,
    findFirstBlob: (dir, dirKey) => findFirstBlob(root, dir, dirKey, hasFolderObject),
    hasFolderObject,
  })
  const keys = walkKeys(root, { after, atPageLimit, folded, folderHasBlob, hasFolderObject, prefix: options.prefix || "" })
  let hasMore = false

  for await (const item of keys) {
    if (atPageLimit()) {
      hasMore = true
      break
    }
    if (item.folder) folders.push(item.key)
    else if (limit === 0) hasMore = true
    else selected.push(item.key)
  }

  const entries = await listEntries(root, selected)
  const last = selected.at(-1) ?? after
  return {
    cursor: hasMore ? encodeCursor(last) : null,
    folders,
    items: entries.map(toBlobObject),
  }
}

const writes = new Map<string, Promise<unknown>>()

export function createDriver(options: ResolvedFsBlobStoreConfig): BlobDriverAdapter<ResolvedFsBlobStoreConfig> {
  const root = resolveRoot(options)
  const ready = () => migrateSidecarsOnce(root)

  async function publish(pathname: string, write: (temporary: string) => Promise<string>, metadata: FsBlobMetadata) {
    const path = resolveBlobPath(root, pathname)
    await assertNoSymlinkPath(root, path)
    await assertNoSymlinkPath(root, sidecarFolder(root, pathname))
    await ensureFolders(root, dirname(path))
    let contentHash = ""
    let written: BigIntStats | undefined
    const target = async () => (await lstat(path).catch(ignoreNotFound))?.isDirectory() ? folderObjectPath(root, pathname) : path
    const publishedPath = await writeAtomic(root, target, async (temporary) => {
      contentHash = await write(temporary)
    }, async (temporary) => {
      const stats = written = await stat(temporary, { bigint: true })
      const metadataPath = resolve(sidecarFolder(root, pathname), generationName(stats))
      await assertNoSymlinkPath(root, metadataPath)
      await mkdir(dirname(metadataPath), { recursive: true })
      await mkdir(dirname(folderObjectPath(root, pathname)), { recursive: true })
      await writeAtomic(root, metadataPath, JSON.stringify({
        cacheControl: metadata.cacheControl,
        contentType: metadata.contentType,
        customMetadata: metadata.customMetadata,
        contentHash,
        mtimeNs: String(stats.mtimeNs),
        size: Number(stats.size),
      }))
    })
    const published = await stat(publishedPath, { bigint: true })
    if (written && published.dev === written.dev && published.ino === written.ino && published.size === written.size && published.mtimeNs === written.mtimeNs) {
      await writeHash(root, pathname, { contentHash, fileVersion: fileVersion(published) }).catch((error) => {
        logFsFailure("fs-hash-cache-write", "Blob filesystem hash cache write failed", error, () => console.error("[vitehub/blob] Filesystem hash cache write failed", error))
      })
    }
    await recordFolderWitnesses(root, normalizedPathname(root, pathname), folderIndexOps)
    const entry = await readEntry(root, pathname)
    return toBlobObject(entry!)
  }

  function multipartUpload(uploadId: string, state: FsMultipartState): BlobDriverMultipartUpload {
    const dir = resolveMultipartDir(root, uploadId)
    return {
      pathname: state.pathname,
      uploadId,
      async abort() {
        await assertNoSymlinkPath(root, dir)
        await rm(dir, { force: true, recursive: true })
      },
      complete: parts => oneWriteAtATime(state.pathname, async () => {
        await ready()
        await assertNoSymlinkPath(root, dir)
        const ordered = orderedMultipartParts(parts)
        const object = await publish(state.pathname, async (temporary) => {
          const contentHash = createHash("sha256")
          const output = await open(temporary, "wx")
          try {
            for (const part of ordered) {
              const partPath = resolve(dir, String(part.partNumber))
              await assertNoSymlinkPath(root, partPath)
              const input = await open(partPath, "r").catch((error: unknown) => {
                if (isNotFound(error)) throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: `Multipart upload ${uploadId} has no part ${part.partNumber}.` })
                throw error
              })
              const etag = createHash("sha1")
              try {
                for await (const chunk of input.createReadStream({ autoClose: false })) {
                  const bytes = chunk as Buffer
                  etag.update(bytes)
                  contentHash.update(bytes)
                  for (let offset = 0; offset < bytes.length;) {
                    const { bytesWritten } = await output.write(bytes, offset, bytes.length - offset)
                    if (bytesWritten === 0) throw blobErrorDiagnostics.BLOB_FS_WRITE_STALLED()
                    offset += bytesWritten
                  }
                }
              }
              finally {
                await input.close()
              }
              if (`"${etag.digest("hex")}"` !== part.etag) {
                throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: `Part ${part.partNumber} of multipart upload ${uploadId} does not match its etag.` })
              }
            }
          }
          finally {
            await output.close()
          }
          return contentHash.digest("hex")
        }, { cacheControl: state.cacheControl, contentType: state.contentType, customMetadata: state.customMetadata })
        await rm(dir, { force: true, recursive: true })
        return object
      }),
      async uploadPart(partNumber, body) {
        const bytes = await bodyToBytes(body)
        const partPath = resolve(dir, String(partNumber))
        await assertNoSymlinkPath(root, dir)
        await assertNoSymlinkPath(root, partPath)
        await writeFile(partPath, bytes)
        return { etag: partEtag(bytes), partNumber }
      },
    }
  }

  async function put(pathname: string, body: BlobPutBody, putOptions: BlobPutOptions) {
    await ready()
    await assertNoSymlinkPath(root, resolveBlobPath(root, pathname))
    await assertNoSymlinkPath(root, sidecarFolder(root, pathname))
    const bytes = await bodyToBytes(body)
    return await publish(pathname, async (temporary) => {
      await writeFile(temporary, bytes, { flag: "wx" })
      return sha256(bytes)
    }, { cacheControl: putOptions.cacheControl, contentType: putOptions.contentType || (isBlob(body) ? body.type : undefined), customMetadata: putOptions.metadata })
  }

  async function oneWriteAtATime<T>(pathname: string, write: () => Promise<T>): Promise<T> {
    const key = resolveBlobPath(root, pathname)
    const run = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(write)
    writes.set(key, run)
    return await run.finally(() => {
      if (writes.get(key) === run) writes.delete(key)
    })
  }

  async function get(pathname: string, maxBytes?: number) {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const payload = await resolvePayload(root, pathname)
        if (!payload) return null
        const { path, stats: before } = payload
        const bytes = await (maxBytes === undefined ? readFile(path) : readBoundedPayload(path, pathname, maxBytes, before)).catch(ignoreNotFound)
        if (!bytes) continue
        let hash: string | undefined
        const meta = await readMetadata(root, path, before, async () => hash ??= sha256(bytes), await openSidecars(root, pathname))
        if (fileVersion(before) !== await currentVersion(path)) continue
        return new Blob([bytes], { type: meta.contentType || "" })
      }
      throw blobErrorDiagnostics.BLOB_OBJECT_CHANGED_DURING_READ({ step: "contents" })
    }
    catch (error) {
      if (isNotFound(error)) return null
      throw error
    }
  }

  const driver: BlobDriverAdapter<ResolvedFsBlobStoreConfig> = {
    name: "fs",
    capabilities: fsCapabilities,
    async checkHealth() {
      await assertNoSymlinkPath(root, root)
      const directory = await opendir(root).catch(ignoreNotFound)
      await directory?.close()
    },
    canonicalPathname: pathname => relative(root, resolveBlobPath(root, pathname)).split(sep).join("/"),
    options,
    sign: (pathname, signOptions, { store }) => signFsRequest(store, pathname, signOptions, options.urlBaseUrl),
    async createMultipartUpload(pathname: string, multipartOptions: BlobMultipartOptions) {
      resolveBlobPath(root, pathname)
      const uploadId = randomUUID()
      const state: FsMultipartState = {
        cacheControl: multipartOptions.cacheControl,
        contentType: multipartOptions.contentType,
        customMetadata: multipartOptions.metadata,
        pathname,
      }
      const dir = resolveMultipartDir(root, uploadId)
      await assertNoSymlinkPath(root, dir)
      await mkdir(dir, { recursive: true })
      const statePath = resolve(dir, "state.json")
      await assertNoSymlinkPath(root, statePath)
      await writeFile(statePath, JSON.stringify(state), "utf8")
      return multipartUpload(uploadId, state)
    },
    async resumeMultipartUpload(pathname: string, uploadId: string) {
      const dir = resolveMultipartDir(root, uploadId)
      await assertNoSymlinkPath(root, dir)
      const statePath = resolve(dir, "state.json")
      await assertNoSymlinkPath(root, statePath)
      let state: FsMultipartState
      try {
        const raw: unknown = JSON.parse(await readFile(statePath, "utf8"))
        const parsed = safeParse(fsMultipartStateSchema, raw)
        if (!parsed.success) throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: `Multipart upload ${uploadId} has invalid state.` })
        state = parsed.output
      }
      catch (error) {
        if (isNotFound(error)) throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: `Unknown multipart upload: ${uploadId}` })
        throw error
      }
      if (state.pathname !== pathname) {
        throw blobErrorDiagnostics.BLOB_MULTIPART_UPLOAD_UNKNOWN({ message: `Multipart upload ${uploadId} belongs to another pathname.` })
      }
      return multipartUpload(uploadId, state)
    },
    async delete(pathnames) {
      await ready()
      async function unpublish(pathname: string, path: string): Promise<boolean> {
        await assertNoSymlinkPath(root, path)
        const generation = await stat(path, { bigint: true }).catch((error) => {
          if (isNotFound(error) || isDirectoryError(error)) return undefined
          throw error
        })
        if (!generation?.isFile()) return false
        const staging = resolve(root, ".vitehub", "blob-deletes", randomUUID())
        await assertNoSymlinkPath(root, staging)
        await mkdir(dirname(staging), { recursive: true })
        try {
          try {
            await rename(path, staging)
          }
          catch (error) {
            if (isNotFound(error)) return true
            throw error
          }
          await removeMetadata(root, pathname, generation)
          return true
        }
        finally {
          await rm(staging, { force: true })
        }
      }

      await Promise.all((Array.isArray(pathnames) ? pathnames : [pathnames]).map(pathname => oneWriteAtATime(pathname, async () => {
        const removed = await Promise.all([resolveBlobPath(root, pathname), folderObjectPath(root, pathname)].map(path => unpublish(pathname, path)))
        if (!removed.some(Boolean)) await removeMetadata(root, pathname)
        await invalidateFolderWitnesses(root, normalizedPathname(root, pathname), folderIndexOps)
      })))
    },
    get: pathname => get(pathname),
    getBounded: get,
    async getArrayBuffer(pathname) {
      try {
        const payload = await resolvePayload(root, pathname)
        if (!payload) return null
        const bytes = await readFile(payload.path)
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      }
      catch (error) {
        if (isNotFound(error) || isDirectoryError(error)) return null
        throw error
      }
    },
    async getStream(pathname, { etag, range }: BlobDriverStreamOptions = {}) {
      try {
        for (let attempt = 0; attempt < 3; attempt++) {
          const payload = await resolvePayload(root, pathname)
          const entry = payload && await readEntry(root, pathname, payload)
          if (!payload || !entry) return null
          const object = toBlobObject(entry)
          if (etag && object.etag !== etag) return false
          const body = await streamPayload(payload.path, payload.stats, range).catch(ignoreNotFound)
          if (body) return { body, object: { ...object, size: Number(payload.stats.size) } }
        }
        throw blobErrorDiagnostics.BLOB_OBJECT_CHANGED_DURING_READ({ step: "contents" })
      }
      catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },
    async head(pathname) {
      const entry = await readEntry(root, pathname)
      return entry ? toBlobObject(entry) : null
    },
    async list(options: BlobListOptions = {}): Promise<BlobListResult> {
      const after = decodeCursor(options.cursor)
      try {
        return await listKeys(root, options, after)
      }
      catch (error) {
        if (isNotFound(error)) {
          return { cursor: null, folders: [], items: [] }
        }
        if (isDirectoryError(error)) {
          throw Object.assign(error as object, { code: "ENOTDIR" })
        }
        throw error
      }
    },
    put: (pathname, body, putOptions = {}) => oneWriteAtATime(pathname, () => put(pathname, body, putOptions)),
    putIf: (pathname, body, putOptions, condition) => oneWriteAtATime(pathname, async () => {
      await ready()
      const current = await readEntry(root, pathname)
      const holds = condition.type === "create" ? !current : current?.contentHash === bareETag(condition.etag)
      return holds ? await put(pathname, body, putOptions) : null
    }),
    copy: (from, to) => oneWriteAtATime(to, async () => {
      await ready()
      const resolved = await resolvePayload(root, from)
      const source = resolved && await readEntry(root, from, resolved)
      if (!resolved || !source) return null
      return publish(to, async (temporary) => {
        const payload = await resolvePayload(root, from)
        await copyFile(payload?.path ?? resolved.path, temporary, constants.COPYFILE_EXCL)
        return sha256File(temporary)
      }, source.meta)
    }),
  }

  return driver
}

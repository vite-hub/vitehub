import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { link, lstat, mkdir, opendir, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { isArrayBuffer } from "node:util/types"

import { mapWithLimit } from "@vite-hub/internal/concurrency"
import type { StorageValue, TransactionOptions } from "unstorage"
import createDriver from "unstorage/drivers/fs-lite"

import type { KVDriverPage, KVItemDetails, KVMetadata, KVPageOptions, ResolvedFsLiteKVStoreConfig } from "../types.ts"
import type { KVRuntimeDriver } from "./driver.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { kvBatchConcurrency } from "./batch.ts"
import { createKVContinuations } from "./continuations.ts"
import { requireTtlMilliseconds } from "./ttl.ts"

const layoutName = ".unstorage-tmp-vitehub-flat-v1"
const layoutRecord = /^\.unstorage-tmp-vitehub-layout-v1(?:-\d+)?$/
const keyPrefix = "key-"
const hashPrefix = "hash-"
const hashedFileName = /^hash-([\da-f]{64})$/
const maxFileNameBytes = 255
const canonicalInteger = /^(?:0|-?[1-9]\d{0,15})$/
const lockRetries = { retries: 100, minTimeout: 20, maxTimeout: 100 }

function digestKey(key: string): string {
  return createHash("sha256").update(key).digest("hex")
}

function plainFileName(key: string): string {
  const name = keyPrefix + key.replace(/[%:]/g, encodeURIComponent)
  return name.endsWith("..") ? `${name.slice(0, -1)}%2E` : name
}

function fileName(key: string): string {
  const plain = plainFileName(key)
  return Buffer.byteLength(plain, "utf8") <= maxFileNameBytes ? plain : `${hashPrefix}${digestKey(key)}`
}

function keyOfPlain(name: string): string | undefined {
  if (!name.startsWith(keyPrefix)) return
  const key = name.slice(keyPrefix.length).replace(/%(?:25|3A|2E)/g, decodeURIComponent)
  return plainFileName(key) === name ? key : undefined
}

function hasCode(error: unknown, ...codes: string[]): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code)
}

async function removeSidecar(path: string): Promise<void> {
  try {
    await unlink(path)
  }
  catch (error) {
    if (!hasCode(error, "ENOENT", "ENOTDIR")) throw error
  }
}

async function removeEntry(path: string): Promise<void> {
  try {
    await unlink(path)
  }
  catch (error) {
    if (hasCode(error, "ENOENT")) return
    if (hasCode(error, "EISDIR", "EPERM")) {
      await rm(path, { force: true, recursive: true })
      return
    }
    throw error
  }
}

async function readDirectoryNames(dir: string): Promise<Set<string> | undefined> {
  try {
    return new Set(await readdir(dir))
  }
  catch (error) {
    if (hasCode(error, "ENOENT", "ENOTDIR")) return undefined
    throw error
  }
}

async function openLayout(root: string): Promise<string> {
  await mkdir(root, { recursive: true })
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isFile() || !layoutRecord.test(entry.name)) continue
    const path = join(root, entry.name)
    const name = await readFile(path, "utf8")
    if (!/^\.unstorage-tmp-vitehub-migration-[a-z\d]{6}$/i.test(name)) continue
    const layout = join(root, name)
    const identity = await Promise.all([lstat(path), lstat(join(layout, ".unstorage-tmp-vitehub-record"))]).catch((error: unknown) => {
      if (hasCode(error, "ENOENT", "ENOTDIR")) return undefined
      throw error
    })
    if (!identity) continue
    const [record, marker] = identity
    if (!record.isFile() || !marker.isFile() || record.dev !== marker.dev || record.ino !== marker.ino) continue
    await stat(join(layout, "complete"))
    return layout
  }
  const layout = join(root, layoutName)
  await mkdir(layout, { recursive: true })
  return layout
}

interface LockedTask {
  mode: "batch" | "single"
  runAndReturnSettle(): Promise<() => void>
  fail(error: unknown): void
}

const maxTasksPerLock = 100
const folderQueues = new Map<string, LockedTask[]>()
let lockModule: typeof import("proper-lockfile") | undefined

function queueUnderFolderLock<T>(layout: string, operation: () => Promise<T>, mode: LockedTask["mode"] = "batch"): Promise<T> {
  return new Promise<T>((resolveTask, rejectTask) => {
    const task: LockedTask = {
      mode,
      runAndReturnSettle: async () => {
        try {
          const value = await operation()
          return () => resolveTask(value)
        }
        catch (error) {
          return () => rejectTask(error)
        }
      },
      fail: rejectTask,
    }
    const queue = folderQueues.get(layout)
    if (queue) {
      queue.push(task)
      return
    }
    const created = [task]
    folderQueues.set(layout, created)
    void drainFolderQueue(layout, created)
  })
}

async function drainFolderQueue(layout: string, queue: LockedTask[]): Promise<void> {
  while (queue.length) {
    let count = 1
    if (queue[0]?.mode === "batch") {
      while (count < maxTasksPerLock && queue[count]?.mode === "batch") count++
    }
    const tasks = queue.splice(0, count)
    let release: () => Promise<void>
    try {
      lockModule ??= await import("proper-lockfile")
      release = await lockModule.lock(layout, { lockfilePath: join(layout, "lock"), retries: lockRetries })
    }
    catch (error) {
      for (const task of tasks) task.fail(error)
      continue
    }
    const settles: (() => void)[] = []
    for (const task of tasks) settles.push(await task.runAndReturnSettle())
    try {
      await release()
    }
    catch (error) {
      for (const task of tasks) task.fail(error)
      continue
    }
    for (const settle of settles) settle()
  }
  folderQueues.delete(layout)
}

function setExpiry(options: { ttl?: number } | undefined): number | undefined {
  const ttl = options?.ttl
  if (ttl === undefined || ttl === 0) return
  return Date.now() + requireTtlMilliseconds(ttl)
}

function toWriteData(value: unknown): string | Uint8Array {
  if (typeof value === "string") return value
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (isArrayBuffer(value)) return new Uint8Array(value)
  return String(value)
}

export default async function createFsLiteKVDriver(options: ResolvedFsLiteKVStoreConfig): Promise<KVRuntimeDriver> {
  const root = resolve(options.base)
  const layout = await openLayout(root)
  const expiries = join(layout, "expires")
  const metadataFolder = join(layout, "metadata")
  const keysFolder = join(layout, "keys")
  const expiryPath = (key: string) => join(expiries, digestKey(key))
  const metadataPath = (key: string) => join(metadataFolder, digestKey(key))
  const keyRecordPath = (hash: string) => join(keysFolder, hash)

  async function itemFileName(key: string): Promise<string> {
    const name = fileName(key)
    if (!name.startsWith(hashPrefix)) return name
    const plain = plainFileName(key)
    try {
      if ((await lstat(join(root, plain))).isFile()) return plain
    }
    catch (error) {
      if (!hasCode(error, "ENOENT", "ENAMETOOLONG")) throw error
    }
    return name
  }

  async function writeKeyRecord(key: string, name: string): Promise<void> {
    if (!name.startsWith(hashPrefix)) return
    await mkdir(keysFolder, { recursive: true })
    const temporary = join(keysFolder, `.tmp-${randomUUID()}`)
    try {
      await writeFile(temporary, key, "utf8")
      await rename(temporary, keyRecordPath(digestKey(key)))
    }
    finally {
      await rm(temporary, { force: true })
    }
  }

  async function readKeyRecord(name: string): Promise<string | undefined> {
    const match = hashedFileName.exec(name)
    if (!match) return
    const key = await readFile(keyRecordPath(match[1]!), "utf8").catch((error: unknown) => {
      if (hasCode(error, "ENOENT", "ENOTDIR")) return undefined
      throw error
    })
    return key !== undefined && fileName(key) === name ? key : undefined
  }

  async function keyOfEntry(name: string): Promise<string | undefined> {
    if (!name.startsWith(hashPrefix)) return keyOfPlain(name)
    const key = await readKeyRecord(name)
    return key !== undefined && await itemFileName(key) === name ? key : undefined
  }

  async function readMetadata(key: string): Promise<KVMetadata | undefined> {
    const path = metadataPath(key)
    const text = await readFile(path, "utf8").catch((error: unknown) => {
      if (hasCode(error, "ENOENT", "ENOTDIR")) return undefined
      throw error
    })
    if (text === undefined) return undefined
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
  }

  async function writeMetadata(key: string, metadata: unknown): Promise<void> {
    if (metadata === undefined) {
      await removeSidecar(metadataPath(key))
      return
    }
    if (!existsSync(metadataFolder)) await mkdir(metadataFolder, { recursive: true })
    const temporary = join(metadataFolder, `.tmp-${randomUUID()}`)
    let renamed = false
    try {
      await writeFile(temporary, JSON.stringify(metadata))
      await rename(temporary, metadataPath(key))
      renamed = true
    }
    finally {
      if (!renamed) await rm(temporary, { force: true })
    }
  }

  async function forget(key: string, name: string): Promise<void> {
    await rm(expiryPath(key), { force: true })
    await rm(metadataPath(key), { force: true })
    const canonical = fileName(key)
    if (canonical.startsWith(hashPrefix)) {
      if (name !== canonical) await rm(join(root, canonical), { force: true })
      await rm(keyRecordPath(digestKey(key)), { force: true })
    }
  }

  async function readExpiry(key: string): Promise<number | undefined> {
    const path = expiryPath(key)
    const text = await readFile(path, "utf8").catch((error: unknown) => {
      if (hasCode(error, "ENOENT", "ENOTDIR")) return undefined
      throw error
    })
    const expiresAt = text === undefined ? Number.NaN : Number(text)
    return Number.isSafeInteger(expiresAt) ? expiresAt : undefined
  }

  const synchronized = <T>(operation: () => Promise<T>): Promise<T> => queueUnderFolderLock(layout, operation)

  async function writeExpiry(key: string, expiresAt: number | undefined): Promise<void> {
    if (expiresAt === undefined) {
      await removeSidecar(expiryPath(key))
      return
    }
    if (!existsSync(expiries)) await mkdir(expiries, { recursive: true })
    const temporary = join(expiries, `.tmp-${randomUUID()}`)
    let renamed = false
    try {
      await writeFile(temporary, String(expiresAt))
      await rename(temporary, expiryPath(key))
      renamed = true
    }
    finally {
      if (!renamed) await rm(temporary, { force: true })
    }
  }

  async function live(key: string, name: string): Promise<boolean> {
    const expiresAt = await readExpiry(key)
    if (expiresAt === undefined || expiresAt > Date.now()) return true
    await rm(join(root, name), { force: true })
    await forget(key, name)
    return false
  }

  const base = createDriver(options)
  const nativeFs = base.name === "fs-lite"
  const locked = <Args extends unknown[], Result>(operation: (...args: Args) => Promise<Result>) => (...args: Args): Promise<Result> => synchronized(() => operation(...args))

  async function sweepExpired(key: string): Promise<void> {
    const expiresAt = await readExpiry(key)
    if (expiresAt === undefined || expiresAt > Date.now()) return
    const name = await itemFileName(key)
    await rm(join(root, name), { force: true })
    await forget(key, name)
  }

  async function checkExpiredLockFree(key: string): Promise<boolean> {
    const expiresAt = await readExpiry(key)
    if (expiresAt === undefined || expiresAt > Date.now()) return false
    await synchronized(() => sweepExpired(key))
    return true
  }

  async function itemFileExists(name: string, operationOptions: TransactionOptions = {}): Promise<boolean> {
    if (!nativeFs) return Boolean(await base.hasItem(name, operationOptions))
    try {
      return (await stat(join(root, name))).isFile()
    }
    catch (error) {
      if (hasCode(error, "ENOENT", "ENOTDIR")) return false
      throw error
    }
  }

  const hasLiveItemLocked = async (key: string, operationOptions: TransactionOptions): Promise<boolean> => {
    const name = await itemFileName(key)
    if (!await live(key, name)) return false
    return itemFileExists(name, operationOptions)
  }

  async function readItem(key: string, operationOptions: TransactionOptions = {}): Promise<StorageValue> {
    const plain = fileName(key)
    const name = plain.startsWith(hashPrefix) ? await itemFileName(key) : plain
    if (await checkExpiredLockFree(key)) return null
    if (!nativeFs) {
      const value = await base.getItem(name, operationOptions)
      if (value instanceof Error) throw value
      return value
    }
    try {
      const value = await readFile(join(root, name), "utf8")
      return await checkExpiredLockFree(key) ? null : value
    }
    catch (error) {
      if (hasCode(error, "ENOENT", "EISDIR")) return null
      throw error
    }
  }

  async function writeItem(key: string, value: unknown, operationOptions: TransactionOptions | undefined, raw: boolean): Promise<void> {
    const plain = fileName(key)
    const name = plain.startsWith(hashPrefix) ? await itemFileName(key) : plain
    const expiresAt = setExpiry(operationOptions)
    const metadata = Reflect.get(Object(operationOptions), "metadata")
    if (!nativeFs) {
      await writeKeyRecord(key, name)
      await writeExpiry(key, expiresAt)
      await writeMetadata(key, metadata)
      if (raw) await base.setItemRaw?.(name, value, operationOptions ?? {})
      else await base.setItem?.(name, typeof value === "string" ? value : String(value), operationOptions ?? {})
      return
    }
    if (!existsSync(root)) await mkdir(root, { recursive: true })
    const temporary = join(root, `.unstorage-tmp-${randomUUID()}`)
    const backups = new Set<string>()
    async function preserve(path: string) {
      const backup = temporary + ".previous-" + backups.size
      try {
        await link(path, backup)
        backups.add(backup)
        return async () => {
          try {
            await rename(backup, path)
          }
          catch (error) {
            backups.delete(backup)
            throw error
          }
        }
      }
      catch (error) {
        if (!hasCode(error, "ENOENT")) throw error
        return () => rm(path, { force: true })
      }
    }
    let renamed = false
    try {
      const destination = join(root, name)
      const mode = await stat(destination).then(info => info.mode & 0o777, (error: unknown) => {
        if (hasCode(error, "ENOENT")) return 0o666
        throw error
      })
      await writeFile(temporary, raw ? toWriteData(value) : String(value), { mode, flag: "wx" })
      const previousExpiry = await readExpiry(key)
      const extendsLifetime = previousExpiry !== undefined && (expiresAt === undefined || expiresAt > previousExpiry)
      await writeKeyRecord(key, name)
      const restoreMetadata = existsSync(metadataFolder) ? await preserve(metadataPath(key)) : () => removeSidecar(metadataPath(key))
      const restoreExpiry = previousExpiry === undefined ? () => removeSidecar(expiryPath(key)) : await preserve(expiryPath(key))
      const restoreValue = extendsLifetime ? await preserve(destination) : undefined
      try {
        await writeMetadata(key, metadata)
        if (!extendsLifetime) await writeExpiry(key, expiresAt)
        await rename(temporary, destination)
        renamed = true
        if (extendsLifetime) await writeExpiry(key, expiresAt)
      }
      catch (error) {
        if (renamed || !existsSync(temporary)) {
          if (!restoreValue) throw error
          try {
            await restoreValue()
          }
          catch {
            backups.clear()
            throw error
          }
        }
        await Promise.allSettled([restoreExpiry(), restoreMetadata()])
        throw error
      }
    }
    finally {
      await Promise.allSettled(Array.from(backups, path => rm(path, { force: true })))
      if (!renamed) await rm(temporary, { force: true })
    }
  }

  async function readLiveText(key: string, name: string): Promise<string | null> {
    if (!await live(key, name)) return null
    const value: unknown = await base.getItem(name, {})
    if (value instanceof Error) throw value
    return typeof value === "string" ? value : null
  }
  async function deleteKey(key: string, name: string): Promise<void> {
    await unlink(join(root, name))
    await forget(key, name)
  }

  async function* walk(): AsyncGenerator<string | undefined> {
    let entries
    try {
      entries = await opendir(root)
    }
    catch (error) {
      if (hasCode(error, "ENOENT")) return
      throw error
    }
    for await (const entry of entries) {
      if (entry.name === layoutName) continue
      yield entry.isFile() ? await keyOfEntry(entry.name) : undefined
    }
  }

  async function liveKeys(candidates: readonly (string | undefined)[]): Promise<Array<{ expiresAt: number | undefined, key: string }>> {
    const present = candidates.filter((key): key is string => key !== undefined)
    if (present.length === 0) return []
    const now = Date.now()
    const candidatesWithExpiry = await mapWithLimit(present, kvBatchConcurrency, async (key) => {
      const expiresAt = await readExpiry(key)
      if (expiresAt === undefined && !await itemFileExists(await itemFileName(key))) return
      return { expiresAt, key }
    })
    const checked = candidatesWithExpiry.filter(entry => entry !== undefined)
    const expiredIndices: number[] = []
    for (let index = 0; index < checked.length; index++) {
      const expiresAt = checked[index]!.expiresAt
      if (expiresAt !== undefined && expiresAt <= now) expiredIndices.push(index)
    }
    const removed = new Set<number>()
    if (expiredIndices.length > 0) {
      for (let start = 0; start < expiredIndices.length; start += maxTasksPerLock) {
        const batch = expiredIndices.slice(start, start + maxTasksPerLock)
        await queueUnderFolderLock(layout, async () => {
          await mapWithLimit(batch, kvBatchConcurrency, async (index) => {
            const entry = checked[index]!
            const name = await itemFileName(entry.key)
            const current = await readExpiry(entry.key)
            if (current === undefined && !await itemFileExists(name)) {
              removed.add(index)
              return
            }
            if (current === undefined || current > Date.now()) {
              entry.expiresAt = current
              return
            }
            await rm(join(root, name), { force: true })
            await forget(entry.key, name)
            removed.add(index)
          })
        }, "single")
      }
    }
    const result: Array<{ expiresAt: number | undefined, key: string }> = []
    for (let index = 0; index < checked.length; index++) {
      if (!removed.has(index)) result.push(checked[index]!)
    }
    return result
  }

  const expired = () => kvErrorDiagnostics.KV_INVALID_CURSOR({ problem: "expired" })
  const continuations = createKVContinuations<AsyncGenerator<string | undefined>>({
    expired,
    release: iterator => iterator.return(undefined),
  })

  const driver: KVRuntimeDriver = {
    ...base,
    getItem: readItem,
    getItems: async (items, commonOptions) => {
      if (items.length === 0) return []
      if (items.some(item => item.options !== undefined && item.options !== commonOptions)) {
        return mapWithLimit(items, kvBatchConcurrency, async item => ({
          key: item.key,
          value: await readItem(item.key, { ...commonOptions, ...item.options }),
        }))
      }
      const uniqueKeys = [...new Set(items.map(item => item.key))]
      const values = new Map<string, StorageValue>()
      await mapWithLimit(uniqueKeys, kvBatchConcurrency, async (key) => {
        values.set(key, await readItem(key, commonOptions))
      })
      return items.map(item => ({ key: item.key, value: values.get(item.key) ?? null }))
    },
    getItemRaw: async (key, operationOptions) => {
      const name = await itemFileName(key)
      if (await checkExpiredLockFree(key)) return null
      if (!nativeFs) {
        const value = await base.getItemRaw?.(name, operationOptions)
        if (value instanceof Error) throw value
        return value
      }
      try {
        const value = await readFile(join(root, name))
        return await checkExpiredLockFree(key) ? null : value
      }
      catch (error) {
        if (hasCode(error, "ENOENT", "EISDIR")) return null
        throw error
      }
    },
    getMeta: async (key, operationOptions) => {
      const name = await itemFileName(key)
      if (await checkExpiredLockFree(key)) return null
      const meta = await base.getMeta?.(name, operationOptions)
      return await checkExpiredLockFree(key) ? null : meta ?? null
    },
    setItem: locked((key, value, operationOptions) => writeItem(key, value, operationOptions, false)),
    setItemRaw: locked((key, value, operationOptions) => writeItem(key, value, operationOptions, true)),
    setItems: async (items, commonOptions) => {
      if (items.length === 0) return
      const prepared = items.map((item) => {
        const merged = commonOptions || item.options ? { ...commonOptions, ...item.options } : undefined
        setExpiry(merged)
        return { key: item.key, options: merged, value: item.value }
      })
      for (let start = 0; start < prepared.length; start += maxTasksPerLock) {
        const slice = prepared.slice(start, start + maxTasksPerLock)
        await queueUnderFolderLock(layout, async () => {
          const deduped = new Map<string, (typeof slice)[number]>()
          for (const entry of slice) {
            deduped.delete(entry.key)
            deduped.set(entry.key, entry)
          }
          await mapWithLimit([...deduped.values()], kvBatchConcurrency, async (entry) => {
            await writeItem(entry.key, entry.value, entry.options, false)
          })
        }, "single")
      }
    },
    removeItem: locked(async (key, operationOptions) => {
      const name = await itemFileName(key)
      await base.removeItem?.(name, operationOptions)
      await forget(key, name)
    }),
    expiryItem: async (key) => {
      const name = await itemFileName(key)
      if (!await itemFileExists(name)) return undefined
      const expiresAt = await readExpiry(key)
      if (expiresAt !== undefined) {
        if (expiresAt <= Date.now()) {
          await synchronized(() => sweepExpired(key))
          return undefined
        }
        return expiresAt
      }
      return await itemFileExists(name) ? null : undefined
    },
    clear: (prefix = "") => queueUnderFolderLock(layout, async () => {
      const entries = await readdir(root).catch((error: unknown) => {
        if (hasCode(error, "ENOENT")) return []
        throw error
      })
      if (entries.length === 0) return

      interface ClearTarget {
        canonical: string
        digest: string | undefined
        entry: string
        key: string
      }

      const entrySet = new Set(entries)
      const targets: ClearTarget[] = []
      const hashedEntries: { entry: string, hash: string }[] = []

      for (const entry of entries) {
        if (entry === layoutName) continue
        if (entry.startsWith(hashPrefix)) {
          const match = hashedFileName.exec(entry)
          if (match) hashedEntries.push({ entry, hash: match[1]! })
          continue
        }
        const key = keyOfPlain(entry)
        if (key !== undefined && key.startsWith(prefix)) {
          const isLegacyLong = Buffer.byteLength(entry, "utf8") > maxFileNameBytes
          const digest = isLegacyLong ? digestKey(key) : undefined
          const canonical = digest === undefined ? entry : `${hashPrefix}${digest}`
          targets.push({ canonical, digest, entry, key })
        }
      }

      let keyRecordNames: Set<string> | undefined
      if (hashedEntries.length > 0) {
        const keyRecords = await readDirectoryNames(keysFolder)
        keyRecordNames = keyRecords
        if (keyRecords && keyRecords.size > 0) {
          const candidates = hashedEntries.filter(candidate => keyRecords.has(candidate.hash))
          await mapWithLimit(candidates, kvBatchConcurrency, async ({ entry, hash }) => {
            const key = await readFile(keyRecordPath(hash), "utf8").catch((error: unknown) => {
              if (hasCode(error, "ENOENT", "ENOTDIR")) return undefined
              throw error
            })
            if (key === undefined || !key.startsWith(prefix) || fileName(key) !== entry) return
            if (entrySet.has(plainFileName(key)) && await itemFileName(key) !== entry) return
            targets.push({ canonical: entry, digest: hash, entry, key })
          })
        }
      }

      if (targets.length === 0) return

      const needsKeyRecords = keyRecordNames === undefined && targets.some(target => target.canonical.startsWith(hashPrefix))
      const [expiryNames, metadataNames, resolvedKeyRecords] = await Promise.all([
        readDirectoryNames(expiries),
        readDirectoryNames(metadataFolder),
        needsKeyRecords ? readDirectoryNames(keysFolder) : keyRecordNames,
      ])
      const checkExpiries = expiryNames !== undefined && expiryNames.size > 0
      const checkMetadata = metadataNames !== undefined && metadataNames.size > 0
      const checkKeyRecords = resolvedKeyRecords !== undefined && resolvedKeyRecords.size > 0

      await mapWithLimit(targets, kvBatchConcurrency, async (target) => {
        await removeEntry(join(root, target.entry))
        const sidecars: Promise<void>[] = []
        const hashedCanonical = target.canonical.startsWith(hashPrefix)
        if (hashedCanonical && target.entry !== target.canonical && entrySet.has(target.canonical)) {
          sidecars.push(removeSidecar(join(root, target.canonical)))
        }
        if (checkExpiries || checkMetadata || (hashedCanonical && checkKeyRecords)) {
          const digest = target.digest ?? digestKey(target.key)
          if (checkExpiries && expiryNames.has(digest)) sidecars.push(removeSidecar(join(expiries, digest)))
          if (checkMetadata && metadataNames.has(digest)) sidecars.push(removeSidecar(join(metadataFolder, digest)))
          if (hashedCanonical && checkKeyRecords && resolvedKeyRecords.has(digest)) sidecars.push(removeSidecar(join(keysFolder, digest)))
        }
        if (sidecars.length > 0) await Promise.all(sidecars)
      })
    }, "single"),
    hasItem: async (key, operationOptions) => {
      const name = await itemFileName(key)
      if (await checkExpiredLockFree(key)) return false
      return await itemFileExists(name, operationOptions) && !await checkExpiredLockFree(key)
    },
    setIfAbsentItem: locked(async (key, value, ttl) => {
      const expiresAt = ttl === undefined ? undefined : Date.now() + requireTtlMilliseconds(ttl)
      if (await hasLiveItemLocked(key, {})) return false
      const name = fileName(key)
      const path = join(root, name)
      await mkdir(root, { recursive: true })
      const temporary = join(root, `.unstorage-tmp-${randomUUID()}`)
      try {
        await writeFile(temporary, value, "utf8")
        await writeKeyRecord(key, name)
        await writeExpiry(key, expiresAt)
        try {
          await link(temporary, path)
          return true
        }
        catch (error) {
          if (hasCode(error, "EEXIST") && (await stat(path)).isFile()) return false
          throw error
        }
      }
      finally {
        await rm(temporary, { force: true })
      }
    }),
    getAndDeleteItem: locked(async (key) => {
      const name = await itemFileName(key)
      const text = await readLiveText(key, name)
      if (text === null) return null
      await deleteKey(key, name)
      return text
    }),
    incrementItem: locked(async (key, ttl, by = 1) => {
      const expiresAt = ttl === undefined ? undefined : Date.now() + requireTtlMilliseconds(ttl)
      const name = await itemFileName(key)
      const text = await readLiveText(key, name)
      const destination = text === null ? fileName(key) : name
      const counter = text === null ? 0 : canonicalInteger.test(text) ? Number(text) : Number.NaN
      const next = counter + by
      if (!Number.isSafeInteger(next)) throw kvErrorDiagnostics.KV_INVALID_COUNTER()
      const temporary = join(root, `.unstorage-tmp-${randomUUID()}`)
      try {
        await writeFile(temporary, String(next))
        if (text === null) {
          await writeKeyRecord(key, destination)
          await writeExpiry(key, expiresAt)
        }
        await rename(temporary, join(root, destination))
      }
      finally {
        await rm(temporary, { force: true })
      }
      return next
    }),
    deleteIfEqualsItem: locked(async (key, expected) => {
      const name = await itemFileName(key)
      if (await readLiveText(key, name) !== expected) return false
      await deleteKey(key, name)
      return true
    }),
    getKeys: async () => {
      const candidates: (string | undefined)[] = []
      for await (const key of walk()) candidates.push(key)
      return (await liveKeys(candidates)).map(entry => entry.key)
    },
    dispose: async () => {
      try { await continuations.dispose() }
      finally { await base.dispose?.() }
    },
    listKeys: async ({ cursor, limit, prefix = "" }: KVPageOptions) => {
      const iterator = cursor ? continuations.take(cursor) : walk()
      if (!iterator) throw expired()
      let finished = false
      let page: KVDriverPage
      try {
        const candidates: (string | undefined)[] = []
        while (candidates.length < limit) {
          const entry = await iterator.next()
          if (entry.done) {
            finished = true
            break
          }
          candidates.push(entry.value)
        }
        const liveEntries = await liveKeys(candidates.filter(key => key?.startsWith(prefix)))
        const keys = liveEntries.map(entry => entry.key)
        const details = new Map<string, KVItemDetails>()
        const metadataList = await mapWithLimit(liveEntries, kvBatchConcurrency, entry => readMetadata(entry.key))
        for (let index = 0; index < liveEntries.length; index++) {
          const { expiresAt, key } = liveEntries[index]!
          const metadata = metadataList[index]
          if (expiresAt !== undefined || metadata !== undefined) {
            details.set(key, { ...expiresAt === undefined ? {} : { expiresAt }, ...metadata === undefined ? {} : { metadata } })
          }
        }
        page = details.size === 0 ? { keys } : { keys, details }
      }
      catch (error) {
        await iterator.return(undefined)
        throw error
      }
      if (!finished) page.cursor = await continuations.retain(iterator)
      return page
    },
  }
  return driver
}

import { createHash, randomUUID } from "node:crypto"
import { link, lstat, mkdir, opendir, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { mapWithLimit } from "@vite-hub/internal/concurrency"
import type { TransactionOptions } from "unstorage"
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
let lockfilePromise: Promise<typeof import("proper-lockfile")> | undefined

function loadLockfile(): Promise<typeof import("proper-lockfile")> {
  return lockfilePromise ??= import("proper-lockfile").catch((error: unknown) => {
    lockfilePromise = undefined
    throw error
  })
}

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
      const { lock } = await loadLockfile()
      release = await lock(layout, { lockfilePath: join(layout, "lock"), retries: lockRetries })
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

export default async function createFsLiteKVDriver(options: ResolvedFsLiteKVStoreConfig): Promise<KVRuntimeDriver> {
  const root = resolve(options.base)
  const layout = await openLayout(root)
  const expiries = join(layout, "expires")
  const metadataFolder = join(layout, "metadata")
  const keysFolder = join(layout, "keys")
  const expiryPath = (key: string) => join(expiries, digestKey(key))
  const metadataPath = (key: string) => join(metadataFolder, digestKey(key))
  const keyRecordPath = (hash: string) => join(keysFolder, hash)
  let expiriesReady = false
  let metadataReady = false
  let keysReady = false

  async function writeAtomically(folder: string, target: string, content: string | Uint8Array, encoding?: BufferEncoding, ensure?: () => Promise<void>, reset?: () => void): Promise<void> {
    await ensure?.()
    const temporary = join(folder, `.unstorage-tmp-${randomUUID()}`)
    try {
      try {
        if (encoding) await writeFile(temporary, content, encoding)
        else await writeFile(temporary, content)
      }
      catch (error) {
        if (!reset || !ensure || !hasCode(error, "ENOENT")) throw error
        reset()
        await ensure()
        if (encoding) await writeFile(temporary, content, encoding)
        else await writeFile(temporary, content)
      }
      await rename(temporary, target)
    }
    catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
  }

  async function ensureExpiries(): Promise<void> {
    if (expiriesReady) return
    await mkdir(expiries, { recursive: true })
    expiriesReady = true
  }

  async function ensureMetadata(): Promise<void> {
    if (metadataReady) return
    await mkdir(metadataFolder, { recursive: true })
    metadataReady = true
  }

  async function ensureKeys(): Promise<void> {
    if (keysReady) return
    await mkdir(keysFolder, { recursive: true })
    keysReady = true
  }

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
    await writeAtomically(keysFolder, keyRecordPath(digestKey(key)), key, "utf8", ensureKeys, () => { keysReady = false })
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
    const text = await readFile(metadataPath(key), "utf8").catch((error: unknown) => {
      if (hasCode(error, "ENOENT", "ENOTDIR")) return undefined
      throw error
    })
    if (text === undefined) return undefined
    const value: unknown = JSON.parse(text)
    return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
  }

  async function writeMetadata(key: string, metadata: unknown): Promise<void> {
    if (metadata === undefined) {
      await rm(metadataPath(key), { force: true })
      return
    }
    await writeAtomically(metadataFolder, metadataPath(key), JSON.stringify(metadata), "utf8", ensureMetadata, () => { metadataReady = false })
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
    const text = await readFile(expiryPath(key), "utf8").catch((error: unknown) => {
      if (hasCode(error, "ENOENT", "ENOTDIR")) return undefined
      throw error
    })
    const expiresAt = text === undefined ? Number.NaN : Number(text)
    return Number.isSafeInteger(expiresAt) ? expiresAt : undefined
  }

  const synchronized = <T>(operation: () => Promise<T>): Promise<T> => queueUnderFolderLock(layout, operation)

  async function writeExpiry(key: string, expiresAt: number | undefined): Promise<void> {
    if (expiresAt === undefined) {
      await rm(expiryPath(key), { force: true })
      return
    }
    await writeAtomically(expiries, expiryPath(key), String(expiresAt), "utf8", ensureExpiries, () => { expiriesReady = false })
  }

  async function live(key: string, name: string): Promise<boolean> {
    const expiresAt = await readExpiry(key)
    if (expiresAt === undefined || expiresAt > Date.now()) return true
    await rm(join(root, name), { force: true })
    await forget(key, name)
    return false
  }

  async function checkLive(key: string, name: string): Promise<{ alive: boolean, expiresAt: number | undefined }> {
    const expiresAt = await readExpiry(key)
    if (expiresAt === undefined || expiresAt > Date.now()) return { alive: true, expiresAt }
    return await synchronized(async () => {
      const current = await readExpiry(key)
      if (current === undefined || current > Date.now()) return { alive: true, expiresAt: current }
      await rm(join(root, name), { force: true })
      await forget(key, name)
      return { alive: false, expiresAt: undefined }
    })
  }

  const base = createDriver(options)
  const usesFilesystemBase = base.name === "fs-lite"

  async function writeEntry(key: string, value: unknown, expiresAt: number | undefined, metadata: unknown, raw: boolean, operationOptions?: TransactionOptions): Promise<void> {
    const name = await itemFileName(key)
    if (!usesFilesystemBase) {
      await writeKeyRecord(key, name)
      await writeExpiry(key, expiresAt)
      await writeMetadata(key, metadata)
      if (raw) await base.setItemRaw?.(name, value, operationOptions ?? {})
      else await base.setItem?.(name, String(value), operationOptions ?? {})
      return
    }
    const temporary = join(root, `.unstorage-tmp-${randomUUID()}`)
    const payload = raw && ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : typeof value === "string" ? value : String(value)
    try {
      if (typeof payload === "string") await writeFile(temporary, payload, "utf8")
      else await writeFile(temporary, payload)
      await writeKeyRecord(key, name)
      await writeExpiry(key, expiresAt)
      await writeMetadata(key, metadata)
      await rename(temporary, join(root, name))
    }
    catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined)
      throw error
    }
  }
  const locked = <Args extends unknown[], Result>(operation: (...args: Args) => Promise<Result>) => (...args: Args): Promise<Result> => synchronized(() => operation(...args))

  const hasLiveItemLocked = async (key: string, operationOptions: TransactionOptions): Promise<boolean> => {
    const name = await itemFileName(key)
    if (!await base.hasItem(name, operationOptions)) return false
    if (!await live(key, name)) return false
    try {
      return (await stat(join(root, name))).isFile()
    }
    catch (error) {
      if (hasCode(error, "ENOENT")) return false
      throw error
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
    const checked = await mapWithLimit(present, kvBatchConcurrency, async key => ({
      expiresAt: await readExpiry(key),
      key,
    }))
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
          for (const index of batch) {
            const entry = checked[index]!
            const name = await itemFileName(entry.key)
            const current = await readExpiry(entry.key)
            if (current === undefined || current > Date.now()) {
              entry.expiresAt = current
              continue
            }
            await rm(join(root, name), { force: true })
            await forget(entry.key, name)
            removed.add(index)
          }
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
    getItem: async (key, operationOptions) => {
      const name = await itemFileName(key)
      const [expiresAt, value] = await Promise.all([readExpiry(key), base.getItem(name, operationOptions)])
      if (expiresAt !== undefined && expiresAt <= Date.now()) {
        if (!(await checkLive(key, name)).alive) return null
        const fresh = await base.getItem(name, operationOptions)
        if (fresh instanceof Error) throw fresh
        return fresh
      }
      if (value instanceof Error) throw value
      return value
    },
    getItemRaw: async (key, operationOptions) => {
      const name = await itemFileName(key)
      const [expiresAt, value] = await Promise.all([readExpiry(key), base.getItemRaw?.(name, operationOptions)])
      if (expiresAt !== undefined && expiresAt <= Date.now()) {
        if (!(await checkLive(key, name)).alive) return null
        const fresh = await base.getItemRaw?.(name, operationOptions)
        if (fresh instanceof Error) throw fresh
        return fresh
      }
      if (value instanceof Error) throw value
      return value
    },
    getItems: (items, commonOptions) => mapWithLimit(items, kvBatchConcurrency, async item => ({
      key: item.key,
      value: await driver.getItem(item.key, { ...commonOptions, ...item.options }),
    })),
    getMeta: async (key, operationOptions) => {
      const name = await itemFileName(key)
      const [expiresAt, meta] = await Promise.all([readExpiry(key), base.getMeta?.(name, operationOptions) ?? null])
      if (expiresAt !== undefined && expiresAt <= Date.now()) {
        if (!(await checkLive(key, name)).alive) return null
        return base.getMeta?.(name, operationOptions) ?? null
      }
      return meta
    },
    setItem: locked(async (key, value, operationOptions) => {
      await writeEntry(key, value, setExpiry(operationOptions), Reflect.get(Object(operationOptions), "metadata"), false, operationOptions)
    }),
    setItemRaw: locked(async (key, value, operationOptions) => {
      await writeEntry(key, value, setExpiry(operationOptions), Reflect.get(Object(operationOptions), "metadata"), true, operationOptions)
    }),
    setItems: async (items, commonOptions) => {
      if (items.length === 0) return
      const prepared = items.map((item) => {
        const merged = commonOptions || item.options ? { ...commonOptions, ...item.options } : undefined
        return {
          expiresAt: setExpiry(merged),
          key: item.key,
          metadata: Reflect.get(Object(merged), "metadata"),
          options: merged,
          value: item.value,
        }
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
            await writeEntry(entry.key, entry.value, entry.expiresAt, entry.metadata, false, entry.options)
          })
        })
      }
    },
    removeItem: locked(async (key, operationOptions) => {
      const name = await itemFileName(key)
      await base.removeItem?.(name, operationOptions)
      await forget(key, name)
    }),
    expiryItem: async (key) => {
      const name = await itemFileName(key)
      if (!await base.hasItem(name, {})) return undefined
      const status = await checkLive(key, name)
      if (!status.alive) return undefined
      try {
        if (!(await stat(join(root, name))).isFile()) return undefined
      }
      catch (error) {
        if (hasCode(error, "ENOENT")) return undefined
        throw error
      }
      return status.expiresAt ?? null
    },
    clear: (prefix = "") => queueUnderFolderLock(layout, async () => {
      const entries = await readdir(root).catch((error: unknown) => {
        if (hasCode(error, "ENOENT")) return []
        throw error
      })
      for (const entry of entries) {
        const key = await keyOfEntry(entry)
        if (key !== undefined && key.startsWith(prefix)) {
          await rm(join(root, entry), { force: true, recursive: true })
          await forget(key, entry)
        }
      }
    }, "single"),
    hasItem: async (key, operationOptions) => {
      const name = await itemFileName(key)
      if (!await base.hasItem(name, operationOptions)) return false
      if (!(await checkLive(key, name)).alive) return false
      try {
        return (await stat(join(root, name))).isFile()
      }
      catch (error) {
        if (hasCode(error, "ENOENT")) return false
        throw error
      }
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

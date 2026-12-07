import { createHash, randomUUID } from "node:crypto"
import { link, lstat, mkdir, mkdtemp, opendir, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises"
import { basename, join, relative, resolve, sep } from "node:path"

import type { TransactionOptions } from "unstorage"
import createDriver from "unstorage/drivers/fs-lite"
import { lock } from "proper-lockfile"

import type { KVItemDetails, KVMetadata, KVPageOptions, ResolvedFsLiteKVStoreConfig } from "../types.ts"
import type { KVRuntimeDriver } from "./driver.ts"
import { kvErrorDiagnostics } from "../error-diagnostics.ts"
import { createKVContinuations } from "./continuations.ts"

const temporaryFile = /^\.unstorage-tmp-[\da-z-]+$/
const layoutRecord = /^\.unstorage-tmp-vitehub-layout-v1(?:-\d+)?$/
const layoutRecordName = ".unstorage-tmp-vitehub-layout-v1"
const layoutMarkerName = ".unstorage-tmp-vitehub-record"
const keyPrefix = "key-"
const canonicalInteger = /^(?:0|-?[1-9]\d{0,15})$/
const lockRetries = { retries: 100, minTimeout: 20, maxTimeout: 100 }

function fileName(key: string): string {
  const name = keyPrefix + key.replace(/[%:]/g, encodeURIComponent)
  return name.endsWith("..") ? `${name.slice(0, -1)}%2E` : name
}

function keyOf(name: string): string | undefined {
  if (!name.startsWith(keyPrefix)) return
  const key = name.slice(keyPrefix.length).replace(/%(?:25|3A|2E)/g, decodeURIComponent)
  return fileName(key) === name ? key : undefined
}

function hasCode(error: unknown, ...codes: string[]): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code)
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  }
  catch (error) {
    if (hasCode(error, "ENOENT")) return false
    throw error
  }
}

async function migrateKeys(root: string): Promise<string> {
  await mkdir(root, { recursive: true })
  let recordPath = ""
  let layout = ""
  const candidates: string[] = []
  while (!layout) {
    const entries = await readdir(root, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile() || !layoutRecord.test(entry.name)) continue
      const path = join(root, entry.name)
      const value = await readFile(path, "utf8").catch((error: unknown) => {
        if (hasCode(error, "ENOENT")) return ""
        throw error
      })
      if (!/^\.unstorage-tmp-vitehub-migration-[a-z\d]{6}$/i.test(value)) continue
      const identity = await Promise.all([lstat(path), lstat(join(root, value, layoutMarkerName))]).catch((error: unknown) => {
        if (hasCode(error, "ENOENT", "ENOTDIR")) return undefined
        throw error
      })
      if (!identity) continue
      const [record, marker] = identity
      if (!record.isFile() || !marker.isFile() || record.dev !== marker.dev || record.ino !== marker.ino) continue
      recordPath = path
      layout = join(root, value)
      break
    }
    if (layout) break
    let name = layoutRecordName
    for (let suffix = 1; entries.some(entry => entry.name === name); suffix++) name = `${layoutRecordName}-${suffix}`
    const candidate = await mkdtemp(join(root, ".unstorage-tmp-vitehub-migration-"))
    candidates.push(candidate)
    const temporary = join(root, `.unstorage-tmp-${randomUUID()}`)
    try {
      await writeFile(temporary, basename(candidate))
      await link(temporary, join(candidate, layoutMarkerName))
      await link(temporary, join(root, name))
      layout = candidate
      recordPath = join(root, name)
    }
    catch (error) {
      if (!hasCode(error, "EEXIST", "ENOENT")) throw error
    }
    finally {
      await rm(temporary, { force: true })
    }
  }
  const release = await lock(layout, { lockfilePath: join(layout, "lock"), retries: lockRetries })
  try {
    for (const candidate of candidates) {
      if (candidate !== layout) await rm(candidate, { force: true, recursive: true })
    }
    const complete = join(layout, "complete")
    if (await exists(complete)) return layout
    const legacy = join(layout, "legacy")
    await mkdir(legacy, { recursive: true })
    const staged = join(layout, "staged")
    if (!await exists(staged)) {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (entry.name === basename(layout) || join(root, entry.name) === recordPath) continue
        if (!entry.isDirectory() && (!entry.isFile() || (temporaryFile.test(entry.name) && !layoutRecord.test(entry.name)))) continue
        await rename(join(root, entry.name), join(legacy, entry.name))
      }
      await writeFile(staged, "")
    }
    for (const file of await readdir(legacy, { recursive: true, withFileTypes: true })) {
      if (!file.isFile() || (temporaryFile.test(file.name) && !layoutRecord.test(file.name))) continue
      const path = join(file.parentPath, file.name)
      const destination = join(root, fileName(relative(legacy, path).split(sep).join(":")))
      try {
        await link(path, destination)
      }
      catch (error) {
        if (!hasCode(error, "EEXIST")) throw error
        const source = await lstat(path)
        const target = await lstat(destination)
        if (!target.isFile() || target.dev !== source.dev || target.ino !== source.ino) throw error
      }
    }
    await writeFile(complete, "")
    await rm(legacy, { force: true, recursive: true })
    return layout
  }
  finally {
    await release()
  }
}

interface LockedTask {
  mode: "batch" | "single"
  runAndReturnSettle(): Promise<() => void>
  fail(error: unknown): void
}

const maxTasksPerLock = 100
const folderQueues = new Map<string, LockedTask[]>()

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

function ttlMilliseconds(ttl: number): number {
  if (!Number.isFinite(ttl) || ttl <= 0) throw kvErrorDiagnostics.KV_INVALID_TTL()
  const ms = Math.ceil(ttl * 1000)
  if (!Number.isSafeInteger(ms)) throw kvErrorDiagnostics.KV_INVALID_TTL()
  return ms
}

function setExpiry(options: { ttl?: number } | undefined): number | undefined {
  const ttl = options?.ttl
  if (ttl === undefined || ttl === 0) return
  return Date.now() + ttlMilliseconds(ttl)
}

export default async function createFsLiteKVDriver(options: ResolvedFsLiteKVStoreConfig): Promise<KVRuntimeDriver> {
  const root = resolve(options.base)
  const layout = await migrateKeys(root)
  const expiries = join(layout, "expires")
  const metadataFolder = join(layout, "metadata")
  const digest = (key: string) => createHash("sha256").update(key).digest("hex")
  const expiryPath = (key: string) => join(expiries, digest(key))
  const metadataPath = (key: string) => join(metadataFolder, digest(key))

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
    await mkdir(metadataFolder, { recursive: true })
    const temporary = join(metadataFolder, `.tmp-${randomUUID()}`)
    await writeFile(temporary, JSON.stringify(metadata))
    await rename(temporary, metadataPath(key))
  }

  async function forget(key: string): Promise<void> {
    await rm(expiryPath(key), { force: true })
    await rm(metadataPath(key), { force: true })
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
    await mkdir(expiries, { recursive: true })
    const temporary = join(expiries, `.tmp-${randomUUID()}`)
    await writeFile(temporary, String(expiresAt))
    await rename(temporary, expiryPath(key))
  }

  async function live(key: string): Promise<boolean> {
    const expiresAt = await readExpiry(key)
    if (expiresAt === undefined || expiresAt > Date.now()) return true
    await rm(join(root, fileName(key)), { force: true })
    await forget(key)
    return false
  }

  const base = createDriver(options)
  const locked = <Args extends unknown[], Result>(operation: (...args: Args) => Promise<Result>) => (...args: Args): Promise<Result> => synchronized(() => operation(...args))

  const hasLiveItem = async (key: string, operationOptions: TransactionOptions): Promise<boolean> => {
    if (!await base.hasItem(fileName(key), operationOptions)) return false
    if (!await live(key)) return false
    try {
      return (await stat(join(root, fileName(key)))).isFile()
    }
    catch (error) {
      if (hasCode(error, "ENOENT")) return false
      throw error
    }
  }

  async function readLiveText(key: string): Promise<string | null> {
    if (!await live(key)) return null
    const value: unknown = await base.getItem(fileName(key), {})
    if (value instanceof Error) throw value
    return typeof value === "string" ? value : null
  }
  async function deleteKey(key: string): Promise<void> {
    await unlink(join(root, fileName(key)))
    await forget(key)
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
      if (entry.name === basename(layout) || layoutRecord.test(entry.name)) continue
      yield entry.isFile() ? keyOf(entry.name) : undefined
    }
  }

  async function liveKeys(candidates: readonly (string | undefined)[]): Promise<string[]> {
    const keys: string[] = []
    for (let start = 0; start < candidates.length; start += maxTasksPerLock) {
      await queueUnderFolderLock(layout, async () => {
        for (const key of candidates.slice(start, start + maxTasksPerLock)) {
          if (key !== undefined && await live(key)) keys.push(key)
        }
      }, "single")
    }
    return keys
  }

  const expired = () => kvErrorDiagnostics.KV_INVALID_CURSOR({ problem: "expired" })
  const continuations = createKVContinuations<AsyncGenerator<string | undefined>>({
    expired,
    release: iterator => iterator.return(undefined),
  })

  const driver: KVRuntimeDriver = {
    ...base,
    getItem: locked(async (key, operationOptions) => {
      if (!await live(key)) return null
      const value = await base.getItem(fileName(key), operationOptions)
      if (value instanceof Error) throw value
      return value
    }),
    getItemRaw: locked(async (key, operationOptions) => {
      if (!await live(key)) return null
      const value = await base.getItemRaw?.(fileName(key), operationOptions)
      if (value instanceof Error) throw value
      return value
    }),
    getMeta: locked(async (key, operationOptions) => await live(key) ? base.getMeta?.(fileName(key), operationOptions) ?? null : null),
    setItem: locked(async (key, value, operationOptions) => {
      await writeExpiry(key, setExpiry(operationOptions))
      await writeMetadata(key, Reflect.get(Object(operationOptions), "metadata"))
      return base.setItem?.(fileName(key), value, operationOptions)
    }),
    setItemRaw: locked(async (key, value, operationOptions) => {
      await writeExpiry(key, setExpiry(operationOptions))
      await writeMetadata(key, Reflect.get(Object(operationOptions), "metadata"))
      return base.setItemRaw?.(fileName(key), value, operationOptions)
    }),
    removeItem: locked(async (key, operationOptions) => {
      await forget(key)
      await base.removeItem?.(fileName(key), operationOptions)
    }),
    expiryItem: locked(async (key) => {
      if (!await hasLiveItem(key, {})) return undefined
      return await readExpiry(key) ?? null
    }),
    clear: (prefix = "") => queueUnderFolderLock(layout, async () => {
      const entries = await readdir(root).catch((error: unknown) => {
        if (hasCode(error, "ENOENT")) return []
        throw error
      })
      for (const entry of entries) {
        const key = keyOf(entry)
        if (key !== undefined && key.startsWith(prefix)) {
          await rm(join(root, entry), { force: true, recursive: true })
          await forget(key)
        }
      }
    }, "single"),
    hasItem: locked(hasLiveItem),
    setIfAbsentItem: locked(async (key, value, ttl) => {
      const expiresAt = ttl === undefined ? undefined : Date.now() + ttlMilliseconds(ttl)
      if (await hasLiveItem(key, {})) return false
      const path = join(root, fileName(key))
      await mkdir(root, { recursive: true })
      const temporary = join(root, `.unstorage-tmp-${randomUUID()}`)
      await writeFile(temporary, value, "utf8")
      try {
        await link(temporary, path)
        await writeExpiry(key, expiresAt)
        return true
      }
      catch (error) {
        if (hasCode(error, "EEXIST") && (await stat(path)).isFile()) return false
        throw error
      }
      finally {
        await rm(temporary, { force: true })
      }
    }),
    getAndDeleteItem: locked(async (key) => {
      const text = await readLiveText(key)
      if (text === null) return null
      await deleteKey(key)
      return text
    }),
    incrementItem: locked(async (key, ttl, by = 1) => {
      const expiresAt = ttl === undefined ? undefined : Date.now() + ttlMilliseconds(ttl)
      const text = await readLiveText(key)
      const counter = text === null ? 0 : canonicalInteger.test(text) ? Number(text) : Number.NaN
      const next = counter + by
      if (!Number.isSafeInteger(next)) throw kvErrorDiagnostics.KV_INVALID_COUNTER()
      const temporary = join(root, `.unstorage-tmp-${randomUUID()}`)
      try {
        await writeFile(temporary, String(next))
        if (text === null) await writeExpiry(key, expiresAt)
        await rename(temporary, join(root, fileName(key)))
      }
      finally {
        await rm(temporary, { force: true })
      }
      return next
    }),
    deleteIfEqualsItem: locked(async (key, expected) => {
      if (await readLiveText(key) !== expected) return false
      await deleteKey(key)
      return true
    }),
    getKeys: async () => {
      const candidates: (string | undefined)[] = []
      for await (const key of walk()) candidates.push(key)
      return await liveKeys(candidates)
    },
    dispose: async () => {
      try { await continuations.dispose() }
      finally { await base.dispose?.() }
    },
    listKeys: async ({ cursor, limit, prefix = "" }: KVPageOptions) => {
      const iterator = cursor ? continuations.take(cursor) : walk()
      if (!iterator) throw expired()
      const candidates: (string | undefined)[] = []
      let finished = false
      while (candidates.length < limit) {
        const entry = await iterator.next()
        if (entry.done) {
          finished = true
          break
        }
        candidates.push(entry.value)
      }
      const checked = await liveKeys(candidates).catch(async (error: unknown) => {
        await iterator.return(undefined)
        throw error
      })
      const keys = checked.filter(key => key.startsWith(prefix))
      const details = new Map<string, KVItemDetails>()
      for (const key of keys) {
        const [expiresAt, metadata] = await Promise.all([readExpiry(key), readMetadata(key)])
        if (expiresAt !== undefined || metadata !== undefined) details.set(key, { ...expiresAt === undefined ? {} : { expiresAt }, ...metadata === undefined ? {} : { metadata } })
      }
      const found = details.size === 0 ? { keys } : { keys, details }
      return finished ? found : { ...found, cursor: await continuations.retain(iterator) }
    },
  }
  return driver
}

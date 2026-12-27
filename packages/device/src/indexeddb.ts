import type { DeviceChannel, DeviceMessage, DeviceMeta, DeviceStorage, StoredEntry } from "./storage.ts"

const databaseName = "vitehub-device"
const format = 4
const metaKey = "device"
const statsKey = "stats"
const ageIndex = "age"
const channelName = "vitehub-device"

type AgeKey = [storedAt: number, bytes: number, expiresAt: number]

interface StatsRows {
  keys: string[]
  storedAt: Float64Array
  bytes: Float64Array
  expiresAt: Float64Array
}

interface DeviceStats {
  totalBytes: number
  minExpiresAt: number
  rows: StatsRows
}

function emptyStats(): DeviceStats {
  return {
    totalBytes: 0,
    minExpiresAt: Infinity,
    rows: {
      keys: [],
      storedAt: new Float64Array(0),
      bytes: new Float64Array(0),
      expiresAt: new Float64Array(0),
    },
  }
}

function isDeviceStats(value: unknown): value is DeviceStats {
  if (!value || typeof value !== "object") return false
  const totalBytes: unknown = Reflect.get(value, "totalBytes")
  const minExpiresAt: unknown = Reflect.get(value, "minExpiresAt")
  const rows: unknown = Reflect.get(value, "rows")
  if (typeof totalBytes !== "number" || typeof minExpiresAt !== "number" || !rows || typeof rows !== "object") return false
  const keys: unknown = Reflect.get(rows, "keys")
  const storedAt: unknown = Reflect.get(rows, "storedAt")
  const bytes: unknown = Reflect.get(rows, "bytes")
  const expiresAt: unknown = Reflect.get(rows, "expiresAt")
  return Array.isArray(keys)
    && storedAt instanceof Float64Array
    && bytes instanceof Float64Array
    && expiresAt instanceof Float64Array
    && storedAt.length === keys.length
    && bytes.length === keys.length
    && expiresAt.length === keys.length
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new DOMException("The IndexedDB transaction was aborted.", "AbortError"))
    transaction.onerror = () => reject(transaction.error ?? new DOMException("The IndexedDB transaction failed.", "UnknownError"))
  })
}

/**
 * Opens the IndexedDB storage. It rejects when the browser has no IndexedDB or refuses it, such as a sandboxed frame or
 * some private windows. `indexedDB.open()` can throw at once, and the promise turns that into a rejection.
 */
export function openIndexedDB(): Promise<DeviceStorage> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, format)
    request.onupgradeneeded = (event) => {
      if (event.oldVersion === 3) {
        request.transaction!.objectStore("meta").delete(statsKey)
        return
      }
      const database = request.result
      for (const name of Array.from(database.objectStoreNames)) database.deleteObjectStore(name)
      database.createObjectStore("meta")
      database.createObjectStore("entries", { keyPath: "key" }).createIndex(ageIndex, ["storedAt", "bytes", "expiresAt"])
    }
    request.onsuccess = () => {
      const database = request.result
      database.onversionchange = () => database.close()
      resolve(indexedDBStorage(database))
    }
    request.onerror = () => reject(request.error)
  })
}

function seedAndTrim(entries: IDBObjectStore, metas: IDBObjectStore, maxBytes: number, now: number): void {
  const keys: string[] = []
  const storedAtList: number[] = []
  const bytesList: number[] = []
  const expiresAtList: number[] = []
  let totalBytes = 0
  const cursor = entries.index(ageIndex).openKeyCursor()
  cursor.onsuccess = () => {
    const row = cursor.result
    if (row) {
      // SAFETY: the key of the age index is `[storedAt, bytes, expiresAt]`.
      const [storedAt, bytes, expiresAt] = row.key as AgeKey
      if (expiresAt <= now) entries.delete(row.primaryKey)
      else {
        keys.push(String(row.primaryKey))
        storedAtList.push(storedAt)
        bytesList.push(bytes)
        expiresAtList.push(expiresAt)
        totalBytes += bytes
      }
      return row.continue()
    }
    let start = 0
    while (start < keys.length && totalBytes > maxBytes) {
      entries.delete(keys[start]!)
      totalBytes -= bytesList[start]!
      start++
    }
    const count = keys.length - start
    const keptKeys = start ? keys.slice(start) : keys
    const storedAt = new Float64Array(count)
    const bytes = new Float64Array(count)
    const expiresAt = new Float64Array(count)
    let minExpiresAt = Infinity
    for (let i = 0; i < count; i++) {
      storedAt[i] = storedAtList[start + i]!
      bytes[i] = bytesList[start + i]!
      const exp = expiresAtList[start + i]!
      expiresAt[i] = exp
      if (exp < minExpiresAt) minExpiresAt = exp
    }
    metas.put({ totalBytes, minExpiresAt, rows: { keys: keptKeys, storedAt, bytes, expiresAt } } satisfies DeviceStats, statsKey)
  }
}

function applyWithStats(
  entries: IDBObjectStore,
  metas: IDBObjectStore,
  stats: DeviceStats,
  puts: StoredEntry[],
  deletes: string[],
  maxBytes: number,
  now: number,
): void {
  let { totalBytes, minExpiresAt } = stats
  let { keys, storedAt, bytes, expiresAt } = stats.rows
  let len = keys.length

  const useIndex = deletes.length + puts.length > 4 && len > 0
  let indexByKey: Map<string, number> | undefined
  if (useIndex) {
    indexByKey = new Map()
    for (let i = 0; i < len; i++) indexByKey.set(keys[i]!, i)
  }

  for (const key of deletes) {
    entries.delete(key)
    const idx = indexByKey ? (indexByKey.get(key) ?? -1) : keys.indexOf(key)
    if (idx !== -1) {
      totalBytes -= bytes[idx]!
      len--
      const lastKey = keys.pop()!
      if (idx < len) {
        keys[idx] = lastKey
        storedAt[idx] = storedAt[len]!
        bytes[idx] = bytes[len]!
        expiresAt[idx] = expiresAt[len]!
        indexByKey?.set(lastKey, idx)
      }
      indexByKey?.delete(key)
    }
  }

  let added: StoredEntry[] | undefined
  let addedIndex: Map<string, number> | undefined
  for (const entry of puts) {
    entries.put(entry)
    const idx = indexByKey ? (indexByKey.get(entry.key) ?? -1) : keys.indexOf(entry.key)
    if (idx !== -1) {
      totalBytes += entry.bytes - bytes[idx]!
      storedAt[idx] = entry.storedAt
      bytes[idx] = entry.bytes
      expiresAt[idx] = entry.expiresAt
      if (entry.expiresAt < minExpiresAt) minExpiresAt = entry.expiresAt
      continue
    }
    const existingAdded = addedIndex?.get(entry.key)
    if (existingAdded !== undefined) {
      const prev = added![existingAdded]!
      totalBytes += entry.bytes - prev.bytes
      added![existingAdded] = entry
      if (entry.expiresAt < minExpiresAt) minExpiresAt = entry.expiresAt
      continue
    }
    added ??= []
    if (puts.length > 1) {
      addedIndex ??= new Map()
      addedIndex.set(entry.key, added.length)
    }
    added.push(entry)
    totalBytes += entry.bytes
    if (entry.expiresAt < minExpiresAt) minExpiresAt = entry.expiresAt
  }

  if (added) {
    const nextLen = len + added.length
    const nextStoredAt = new Float64Array(nextLen)
    const nextBytes = new Float64Array(nextLen)
    const nextExpiresAt = new Float64Array(nextLen)
    if (len) {
      nextStoredAt.set(storedAt.subarray(0, len))
      nextBytes.set(bytes.subarray(0, len))
      nextExpiresAt.set(expiresAt.subarray(0, len))
    }
    keys.length = len
    for (let i = 0; i < added.length; i++) {
      const entry = added[i]!
      keys.push(entry.key)
      nextStoredAt[len + i] = entry.storedAt
      nextBytes[len + i] = entry.bytes
      nextExpiresAt[len + i] = entry.expiresAt
    }
    storedAt = nextStoredAt
    bytes = nextBytes
    expiresAt = nextExpiresAt
    len = nextLen
  }

  if (len === 0) {
    metas.put(emptyStats(), statsKey)
    return
  }

  if (totalBytes <= maxBytes && minExpiresAt > now) {
    if (len < storedAt.length) {
      keys.length = len
      storedAt = storedAt.slice(0, len)
      bytes = bytes.slice(0, len)
      expiresAt = expiresAt.slice(0, len)
    }
    metas.put({ totalBytes, minExpiresAt, rows: { keys, storedAt, bytes, expiresAt } } satisfies DeviceStats, statsKey)
    return
  }

  if (minExpiresAt <= now) {
    for (let i = len - 1; i >= 0; i--) {
      if (expiresAt[i]! <= now) {
        entries.delete(keys[i]!)
        totalBytes -= bytes[i]!
        len--
        const lastKey = keys.pop()!
        if (i < len) {
          keys[i] = lastKey
          storedAt[i] = storedAt[len]!
          bytes[i] = bytes[len]!
          expiresAt[i] = expiresAt[len]!
        }
      }
    }
  }

  if (totalBytes > maxBytes && len > 0) {
    const order = Array.from({ length: len }, (_, i) => i).sort((a, b) =>
      storedAt[a]! - storedAt[b]!
      || bytes[a]! - bytes[b]!
      || expiresAt[a]! - expiresAt[b]!
      || (keys[a]! < keys[b]! ? -1 : keys[a]! > keys[b]! ? 1 : 0))
    let start = 0
    while (start < len && totalBytes > maxBytes) {
      const i = order[start++]!
      entries.delete(keys[i]!)
      totalBytes -= bytes[i]!
    }
    const nextLen = len - start
    const keptKeys: string[] = Array.from({ length: nextLen })
    const nextStoredAt = new Float64Array(nextLen)
    const nextBytes = new Float64Array(nextLen)
    const nextExpiresAt = new Float64Array(nextLen)
    minExpiresAt = Infinity
    for (let j = 0; j < nextLen; j++) {
      const i = order[start + j]!
      keptKeys[j] = keys[i]!
      nextStoredAt[j] = storedAt[i]!
      nextBytes[j] = bytes[i]!
      const exp = expiresAt[i]!
      nextExpiresAt[j] = exp
      if (exp < minExpiresAt) minExpiresAt = exp
    }
    metas.put({ totalBytes, minExpiresAt, rows: { keys: keptKeys, storedAt: nextStoredAt, bytes: nextBytes, expiresAt: nextExpiresAt } } satisfies DeviceStats, statsKey)
    return
  }

  minExpiresAt = Infinity
  for (let i = 0; i < len; i++) {
    const exp = expiresAt[i]!
    if (exp < minExpiresAt) minExpiresAt = exp
  }
  if (len < storedAt.length) {
    keys.length = len
    storedAt = storedAt.slice(0, len)
    bytes = bytes.slice(0, len)
    expiresAt = expiresAt.slice(0, len)
  }
  metas.put({ totalBytes, minExpiresAt, rows: { keys, storedAt, bytes, expiresAt } } satisfies DeviceStats, statsKey)
}

function indexedDBStorage(database: IDBDatabase): DeviceStorage {
  return {
    async read() {
      const transaction = database.transaction(["meta", "entries"], "readonly")
      const meta = transaction.objectStore("meta").get(metaKey)
      const entries = transaction.objectStore("entries").index(ageIndex).getAll()
      await done(transaction)
      return { meta: meta.result as DeviceMeta | undefined, entries: entries.result as StoredEntry[] }
    },
    async reset(meta, expected) {
      const transaction = database.transaction(["meta", "entries"], "readwrite")
      const metas = transaction.objectStore("meta")
      const current = metas.get(metaKey)
      let found: DeviceMeta | undefined
      current.onsuccess = () => {
        found = current.result as DeviceMeta | undefined
        if (found?.generation !== expected) return
        transaction.objectStore("entries").clear()
        metas.put(meta, metaKey)
        metas.put(emptyStats(), statsKey)
      }
      await done(transaction)
      return found
    },
    async write(meta, { puts, deletes, maxBytes, now }) {
      const transaction = database.transaction(["meta", "entries"], "readwrite")
      const metas = transaction.objectStore("meta")
      const entries = transaction.objectStore("entries")
      const current = metas.get(metaKey)
      let found: DeviceMeta | undefined
      current.onsuccess = () => {
        found = current.result as DeviceMeta | undefined
        if (found?.generation !== meta.generation || found.account !== meta.account || found.version !== meta.version) return
        const currentStats = metas.get(statsKey)
        currentStats.onsuccess = () => {
          const stats = currentStats.result
          if (!isDeviceStats(stats)) {
            for (const key of deletes) entries.delete(key)
            for (const entry of puts) entries.put(entry)
            seedAndTrim(entries, metas, maxBytes, now)
            return
          }
          applyWithStats(entries, metas, stats, puts, deletes, maxBytes, now)
        }
      }
      await done(transaction)
      return found
    },
    async clear(generation) {
      const transaction = database.transaction(["meta", "entries"], "readwrite")
      transaction.objectStore("entries").clear()
      const metas = transaction.objectStore("meta")
      metas.put(emptyStats(), statsKey)
      const current = metas.get(metaKey)
      let next: DeviceMeta | undefined
      current.onsuccess = () => {
        const found = current.result as DeviceMeta | undefined
        if (!found) return
        next = { ...found, generation }
        metas.put(next, metaKey)
      }
      await done(transaction)
      return next
    },
    close: () => database.close(),
  }
}

function isMeta(value: unknown): value is DeviceMeta {
  if (!value || typeof value !== "object") return false
  const account: unknown = Reflect.get(value, "account")
  return (account === null || typeof account === "string") && typeof Reflect.get(value, "version") === "string" && typeof Reflect.get(value, "generation") === "string"
}

function isDeviceMessage(value: unknown): value is DeviceMessage {
  if (!value || typeof value !== "object") return false
  const meta: unknown = Reflect.get(value, "meta")
  if (meta !== undefined && !isMeta(meta)) return false
  const type: unknown = Reflect.get(value, "type")
  if (type === "clear") return true
  const account: unknown = Reflect.get(value, "account")
  return type === "account" && (account === null || typeof account === "string")
}

/** The tabs of the browser, through a BroadcastChannel. Without one, each tab works alone. */
export function browserChannel(): DeviceChannel {
  if (typeof BroadcastChannel !== "function") return { post: () => undefined, receive: () => () => undefined }
  const channel = new BroadcastChannel(channelName)
  return {
    post: message => channel.postMessage(message),
    receive(listener) {
      const onMessage = (event: MessageEvent<unknown>) => {
        if (isDeviceMessage(event.data)) listener(event.data)
      }
      channel.addEventListener("message", onMessage)
      return () => channel.removeEventListener("message", onMessage)
    },
  }
}

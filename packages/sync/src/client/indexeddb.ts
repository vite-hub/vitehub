import { resultLifetime, storageLost } from "./storage.ts"

import type { SyncKey, SyncRow } from "../protocol.ts"
import type { SyncMeta, SyncQueuedWrite, SyncStorage, SyncStored, SyncWriteResult } from "./storage.ts"

const databaseName = "vitehub-sync"
const format = 5

interface MetaRecord extends SyncMeta {
  name: string
  next: number
}

interface RowRecord {
  name: string
  key: SyncKey
  order: number
  row: SyncRow
}

type OutboxRecord = SyncQueuedWrite & { store: string }

interface ResultRecord {
  id: string
  result: unknown
  at: number
}

function rowsOf(name: string): IDBKeyRange {
  return IDBKeyRange.bound([name], [name, []])
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error("The IndexedDB transaction was aborted."))
    transaction.onerror = () => reject(transaction.error ?? new Error("The IndexedDB transaction failed."))
  })
}

function openDatabase(onLost: () => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, format)
    request.onupgradeneeded = () => {
      const database = request.result
      for (const name of Array.from(database.objectStoreNames)) database.deleteObjectStore(name)
      database.createObjectStore("rows", { keyPath: ["name", "key"] })
      database.createObjectStore("meta", { keyPath: "name" })
      database.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true }).createIndex("store", "store")
      database.createObjectStore("results", { keyPath: "id" }).createIndex("at", "at")
    }
    request.onsuccess = () => {
      const database = request.result
      let open = true
      const lose = () => {
        if (!open) return
        open = false
        database.close()
        onLost()
      }
      database.onversionchange = lose
      database.onclose = lose
      resolve(database)
    }
    request.onerror = () => reject(request.error ?? new Error("IndexedDB did not open."))
    request.onblocked = () => reject(new Error("IndexedDB is blocked by another tab."))
  })
}

function readMeta(record: MetaRecord | undefined): SyncMeta | undefined {
  if (!record) return undefined
  return { scope: record.scope, key: record.key, cursor: record.cursor, account: record.account, version: record.version, defaults: record.defaults, ...(record.after === undefined ? {} : { after: record.after }) }
}

function readWrites(records: OutboxRecord[]): SyncQueuedWrite[] {
  return records.map(({ store: _store, ...write }) => write as SyncQueuedWrite)
}

/**
 * Sync storage in IndexedDB. When the database does not open, such as in some private windows, it uses `fallback`
 * and `persisted` becomes `false`.
 */
function createIndexedDBStorage(fallback: () => SyncStorage): SyncStorage {
  let persisted = true
  let epoch = 0
  let opening: Promise<IDBDatabase | SyncStorage> | undefined

  function lost(): void {
    opening = undefined
    epoch++
  }

  function open(): Promise<IDBDatabase | SyncStorage> {
    opening ??= openDatabase(lost).catch(() => {
      persisted = false
      return fallback()
    })
    return opening
  }

  async function read(id: string, withRows: boolean): Promise<SyncStored> {
    const database = await open()
    if (!(database instanceof IDBDatabase)) return withRows ? database.read(id) : { ...await database.readQueue(id), rows: [] }
    const transaction = database.transaction(["rows", "meta", "outbox"], "readonly")
    const meta = transaction.objectStore("meta").get(id)
    const rows = withRows ? transaction.objectStore("rows").getAll(rowsOf(id)) : undefined
    const outbox = transaction.objectStore("outbox").index("store").getAll(id)
    await done(transaction)
    const stored = readMeta(meta.result as MetaRecord | undefined)
    const records = stored ? (rows?.result ?? []) as RowRecord[] : []
    return {
      meta: stored,
      rows: records.sort((a, b) => a.order - b.order).map(record => [record.key, record.row]),
      writes: readWrites(outbox.result as OutboxRecord[]),
    }
  }

  return {
    get persisted() {
      return persisted
    },
    get epoch() {
      return epoch
    },
    read: id => read(id, true),
    async readQueue(id) {
      const { meta, writes } = await read(id, false)
      return { meta, writes }
    },
    async write(id, change) {
      const database = await open()
      if (change.epoch !== undefined && change.epoch !== epoch) throw storageLost
      if (!(database instanceof IDBDatabase)) return database.write(id, change)
      const transaction = database.transaction(["rows", "meta", "outbox", "results"], "readwrite")
      const rows = transaction.objectStore("rows")
      const metaStore = transaction.objectStore("meta")
      const outbox = transaction.objectStore("outbox")
      const result: SyncWriteResult = { seqs: [] }
      const current = metaStore.get(id)
      current.onsuccess = () => {
        const known = current.result as MetaRecord | undefined
        const reset = change.reset || !known
        let next = reset ? 0 : known.next
        if (reset) rows.delete(rowsOf(id))
        for (const key of change.delete ?? []) rows.delete([id, key])
        const puts = change.put ?? []
        const existing = reset ? [] : puts.map(([key]) => rows.get([id, key]))
        const finish = () => {
          puts.forEach(([key, row], index) => {
            const order = (existing[index]?.result as RowRecord | undefined)?.order ?? next++
            rows.put({ name: id, key, order, row } satisfies RowRecord)
          })
          const nextMeta = change.meta ?? (known ? readMeta(known) : undefined)
          if (nextMeta) metaStore.put({ ...nextMeta, name: id, next } satisfies MetaRecord)
        }
        const last = existing.at(-1)
        if (last) last.onsuccess = finish
        else finish()
      }
      for (const seq of change.remove ?? []) outbox.delete(seq)
      const updated = new Map(change.update?.map(write => [write.seq, write]))
      const claim = change.claim
      const claimable = new Set(claim?.seqs)
      const claimed: number[] = []
      if (claim) result.claimed = claimed
      for (const seq of new Set([...updated.keys(), ...claimable])) {
        const existing = outbox.get(seq)
        existing.onsuccess = () => {
          const write = existing.result as OutboxRecord | undefined
          if (!write || write.store !== id) return
          const update = updated.get(seq)
          if (claim && claimable.has(seq) && write.account === claim.from) {
            outbox.put({ ...update ?? write, account: claim.to, store: id } satisfies OutboxRecord)
            claimed.push(seq)
          }
          else if (update) outbox.put({ ...update, store: id } satisfies OutboxRecord)
        }
      }
      for (const [index, write] of (change.add ?? []).entries()) {
        const added = outbox.add({ ...write, store: id })
        added.onsuccess = () => {
          result.seqs[index] = added.result as number
        }
      }
      if (change.results?.length) {
        const results = transaction.objectStore("results")
        const now = Date.now()
        const expired = results.index("at").getAllKeys(IDBKeyRange.upperBound(now - resultLifetime))
        expired.onsuccess = () => {
          for (const key of expired.result) results.delete(key)
        }
        for (const [mutationId, value] of change.results) results.put({ id: mutationId, result: value, at: now } satisfies ResultRecord)
      }
      await done(transaction)
      return result
    },
    async takeResults(ids) {
      const database = await open()
      if (!(database instanceof IDBDatabase)) return database.takeResults(ids)
      const transaction = database.transaction("results", "readwrite")
      const results = transaction.objectStore("results")
      const found = new Map<string, unknown>()
      for (const mutationId of ids) {
        const existing = results.get(mutationId)
        existing.onsuccess = () => {
          const record = existing.result as ResultRecord | undefined
          if (!record) return
          found.set(mutationId, record.result)
          results.delete(mutationId)
        }
      }
      await done(transaction)
      return found
    },
    async queuedIds() {
      const database = await open()
      if (!(database instanceof IDBDatabase)) return database.queuedIds()
      const transaction = database.transaction("outbox", "readonly")
      const ids: string[] = []
      const scan = transaction.objectStore("outbox").index("store").openKeyCursor(null, "nextunique")
      scan.onsuccess = () => {
        const cursor = scan.result
        if (!cursor) return
        ids.push(String(cursor.key))
        cursor.continue()
      }
      await done(transaction)
      return ids
    },
    async clear(options) {
      const database = await open()
      if (!(database instanceof IDBDatabase)) return database.clear(options)
      const transaction = database.transaction(["rows", "meta", "outbox", "results"], "readwrite")
      for (const store of ["rows", "meta", "results"]) transaction.objectStore(store).clear()
      const outbox = transaction.objectStore("outbox")
      if (!options?.keepWrites) outbox.clear()
      else {
        const scan = outbox.openCursor()
        scan.onsuccess = () => {
          const cursor = scan.result
          if (!cursor) return
          if ((cursor.value as OutboxRecord).account === null) cursor.delete()
          cursor.continue()
        }
      }
      await done(transaction)
    },
  }
}

export { createIndexedDBStorage }

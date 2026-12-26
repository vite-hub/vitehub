/*
 * Resolves the Schedule storage for the active Database on each call.
 * A Worker can use this adapter before the D1 binding becomes available.
 */
import { lookupDrizzleDatabase as lookup } from "./idempotency.ts"
import { createDatabaseScheduleStorage } from "./runtime/schedule-storage.ts"

import type { ScheduleStorage } from "./runtime/schedule-storage.ts"

export type { ScheduleStorage } from "./runtime/schedule-storage.ts"

const storages = new WeakMap<object, ScheduleStorage>()

export interface UseScheduleStorageOptions {
  /** The Database that keeps the rows. Default: the default or only Database. */
  database?: string
}

/**
 * The storage that Schedule runs use on a host without a process, such as Cloudflare. The rows live in the table
 * `vitehub_schedule_kv` of a Database, which the first call creates. Each call looks the Database up, so a binding that
 * exists only inside a request works.
 */
export function useScheduleStorage(options: UseScheduleStorageOptions = {}): ScheduleStorage {
  const storage = (): ScheduleStorage => {
    const { db } = lookup(options.database)
    let value = storages.get(db)
    if (!value) {
      value = createDatabaseScheduleStorage(db)
      storages.set(db, value)
    }
    return value
  }
  return {
    delete: key => storage().delete(key),
    get: key => storage().get(key),
    getMany: keys => storage().getMany(keys),
    has: key => storage().has(key),
    keys: base => storage().keys(base),
    set: (key, value, setOptions) => storage().set(key, value, setOptions),
    setMany: entries => storage().setMany(entries),
  }
}

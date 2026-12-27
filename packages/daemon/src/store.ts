import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { literal, number, object, optional, parse, string, union } from "valibot"

import type { LeaseRecord } from "@vite-hub/runtime"

/** The deployment-wide status of a Daemon, as its holder last wrote it. */
export type DaemonStatus = "running" | "restarting" | "stopped"

/** What ViteHub keeps for one Daemon. Times are epoch milliseconds. */
export interface DaemonRecord {
  /** The JSON text of the state. */
  state?: string
  /** The instance id of the server that holds the Daemon. */
  holder?: string
  status: DaemonStatus
  startedAt?: number
  heartbeatAt?: number
  restarts: number
  lastError?: { message: string, at: number }
  /** When `vitehub daemon restart` asked the holder on another server to restart. */
  restartRequestedAt?: number
}

const daemonMetadataSchema = object({
  holder: optional(string()),
  status: union([literal("running"), literal("restarting"), literal("stopped")]),
  startedAt: optional(number()),
  heartbeatAt: optional(number()),
  restarts: number(),
  lastError: optional(object({ message: string(), at: number() })),
  restartRequestedAt: optional(number()),
})

const daemonRecordSchema = object({
  ...daemonMetadataSchema.entries,
  state: optional(string()),
})

export function parseDaemonMetadata(value: unknown): Omit<DaemonRecord, "state"> | undefined {
  return value === undefined ? undefined : parse(daemonMetadataSchema, value)
}

export function parseDaemonRecord(value: unknown): DaemonRecord | undefined {
  return value === undefined ? undefined : parse(daemonRecordSchema, value)
}

/** A change to a record. `null` clears a field. */
export type DaemonRecordPatch = { [Key in keyof DaemonRecord]?: DaemonRecord[Key] | (Key extends "status" | "restarts" ? never : null) }

/** Where ViteHub keeps Daemon records: the `vitehub_daemons` table, or one JSON file per Daemon. */
export interface DaemonStore {
  read(name: string): Promise<DaemonRecord | undefined>
  /** Reads the record without its `state` JSON payload. */
  readMetadata?(name: string): Promise<Omit<DaemonRecord, "state"> | undefined>
  write(name: string, patch: DaemonRecordPatch): Promise<void>
  /** Writes only if the given Lease still owns the record. Returns false if ownership was lost. */
  writeHeld?(name: string, patch: DaemonRecordPatch, lease: LeaseRecord): Promise<boolean>
  /**
   * Writes `heartbeatAt` only if the given Lease still owns the record, and returns whether the write succeeded along
   * with the current `restartRequestedAt`, without reading `state`.
   */
  heartbeat?(name: string, heartbeatAt: number, lease: LeaseRecord): Promise<{ written: boolean, restartRequestedAt?: number }>
  /** The store that writes in `tx`, a transaction of the Database of this store. Only a Database store has it. */
  inTransaction?(tx: unknown): DaemonStore
}

export function applyDaemonMetadataPatch(
  record: Omit<DaemonRecord, "state"> | undefined,
  patch: Omit<DaemonRecordPatch, "state">,
): Omit<DaemonRecord, "state"> {
  const next: Record<string, unknown> = { status: "stopped", restarts: 0, ...record }
  for (const [key, value] of Object.entries(patch)) {
    if (key === "state") continue
    if (value === null) delete next[key]
    else if (value !== undefined) next[key] = value
  }
  // SAFETY: `next` starts from daemon metadata and each patch key matches its metadata field type.
  return next as unknown as Omit<DaemonRecord, "state">
}

export function applyDaemonPatch(record: DaemonRecord | undefined, patch: DaemonRecordPatch): DaemonRecord {
  const next: Record<string, unknown> = { status: "stopped", restarts: 0, ...record }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete next[key]
    else if (value !== undefined) next[key] = value
  }
  // SAFETY: `next` starts from a record and each key of the patch is a record key with its value type.
  return next as unknown as DaemonRecord
}

/** The folder of the file store, relative to the working directory of the server. */
export const daemonDataDirectory = ".vitehub/data/daemons"

/**
 * One JSON file per Daemon in `.vitehub/data/daemons/<name>.json`, for an app without a Database. Writes replace the
 * file in one rename, so a crash leaves the old or the new record.
 */
export function createFileDaemonStore(directory = resolve(daemonDataDirectory)): DaemonStore {
  const queues = new Map<string, Promise<unknown>>()
  const file = (name: string) => join(directory, `${encodeURIComponent(name)}.json`)
  async function read(name: string): Promise<DaemonRecord | undefined> {
    try {
      return parse(daemonRecordSchema, JSON.parse(await readFile(file(name), "utf8")))
    }
    catch (error) {
      if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") return undefined
      throw error
    }
  }
  return {
    read,
    write(name, patch) {
      const write = (queues.get(name) ?? Promise.resolve()).catch(() => undefined).then(async () => {
        const next = applyDaemonPatch(await read(name), patch)
        await mkdir(directory, { recursive: true })
        const temporary = `${file(name)}.${process.pid}.tmp`
        await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`)
        await rename(temporary, file(name))
      })
      queues.set(name, write)
      return write
    },
  }
}

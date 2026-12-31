import { drizzle } from "drizzle-orm/d1"
import { drizzle as drizzleNodeSqlite } from "drizzle-orm/node-sqlite"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { withSqliteBatch } from "../../database/src/runtime/sqlite-batch.ts"
import { createDatabaseConnectionStore } from "../src/store.ts"
import { activityEvent, createD1Worker } from "./support/store.ts"

import type { Miniflare } from "miniflare"

const encryptionKeys = [new Uint8Array(32).fill(6)]
const state = { name: "mail", scopes: ["mail.read"], status: "connected" as const, updatedAt: "2026-09-30T00:00:00Z" }
const connectionSchema = [
  "vitehub_connection_approvals",
  "vitehub_connection_approvals_finished_created",
  "vitehub_connection_approvals_finished_sequence",
  "vitehub_connection_approvals_legacy_fetch",
  "vitehub_connection_approvals_name",
  "vitehub_connection_approvals_pending_actor",
  "vitehub_connection_approvals_pending_expires",
  "vitehub_connection_approvals_status",
  "vitehub_connection_approvals_status_name",
  "vitehub_connection_authorizations",
  "vitehub_connection_authorizations_expires_at",
  "vitehub_connection_authorizations_pending",
  "vitehub_connection_refresh_leases",
  "vitehub_connection_state",
]
const envSchema = ["vitehub_env_activity", "vitehub_env_activity_key", "vitehub_env_grants", "vitehub_env_secrets"]
const activityIndexes = ["vitehub_connections_activity_sequence", "vitehub_connections_activity_time"]
const fullSchema = [...connectionSchema, ...activityIndexes, ...envSchema].sort()

describe("Connection store schema on D1", () => {
  let worker: Miniflare
  let d1: Awaited<ReturnType<Miniflare["getD1Database"]>>
  beforeEach(async () => {
    worker = createD1Worker()
    d1 = await worker.getD1Database("DB")
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await worker.dispose()
  })

  function open(activityRetention?: false) {
    const trips: string[] = []
    const targets = new WeakMap<object, object>()
    const count = <T extends object>(target: T, name: string): T => {
      const counted = new Proxy(target, {
        get(_, property) {
          const value: unknown = Reflect.get(target, property)
          if (typeof value !== "function") return value
          return (...args: unknown[]) => {
            if (property === "prepare") return count(Reflect.apply(value, target, args) as object, String(args[0]).split(" ").slice(0, 2).join(" "))
            if (property === "bind") return count(Reflect.apply(value, target, args) as object, name)
            const statements = property === "batch" ? (args[0] as object[]).map(statement => targets.get(statement)!) : undefined
            trips.push(statements ? `batch ${statements.length}` : name)
            return Reflect.apply(value, target, statements ? [statements] : args) as unknown
          }
        },
      })
      targets.set(counted, target)
      return counted
    }
    const store = createDatabaseConnectionStore({ ...(activityRetention === false ? { activityRetention } : {}), db: drizzle(count(d1, "")), encryptionKeys })
    return { store, trips }
  }
  const names = async () => (await d1.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'vitehub_%' AND sql IS NOT NULL ORDER BY name").all<{ name: string }>()).results.map(row => row.name)

  it("creates the Connection tables, Env tables, and activity indexes in one round trip", async () => {
    const { store, trips } = open()
    await store.state.put(state)
    expect(trips).toEqual(["batch 20", "INSERT INTO"])
    expect(await names()).toEqual(fullSchema)
    expect(await store.secrets.inspect("connection/mail")).toBeUndefined()
    expect(trips.slice(2)).toEqual(["SELECT payload,"])
    await store.access.append(activityEvent({ id: "after-init" }))
    expect(trips.slice(3)).toEqual(["batch 2"])
  })

  it("omits the activity indexes when activity retention is false", async () => {
    const { store, trips } = open(false)
    await store.state.put(state)
    expect(trips).toEqual(["batch 18", "INSERT INTO"])
    expect(await names()).toEqual([...connectionSchema, ...envSchema])
  })

  it("starts on a migrated database in one round trip and keeps its rows", async () => {
    await open().store.state.put(state)
    const { store, trips } = open()
    expect(await store.state.get("mail")).toEqual(state)
    expect(trips).toEqual(["batch 20", "SELECT name,"])
  })

  it("adds the table and the index that an old database misses", async () => {
    const { store: old } = open()
    await old.state.put(state)
    await old.secrets.inspect("connection/mail")
    await d1.exec("DROP TABLE vitehub_connection_refresh_leases")
    await d1.exec("DROP TABLE vitehub_env_grants")
    await d1.exec("DROP INDEX vitehub_connection_approvals_status")
    const { store } = open()
    expect(await store.refreshLeases.claim({ expiresAt: 2, name: "mail", now: 1, owner: "a", revision: "r" })).toBe("acquired")
    expect(await store.state.get("mail")).toEqual(state)
    expect(await store.secrets.inspect("connection/mail")).toBeUndefined()
    expect(await names()).toEqual(fullSchema)
  })

  it("lets two stores start together on an empty database", async () => {
    const stores = [open().store, open().store]
    await Promise.all(stores.map((store, index) => store.state.put({ ...state, name: `mail-${index}` })))
    expect(await stores[0]!.state.get("mail-1")).toEqual({ ...state, name: "mail-1" })
    expect(await stores[1]!.state.get("mail-0")).toEqual({ ...state, name: "mail-0" })
  })

  it("changes nothing when a statement of the batch fails, and the next call tries again", async () => {
    await d1.exec("CREATE TABLE vitehub_connection_approvals_status (id TEXT)")
    const { store, trips } = open()
    await expect(store.state.put(state)).rejects.toThrow(/vitehub_connection_approvals_status/)
    expect(await names()).toEqual(["vitehub_connection_approvals_status"])
    await d1.exec("DROP TABLE vitehub_connection_approvals_status")
    await store.state.put(state)
    expect(trips).toEqual(["batch 20", "batch 18", "batch 20", "INSERT INTO"])
    expect(await store.state.get("mail")).toEqual(state)
  })

  it("falls back to core tables when the activity indexes fail, and retries them on the next prune", async () => {
    await d1.exec("CREATE TABLE vitehub_connections_activity_time (id TEXT)")
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { store, trips } = open()
    await store.access.append(activityEvent({ id: "first" }))
    expect(trips).toEqual(["batch 20", "batch 18", "INSERT INTO", "batch 2"])
    expect(warn).toHaveBeenCalledOnce()
    await d1.exec("DROP TABLE vitehub_connections_activity_time")
    await store.access.append(activityEvent({ id: "second" }))
    expect(trips.slice(4)).toEqual(["INSERT INTO", "batch 2", "DELETE FROM"])
    expect(await names()).toEqual(fullSchema)
    expect((await open(false).store.access.activity({ key: "connection/mail", limit: 10 })).map(event => event.id)).toEqual(["second", "first"])
  })
})

describe("Connection store schema on a sync SQLite database", () => {
  it("creates the tables on a database whose batch() takes queries that already ran", async () => {
    const store = createDatabaseConnectionStore({ db: withSqliteBatch(drizzleNodeSqlite(":memory:")), encryptionKeys })
    await store.state.put(state)
    await store.access.append(activityEvent({ id: "sync" }))
    expect(await store.state.get("mail")).toEqual(state)
  })
})

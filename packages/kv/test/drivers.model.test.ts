import { randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { destr } from "destr"
import fc from "fast-check"
import { normalizeKey } from "unstorage"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"

import { hostileJson, hostileKey, hostilePath, propertyRuns } from "../../internal/test-utils/property.ts"
import { kvKeyError, kvListPage, listKVKeys } from "../src/errors.ts"
import { createHostedKVStorage } from "../src/runtime/hosted-storage.ts"
import { cloudflareCapabilities, fsLiteCapabilities } from "../src/capabilities.ts"
import { createKVLock } from "../src/runtime/lock.ts"

import type { Client } from "@libsql/client"
import type { JsonValue } from "../../internal/test-utils/property.ts"
import type { RuntimeStorage } from "../src/runtime/hosted-storage.ts"
import type { KVLockAcquisition, ResolvedKVStoreConfig } from "../src/types.ts"

vi.setConfig({ hookTimeout: 120_000, testTimeout: 600_000 })

const clock = { now: Date.UTC(2026, 0, 1) }
const sqliteNow = "cast((julianday('now') - 2440587.5) * 86400000 as integer)"
const postgresNow = "(extract(epoch from statement_timestamp()) * 1000)::bigint"
const atClock = (sql: string) => sql.replaceAll(sqliteNow, String(clock.now)).replaceAll(postgresNow, `${clock.now}::bigint`)

const optInRuns = Boolean(process.env.VITEHUB_PROPERTY_RUNS?.trim())
const runs = (fast: number) => {
  const configured = propertyRuns()
  return { ...configured, numRuns: optInRuns ? configured.numRuns : fast }
}

const cleanups: (() => Promise<unknown>)[] = []
let root: string
let libsql: Client
let pglite: PGlite

beforeAll(async () => {
  vi.spyOn(Date, "now").mockImplementation(() => clock.now)
  root = await mkdtemp(join(tmpdir(), "vitehub-kv-model-"))
  libsql = createClient({ url: ":memory:" })
  pglite = new PGlite()
  cleanups.push(() => rm(root, { force: true, recursive: true }), async () => libsql.close(), () => pglite.close())
})

afterAll(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.reverse()) await cleanup()
})

interface Target {
  atomic: boolean
  minTtl: number
  name: string
  open(place: string): RuntimeStorage
}

const postgresConnectionUrl = Symbol.for("vitehub.database.postgres.connection-url")

function databaseStorage(place: string, db: object): RuntimeStorage {
  const store: ResolvedKVStoreConfig = { driver: "database", database: "default", namespace: `model-${place}` }
  return createHostedKVStorage({ store }, "default", async () => ({ default: { db } }))
}

const targets: Target[] = [
  {
    atomic: true,
    minTtl: 0,
    name: "fs-lite",
    open: place => createHostedKVStorage({ store: { driver: "fs-lite", base: join(root, place) } }),
  },
  {
    atomic: false,
    minTtl: 60,
    name: "cloudflare local",
    open: place => createHostedKVStorage({ store: { driver: "cloudflare", binding: "KV", localBase: join(root, place) } }),
  },
  {
    atomic: true,
    minTtl: 0,
    name: "database on libSQL",
    open: place => databaseStorage(place, { $client: { execute: (statement: { sql: string, args: (string | number | null)[] }) => libsql.execute({ sql: atClock(statement.sql), args: statement.args }) } }),
  },
  {
    atomic: true,
    minTtl: 0,
    name: "database on PGlite",
    open: place => databaseStorage(place, {
      $client: {
        exec: (sql: string) => pglite.exec(sql),
        query: (sql: string, params: unknown[]) => pglite.query(atClock(sql), params),
        transaction: () => { throw new Error("The KV driver runs one statement at a time.") },
      },
      [postgresConnectionUrl]: () => "postgres://localhost/model",
    }),
  },
]

type Value = JsonValue

const dataKeys = ["a", "a:b", "a:c", "ab", "b", "b:a"] as const
const lockKey = "lock:job"
const prefixes = ["", "a", "a:", "ab", "b", "l", "z"] as const

type Command =
  | { kind: "set", key: string, value: Value, ttl?: number }
  | { kind: "get" | "has" | "remove" | "getAndDelete", key: string }
  | { kind: "setIfAbsent", key: string, value: Value, ttl?: number }
  | { kind: "increment", key: string, ttl: number }
  | { kind: "deleteIfEquals", key: string, current: boolean, value: Value }
  | { kind: "list", prefix: string, limit?: number }
  | { kind: "clear", prefix: string }
  | { kind: "open", prefix: string, limit: number }
  | { kind: "page" }
  | { kind: "acquire", holder: number, ttl: number }
  | { kind: "release", holder: number }
  | { kind: "advance", ms: number }

const key = fc.constantFrom(...dataKeys)
const prefix = fc.constantFrom(...prefixes)
const ttl = fc.constantFrom(0.5, 1, 5, 60)
const value: fc.Arbitrary<Value> = fc.oneof(
  fc.string({ maxLength: 6 }),
  fc.integer({ min: -3, max: 3 }),
  fc.constantFrom(true, null, "12", "007", "-0"),
  fc.record({ n: fc.nat({ max: 9 }) }),
)
const holder = fc.nat({ max: 2 })

const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("set"), key, value, ttl: fc.option(ttl, { nil: undefined }) }, { requiredKeys: ["kind", "key", "value"] }), weight: 6 },
  { arbitrary: fc.record({ kind: fc.constantFrom("get", "has", "remove", "getAndDelete"), key }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant("setIfAbsent"), key, value, ttl: fc.option(ttl, { nil: undefined }) }, { requiredKeys: ["kind", "key", "value"] }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("increment"), key, ttl }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("deleteIfEquals"), key, current: fc.boolean(), value }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("list"), prefix, limit: fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }) }, { requiredKeys: ["kind", "prefix"] }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("clear"), prefix }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("open"), prefix, limit: fc.integer({ min: 1, max: 3 }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("page") }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant("acquire"), holder, ttl: fc.constantFrom(1, 5, 30) }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("release"), holder }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("advance"), ms: fc.constantFrom(1, 499, 500, 1_000, 5_000, 60_000, 3_600_000) }), weight: 4 },
)

function stringify(value: Value): string {
  return value !== null && typeof value === "object" ? JSON.stringify(value) : String(value)
}

const canonicalInteger = /^(?:0|-?[1-9]\d{0,15})$/

type Outcome = { value: unknown } | { error: string }

async function outcome(run: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await run() }
  }
  catch (error) {
    const code: unknown = Reflect.get(Object(error), "code")
    return { error: typeof code === "string" ? code : String(error) }
  }
}

interface Entry { text: string, expiresAt?: number }

interface Traversal {
  cursor?: string
  done: boolean
  everLive: Set<string>
  limit: number
  pages: number
  prefix: string
  seen: string[]
  touched: Set<string>
  startLive: Set<string>
}

class Model {
  readonly entries = new Map<string, Entry>()
  constructor(readonly target: Target) {}

  live(name: string): Entry | undefined {
    const entry = this.entries.get(name)
    if (entry && entry.expiresAt !== undefined && entry.expiresAt <= clock.now) {
      this.entries.delete(name)
      return
    }
    return entry
  }

  liveKeys(prefix: string): string[] {
    return [...this.entries.keys()].filter(name => this.live(name) && name.startsWith(prefix)).sort()
  }

  expiry(seconds: number | undefined): number | undefined {
    if (seconds === undefined) return
    return clock.now + Math.ceil(Math.max(seconds, this.target.minTtl) * 1000)
  }
}

async function readPage(storage: RuntimeStorage, traversal: Traversal): Promise<void> {
  const page = await storage.listKeys({ cursor: traversal.cursor, limit: traversal.limit, prefix: traversal.prefix })
  expect(page.keys.length).toBeLessThanOrEqual(traversal.limit)
  traversal.seen.push(...page.keys)
  traversal.pages += 1
  expect(traversal.pages, "the listing ends").toBeLessThanOrEqual(3 * (dataKeys.length + 1))
  expect(traversal.seen.length, "the listing returns each key once").toBeLessThanOrEqual(dataKeys.length + 1)
  traversal.cursor = page.cursor
  traversal.done = page.cursor === undefined
}

function checkTraversal(traversal: Traversal): void {
  expect(new Set(traversal.seen).size, `a key repeats in ${JSON.stringify(traversal.seen)}`).toBe(traversal.seen.length)
  for (const name of traversal.seen) {
    expect(name.startsWith(traversal.prefix)).toBe(true)
    expect(traversal.everLive.has(name), `${name} was never live during the listing`).toBe(true)
  }
  for (const name of traversal.startLive) {
    if (!traversal.touched.has(name)) expect(traversal.seen, `${name} stayed live during the listing`).toContain(name)
  }
}

async function acquireLock(storage: RuntimeStorage, ttl: number, capabilities = fsLiteCapabilities) {
  const started = performance.now()
  const [error, acquisition] = await createKVLock("default", () => capabilities, async () => storage, lockKey, { ttl: `${ttl}s` }).acquire()
  return { acquisition, error, slow: performance.now() - started >= ttl * 1000 }
}

async function play(target: Target, commands: Command[]): Promise<void> {
  const storage = target.open(randomUUID())
  const model = new Model(target)
  const held = new Map<number, { lock: Extract<KVLockAcquisition, { acquired: true }>, owner: string }>()
  let traversal: Traversal | undefined
  const touch = (name: string) => {
    if (!traversal) return
    if (model.live(name)) traversal.everLive.add(name)
    else traversal.touched.add(name)
  }
  const checkAll = async () => {
    for (const name of dataKeys) expect(await storage.getItem(name), name).toEqual(destr(model.live(name)?.text ?? null))
    expect((await listKVKeys(options => storage.listKeys(options), {})).keys.sort()).toEqual(model.liveKeys(""))
  }
  const expectOutcome = async (run: () => Promise<unknown>, expected: Outcome) => {
    expect(await outcome(run)).toEqual(expected)
  }
  try {
    for (const step of commands) {
      switch (step.kind) {
        case "set": {
          touch(step.key)
          await expectOutcome(() => storage.setItem(step.key, step.value, step.ttl === undefined ? undefined : { ttl: step.ttl }), { value: undefined })
          model.entries.set(step.key, { text: stringify(step.value), expiresAt: model.expiry(step.ttl) })
          touch(step.key)
          break
        }
        case "get":
          await expectOutcome(() => storage.getItem(step.key), { value: destr(model.live(step.key)?.text ?? null) })
          break
        case "has":
          await expectOutcome(() => storage.hasItem(step.key), { value: model.live(step.key) !== undefined })
          break
        case "remove":
          await expectOutcome(() => storage.removeItem(step.key), { value: undefined })
          model.entries.delete(step.key)
          touch(step.key)
          break
        case "getAndDelete": {
          if (!target.atomic) {
            expect(storage.getAndDeleteItem).toBeUndefined()
            break
          }
          const entry = model.live(step.key)
          await expectOutcome(() => storage.getAndDeleteItem!(step.key), { value: entry ? destr(entry.text) : null })
          model.entries.delete(step.key)
          touch(step.key)
          break
        }
        case "setIfAbsent": {
          if (!target.atomic) {
            expect(storage.setIfAbsentItem).toBeUndefined()
            break
          }
          const written = model.live(step.key) === undefined
          touch(step.key)
          await expectOutcome(() => storage.setIfAbsentItem!(step.key, step.value, step.ttl), { value: written })
          if (written) model.entries.set(step.key, { text: stringify(step.value), expiresAt: model.expiry(step.ttl) })
          touch(step.key)
          break
        }
        case "increment": {
          if (!target.atomic) {
            expect(storage.incrementItem).toBeUndefined()
            break
          }
          const entry = model.live(step.key)
          if (entry && !canonicalInteger.test(entry.text)) {
            await expectOutcome(() => storage.incrementItem!(step.key, step.ttl), { error: "KV_INVALID_COUNTER" })
            break
          }
          const next = entry ? Number(entry.text) + 1 : 1
          touch(step.key)
          await expectOutcome(() => storage.incrementItem!(step.key, step.ttl), { value: next })
          model.entries.set(step.key, { text: String(next), expiresAt: entry ? entry.expiresAt : model.expiry(step.ttl) })
          touch(step.key)
          break
        }
        case "deleteIfEquals": {
          if (!target.atomic) {
            expect(storage.deleteIfEqualsItem).toBeUndefined()
            break
          }
          const entry = model.live(step.key)
          const expected: Value = step.current && entry ? destr<Value>(entry.text) : step.value
          const deleted = entry !== undefined && entry.text === stringify(expected)
          await expectOutcome(() => storage.deleteIfEqualsItem!(step.key, expected), { value: deleted })
          if (deleted) model.entries.delete(step.key)
          touch(step.key)
          break
        }
        case "list": {
          const page = await listKVKeys(options => storage.listKeys(options), { prefix: step.prefix })
          expect([...page.keys].sort()).toEqual(model.liveKeys(step.prefix))
          expect(page.cursor).toBeUndefined()
          if (step.limit !== undefined) {
            const pages: Traversal = { done: false, everLive: new Set(model.liveKeys(step.prefix)), limit: step.limit, pages: 0, prefix: step.prefix, seen: [], startLive: new Set(model.liveKeys(step.prefix)), touched: new Set() }
            while (!pages.done) await readPage(storage, pages)
            expect([...pages.seen].sort()).toEqual(model.liveKeys(step.prefix))
          }
          break
        }
        case "clear": {
          await expectOutcome(() => storage.clear(step.prefix), { value: undefined })
          for (const name of model.entries.keys()) {
            if (!name.startsWith(step.prefix)) continue
            model.entries.delete(name)
            touch(name)
          }
          break
        }
        case "open": {
          if (traversal && !traversal.done) break
          const live = model.liveKeys(step.prefix)
          traversal = { done: false, everLive: new Set(live), limit: step.limit, pages: 0, prefix: step.prefix, seen: [], startLive: new Set(live), touched: new Set() }
          await readPage(storage, traversal)
          if (traversal.done) checkTraversal(traversal)
          break
        }
        case "page": {
          if (!traversal || traversal.done) break
          for (const name of traversal.startLive) {
            if (!model.live(name)) traversal.touched.add(name)
          }
          await readPage(storage, traversal)
          if (traversal.done) checkTraversal(traversal)
          break
        }
        case "acquire": {
          const { acquisition, error, slow } = await acquireLock(storage, step.ttl, target.atomic ? fsLiteCapabilities : cloudflareCapabilities)
          if (!target.atomic) {
            expect(error?.code).toBe("KV_OPERATION_UNSUPPORTED")
            break
          }
          expect(error).toBeUndefined()
          const free = model.live(lockKey) === undefined
          if (free && slow && !acquisition?.acquired) {
            expect(await storage.hasItem(lockKey)).toBe(false)
            break
          }
          expect(acquisition?.acquired).toBe(free)
          if (!free || !acquisition?.acquired) break
          const owner = randomUUID()
          touch(lockKey)
          held.set(step.holder, { lock: acquisition, owner })
          model.entries.set(lockKey, { text: owner, expiresAt: model.expiry(step.ttl) })
          touch(lockKey)
          break
        }
        case "release": {
          const holding = held.get(step.holder)
          if (!holding) break
          const entry = model.live(lockKey)
          const released = entry?.text === holding.owner
          expect(await holding.lock.release()).toEqual([undefined, released])
          if (released) model.entries.delete(lockKey)
          touch(lockKey)
          break
        }
        case "advance":
          clock.now += step.ms
          await checkAll()
          break
      }
    }
    await checkAll()
    if (traversal && !traversal.done) {
      for (const name of traversal.startLive) {
        if (!model.live(name)) traversal.touched.add(name)
      }
      while (!traversal.done) await readPage(storage, traversal)
      checkTraversal(traversal)
    }
  }
  finally {
    await storage.dispose()
  }
}

describe("KV drivers against one model", () => {
  it.each(targets.filter(target => target.atomic))("$name releases a 500 ms claim exactly at expiry", async (target) => {
    await play(target, [
      { kind: "set", key: "a", value: "live", ttl: 0.5 },
      { kind: "setIfAbsent", key: "b", value: "first", ttl: 0.5 },
      { kind: "advance", ms: 499 },
      { kind: "setIfAbsent", key: "b", value: "early", ttl: 60 },
      { kind: "advance", ms: 1 },
      { kind: "setIfAbsent", key: "b", value: "second" },
    ])
  })

  it.each(targets.map(target => [target.name, target] as const))("%s gives the model's answers for get, set, list, TTL, atomic operations, and lock", async (_name, target) => {
    await fc.assert(fc.asyncProperty(fc.array(command, { maxLength: 40, size: "medium" }), commands => play(target, commands)), runs(40))
  })
})

async function hostileOutcome(storage: RuntimeStorage, name: string): Promise<Record<string, Outcome>> {
  return {
    set: await outcome(() => storage.setItem(name, "v")),
    get: await outcome(() => storage.getItem(name)),
    has: await outcome(() => storage.hasItem(name)),
    list: await outcome(async () => (await listKVKeys(options => storage.listKeys(options), {})).keys),
    remove: await outcome(() => storage.removeItem(name)),
    gone: await outcome(() => storage.hasItem(name)),
  }
}

const hostileName = fc.oneof(hostileKey, hostilePath).filter(name => kvKeyError([name]) === undefined)

const nul = "\u0000"
const bom = "\uFEFF"
const wellFormed = (text: string) => Buffer.from(text, "utf8").toString("utf8")
const hostileValue = fc.oneof(hostileJson, fc.string({ maxLength: 8, unit: "binary" })).filter(value => !stringify(value).includes(nul))

describe("KV keys and values with hostile text", () => {
  it("rejects a key with a NUL character before any store, because fs-lite and Postgres reject it and SQLite cuts the key", () => {
    fc.assert(fc.property(hostileKey, hostileKey, (before, after) => {
      expect(kvKeyError([`a${before}${nul}${after}`])?.code).toBe("KV_INVALID_KEY")
    }), runs(100))
  })

  it.each(targets.map(target => [target.name, target] as const))("%s reads back each value as text with lone surrogates as U+FFFD", async (_name, target) => {
    const storage = target.open(randomUUID())
    try {
      await fc.assert(fc.asyncProperty(hostileValue, async (value) => {
        await storage.setItem("value", value)
        expect(await storage.getItem("value")).toEqual(destr(wellFormed(stringify(value))))
      }), { ...runs(100), examples: [[`${bom}a`]] })
    }
    finally {
      await storage.dispose()
    }
  })

  it.each(targets.map(target => [target.name, target] as const))("%s rejects a string value with a NUL character before any store", async (_name, target) => {
    const storage = target.open(randomUUID())
    try {
      const rejection = { code: "KV_INVALID_VALUE" }
      await expect(storage.setItem("value", `a${nul}b`)).rejects.toMatchObject(rejection)
      await expect(storage.setMany([{ key: "value", value: `a${nul}b` }])).rejects.toMatchObject(rejection)
      await expect(storage.setIfAbsentItem?.("value", `a${nul}b`) ?? Promise.reject(rejection)).rejects.toMatchObject(rejection)
      const instance = new class { toJSON() { return `a${nul}b` } }()
      await expect(storage.setItem("value", instance)).rejects.toMatchObject(rejection)
      await expect(storage.setMany([{ key: "value", value: instance }])).rejects.toMatchObject(rejection)
      await expect(storage.setIfAbsentItem?.("value", instance) ?? Promise.reject(rejection)).rejects.toMatchObject(rejection)
      for (const text of [nul, `a${nul}`]) await expect(storage.setItem("value", text)).rejects.toMatchObject(rejection)
      expect(await storage.hasItem("value")).toBe(false)
      await storage.setItem("value", { text: `a${nul}b` })
      expect(await storage.getItem("value")).toEqual({ text: `a${nul}b` })
    }
    finally {
      await storage.dispose()
    }
  })

  it.each(targets.map(target => [target.name, target] as const))("%s writes the value from the first serialization", async (_name, target) => {
    const storage = target.open(randomUUID())
    class ChangingValue {
      calls = 0
      toJSON() { return this.calls++ === 0 ? "first" : `a${nul}b` }
    }
    try {
      const single = new ChangingValue()
      await storage.setItem("single", single)
      expect(single.calls).toBe(1)
      expect(await storage.getItem("single")).toBe("first")

      const batch = new ChangingValue()
      await storage.setMany([{ key: "batch/key", value: `a${nul}b` }, { key: "batch:key", value: batch }])
      expect(batch.calls).toBe(1)
      expect(await storage.getItem("batch:key")).toBe("first")
      await expect(storage.setMany([{ key: "single", value: undefined }, { key: "batch:key", value: Symbol(`a${nul}b`) }])).rejects.toMatchObject({ code: "KV_INVALID_VALUE" })
      expect(await storage.getItem("single")).toBe("first")
      expect(await storage.getItem("batch:key")).toBe("first")

      if (storage.setIfAbsentItem) {
        const atomic = new ChangingValue()
        expect(await storage.setIfAbsentItem("atomic", atomic)).toBe(true)
        expect(atomic.calls).toBe(1)
        expect(await storage.getItem("atomic")).toBe("first")
      }
    }
    finally {
      await storage.dispose()
    }
  })

  it.each(targets.map(target => [target.name, target] as const))("%s stores, finds, lists, and deletes each valid key", async (_name, target) => {
    const storage = target.open(randomUUID())
    try {
      await fc.assert(fc.asyncProperty(hostileName, async (name) => {
        expect(await hostileOutcome(storage, name)).toEqual({
          set: { value: undefined },
          get: { value: "v" },
          has: { value: true },
          list: { value: [wellFormed(normalizeKey(name))] },
          remove: { value: undefined },
          gone: { value: false },
        })
      }), runs(100))
    }
    finally {
      await storage.dispose()
    }
  })
})

const longKey = (bytes: number) => `k${"x".repeat(bytes - 1)}`

async function roundTrip(target: Target, names: string[]) {
  const storage = target.open(randomUUID())
  try {
    for (const name of names) {
      await storage.setItem(name, "v")
      expect(await storage.getItem(name), name.slice(0, 20)).toBe("v")
    }
    const listed = (await listKVKeys(options => storage.listKeys(options), {})).keys
    expect(listed.toSorted()).toEqual(names.map(normalizeKey).toSorted())
    for (const name of names) {
      await storage.removeItem(name)
      expect(await storage.hasItem(name)).toBe(false)
    }
  }
  finally {
    await storage.dispose()
  }
}

const eachTarget = (pick: (target: Target) => boolean) => targets.filter(pick).map(target => [target.name, target] as const)

describe("KV keys with edge shapes", () => {
  it("includes values for legacy oversized database keys without allowing direct reads", async () => {
    const place = randomUUID()
    const storage = databaseStorage(place, { $client: libsql })
    const key = longKey(513)
    try {
      await storage.setItem("short", { current: true })
      await libsql.execute({
        sql: 'insert into vitehub_kv (namespace, "key", value) values (?, ?, ?)',
        args: [`model-${place}`, key, '{"legacy":true}'],
      })
      await expect(kvListPage(storage, { values: true })).resolves.toEqual({
        cursor: null,
        items: [{ key, value: { legacy: true } }, { key: "short", value: { current: true } }],
      })
      await expect(storage.getMany(["short", key])).rejects.toMatchObject({ code: "KV_KEY_TOO_LONG" })
    }
    finally {
      await storage.dispose()
    }
  })

  it("rejects malformed UTF-16 keys without rejecting valid surrogate pairs", () => {
    expect(kvKeyError([`${"k".repeat(509)}\uD800`])).toMatchObject({ code: "KV_INVALID_KEY" })
    expect(kvKeyError(["😀".repeat(128)])).toBeUndefined()
  })

  it.each(eachTarget(() => true))("%s stores keys that end in dots, with the same file name for older keys", (_name, target) => roundTrip(target, ["a..", "...", "a:b..", "a.", "a%2E", "a%2E."]))
  it.each(eachTarget(() => true))("%s stores a key of 251 bytes", (_name, target) => roundTrip(target, [longKey(251)]))
  it.each(eachTarget(() => true))("%s stores keys of 252 to 512 bytes", (_name, target) => roundTrip(target, [longKey(252), longKey(300), longKey(512), "é".repeat(256), `a:${"b:".repeat(90)}c`]))
  it.each(eachTarget(() => true))("%s rejects keys above 512 UTF-8 bytes with KV_KEY_TOO_LONG", async (_name, target) => {
    const storage = target.open(randomUUID())
    try {
      for (const name of [longKey(513), longKey(600), "é".repeat(257)]) {
        const expected = { code: "KV_KEY_TOO_LONG" }
        await expect(storage.setItem(name, "v")).rejects.toMatchObject(expected)
        await expect(storage.getItem(name)).rejects.toMatchObject(expected)
        await expect(storage.hasItem(name)).rejects.toMatchObject(expected)
        await expect(storage.removeItem(name)).rejects.toMatchObject(expected)
        await expect(storage.getMany(["ok", name])).rejects.toMatchObject(expected)
        await expect(storage.setMany([{ key: "ok", value: "v" }, { key: name, value: "v" }])).rejects.toMatchObject(expected)
        if (storage.expiryItem) await expect(storage.expiryItem(name)).rejects.toMatchObject(expected)
        if (storage.setIfAbsentItem) await expect(storage.setIfAbsentItem(name, "v")).rejects.toMatchObject(expected)
        if (storage.incrementItem) await expect(storage.incrementItem(name, undefined, 1)).rejects.toMatchObject(expected)
        if (storage.getAndDeleteItem) await expect(storage.getAndDeleteItem(name)).rejects.toMatchObject(expected)
        if (storage.deleteIfEqualsItem) await expect(storage.deleteIfEqualsItem(name, "v")).rejects.toMatchObject(expected)
        if (target.atomic) {
          const lock = createKVLock("model", () => fsLiteCapabilities, async () => storage, name, { ttl: "30s" })
          const [lockError] = await lock.acquire()
          expect(lockError).toMatchObject(expected)
        }
      }
      expect(await storage.hasItem("ok")).toBe(false)
    }
    finally {
      await storage.dispose()
    }
  })
  it.each(eachTarget(target => target.atomic))("%s supports atomic operations and lock on keys of 252 to 512 bytes", async (_name, target) => {
    const storage = target.open(randomUUID())
    const key = longKey(512)
    try {
      const lock = createKVLock("model", () => fsLiteCapabilities, async () => storage, key, { ttl: "30s" })
      const [acquireError, acquired] = await lock.acquire()
      expect(acquireError).toBeUndefined()
      expect(acquired?.acquired).toBe(true)
      expect((await listKVKeys(options => storage.listKeys(options), {})).keys).toEqual([key])
      if (acquired?.acquired) expect(await acquired.release()).toEqual([undefined, true])
      expect(await storage.hasItem(key)).toBe(false)

      expect(await storage.incrementItem?.(key, 60, 2)).toBe(2)
      expect(await storage.getAndDeleteItem?.(key)).toBe(2)
      expect(await storage.hasItem(key)).toBe(false)

      await storage.setItem(key, "keep", { ttl: 60 })
      await storage.clear(key.slice(0, 10))
      expect(await storage.hasItem(key)).toBe(false)
    }
    finally {
      await storage.dispose()
    }
  })
  it.each(eachTarget(() => true))("%s lists a key that starts with a BOM", (_name, target) => roundTrip(target, ["\uFEFFa"]))

  it.each(eachTarget(target => target.name === "database on PGlite" || target.name === "database on libSQL"))("%s preserves BOMs in bulk reads, cursors, and atomic reads", async (_name, target) => {
    const storage = target.open(randomUUID())
    const first = `${bom}a`
    const second = `${bom}b`
    const value = `${bom}${bom}value`
    const metadata = { label: value }
    try {
      await storage.setItem("a", "!plain")
      await storage.setItem(first, value, { metadata })
      await storage.setItem(second, "")
      expect(await storage.getMany([second, "a", first, "missing"])).toEqual(["", "!plain", value, null])

      const page = await storage.listKeys({ prefix: bom, limit: 1 })
      expect(page.keys).toEqual([first])
      expect(page.details?.get(first)?.metadata).toEqual(metadata)
      expect(page.cursor).toBeDefined()
      const next = await storage.listKeys({ prefix: bom, limit: 1, cursor: page.cursor })
      expect(next.keys).toEqual([second])
      expect(next.cursor).toBeUndefined()

      expect(await storage.getAndDeleteItem?.(first)).toBe(value)
      expect(await storage.hasItem(first)).toBe(false)
      expect(await storage.getItem("a")).toBe("!plain")
    }
    finally {
      await storage.dispose()
    }
  })
})

describe("KV lock", () => {
  it.each(targets.filter(target => target.atomic).map(target => [target.name, target] as const))("%s gives a lock to one contender, and a stale holder cannot release a newer holder's lock", async (_name, target) => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 8 }), fc.integer({ min: 1, max: 30 }), async (contenders, ttl) => {
      const place = randomUUID()
      const stores = [target.open(place), target.open(place)]
      try {
        const attempts = await Promise.all(Array.from({ length: contenders }, (_, index) => acquireLock(stores[index % 2]!, ttl)))
        const winners = attempts.flatMap(({ acquisition, error }) => {
          expect(error).toBeUndefined()
          return acquisition?.acquired ? [acquisition] : []
        })
        expect(winners.length).toBeLessThanOrEqual(1)
        if (winners.length === 0 && attempts.some(attempt => attempt.slow)) return
        expect(winners).toHaveLength(1)
        expect((await acquireLock(stores[0]!, ttl)).acquisition).toEqual({ acquired: false })
        clock.now += ttl * 1000
        const { acquisition: next, error, slow } = await acquireLock(stores[1]!, ttl)
        expect(error).toBeUndefined()
        if (slow && !next?.acquired) {
          expect(await stores[0]!.hasItem(lockKey)).toBe(false)
          return
        }
        expect(next?.acquired).toBe(true)
        expect(await winners[0]!.release()).toEqual([undefined, false])
        expect(await stores[0]!.hasItem(lockKey)).toBe(true)
        expect(next?.acquired && await next.release()).toEqual([undefined, true])
        expect(await stores[0]!.hasItem(lockKey)).toBe(false)
      }
      finally {
        await Promise.all(stores.map(store => store.dispose()))
      }
    }), runs(20))
  })
})

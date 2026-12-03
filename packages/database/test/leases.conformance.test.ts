import { DatabaseSync } from "node:sqlite"

import { PGlite } from "@electric-sql/pglite"
import { createMemoryLeaseStore } from "@vite-hub/runtime"
import { drizzle as drizzleD1 } from "drizzle-orm/d1"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import fc from "fast-check"
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { enableViteHubTestMode } from "@vite-hub/runtime/internal/test-mode-setup"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { createDatabaseLeaseStore } from "../src/runtime/leases.ts"

import type { Lease, LeaseRecord, LeaseStore } from "@vite-hub/runtime"

enableViteHubTestMode()

const holders = [0, 1, 2]
const keys = [0, 1]
const ttls = [1, 1.5, 2, 3]
const maxTtlMs = 3000
const sweepMs = 60_000

type Command =
  | { kind: "tick", ms: number }
  | { kind: "sweep" }
  | { kind: "acquire", holder: number, key: number, ttl: number }
  | { kind: "renew", holder: number, key: number, ttl: number, pick: number | undefined }
  | { kind: "release", holder: number, key: number, pick: number | undefined }
  | { kind: "crash", holder: number }

const holder = fc.constantFrom(...holders)
const key = fc.constantFrom(...keys)
const ttl = fc.constantFrom(...ttls)
const pick = fc.option(fc.nat({ max: 8 }), { nil: undefined })
const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("tick"), ms: fc.integer({ min: 0, max: 6 }).map(steps => steps * 500) }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant("sweep") }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("acquire"), holder, key, ttl }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant("renew"), holder, key, ttl, pick }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("release"), holder, key, pick }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("crash"), holder }), weight: 1 },
)

interface Clock {
  now: number
}

interface Backend {
  name: string
  store(clock: Clock): Promise<LeaseStore>
}

function sqliteBackend(): Backend {
  return {
    name: "SQLite (D1 driver)",
    async store(clock) {
      const sqlite = new DatabaseSync(":memory:")
      sqlite.function("julianday", { deterministic: false }, (_now: unknown) => 2440587.5 + (clock.now + 0.5) / 86_400_000)
      const statement = (query: string, params: unknown[] = []) => ({
        bind: (...values: unknown[]) => statement(query, values),
        all: async () => ({ results: sqlite.prepare(query).all(...params as never[]), success: true, meta: {} }),
        raw: async () => sqlite.prepare(query).all(...params as never[]).map(row => Object.values(row)),
        run: async () => ({ results: [], success: true, meta: sqlite.prepare(query).run(...params as never[]) }),
      })
      // SAFETY: the stand-in has the D1 methods that Drizzle calls.
      return createDatabaseLeaseStore(drizzleD1({ prepare: (query: string) => statement(query), batch: async () => [] } as never))
    },
  }
}

const pglite = new PGlite()
afterAll(async () => {
  await pglite.close()
})

function pgliteBackend(): Backend {
  let ready: Promise<unknown> | undefined
  return {
    name: "PGlite",
    async store(clock) {
      ready ??= pglite.exec(`
        create schema if not exists fake_clock;
        create or replace function fake_clock.clock_timestamp() returns timestamptz language sql volatile
          as $$ select to_timestamp(current_setting('fake_clock.now')::bigint / 1000.0) $$;
        set search_path = public, fake_clock, pg_catalog;
        drop table if exists vitehub_leases;
      `)
      await ready
      const db = drizzlePglite({ client: pglite })
      const leases = createDatabaseLeaseStore(db)
      const sync = () => pglite.query("select set_config('fake_clock.now', $1, false)", [String(clock.now)])
      return {
        acquire: async (key, options) => (await sync(), await leases.acquire(key, options)),
        get: async key => (await sync(), await leases.get(key)),
      }
    },
  }
}

const memoryBackend: Backend = { name: "memory", store: async () => createMemoryLeaseStore() }

interface Row {
  id: string
  expiresAt: number
}

function ok<T>([error, data]: [unknown, T]): T {
  if (error) throw error
  return data
}

let base = Date.UTC(2027, 0, 1)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
})
afterEach(() => {
  vi.useRealTimers()
})

async function check(backend: Backend, commands: Command[]): Promise<void> {
  base += 10_000_000
  const clock: Clock = { now: base }
  vi.setSystemTime(clock.now)
  const store = await backend.store(clock)
  const name = (index: number) => `lease-${base}-${index}`
  const rows = new Map<number, Row>()
  const beliefs = new Map<string, Lease>()
  const handles = new Map<string, Lease[]>()
  const crashedAt = new Map<string, number>()
  const seen = new Set<string>()
  let sweptAt = 0

  const live = (index: number) => {
    const row = rows.get(index)
    return row && clock.now < row.expiresAt ? row : undefined
  }
  const view = (index: number): LeaseRecord | null => {
    const row = live(index)
    return row ? { key: name(index), id: row.id, expiresAt: new Date(row.expiresAt) } : null
  }
  const slot = (who: number, index: number) => `${who}:${index}`
  const handle = (who: number, index: number, choice: number | undefined) => {
    if (choice === undefined) return beliefs.get(slot(who, index))
    const known = handles.get(slot(who, index)) ?? []
    return known.length ? known[choice % known.length] : undefined
  }
  const views = async () => await Promise.all(keys.map(async index => ok(await store.get(name(index)))))

  for (const step of commands) {
    const before = await views()
    let staleId: string | undefined
    let staleKey: number | undefined

    switch (step.kind) {
      case "tick":
        clock.now += step.ms
        vi.setSystemTime(clock.now)
        break
      case "sweep":
        clock.now += sweepMs
        vi.setSystemTime(clock.now)
        break
      case "crash":
        for (const index of keys) {
          const held = beliefs.get(slot(step.holder, index))
          if (held) crashedAt.set(held.id, clock.now)
          beliefs.delete(slot(step.holder, index))
        }
        break
      case "acquire": {
        if (clock.now - sweptAt >= sweepMs) {
          sweptAt = clock.now
          for (const [index, row] of rows) if (row.expiresAt <= clock.now) rows.delete(index)
        }
        const lease = ok(await store.acquire(name(step.key), { ttl: step.ttl, owner: `holder-${step.holder}` }))
        if (live(step.key)) {
          expect(lease).toBeNull()
          break
        }
        expect(lease).not.toBeNull()
        expect(lease!.expiresAt.getTime()).toBe(clock.now + step.ttl * 1000)
        expect(seen.has(lease!.id)).toBe(false)
        seen.add(lease!.id)
        rows.set(step.key, { id: lease!.id, expiresAt: clock.now + step.ttl * 1000 })
        beliefs.set(slot(step.holder, step.key), lease!)
        handles.set(slot(step.holder, step.key), [...handles.get(slot(step.holder, step.key)) ?? [], lease!])
        break
      }
      case "renew": {
        const lease = handle(step.holder, step.key, step.pick)
        if (!lease) break
        const row = live(step.key)
        const expected = row?.id === lease.id
        if (!expected) {
          staleId = lease.id
          staleKey = step.key
        }
        const previous = lease.expiresAt
        expect(ok(await lease.renew({ ttl: step.ttl }))).toBe(expected)
        if (expected) {
          row!.expiresAt = clock.now + step.ttl * 1000
          expect(lease.expiresAt.getTime()).toBe(row!.expiresAt)
          crashedAt.delete(lease.id)
          beliefs.set(slot(step.holder, step.key), lease)
        }
        else {
          expect(lease.expiresAt).toBe(previous)
          if (beliefs.get(slot(step.holder, step.key)) === lease) beliefs.delete(slot(step.holder, step.key))
        }
        break
      }
      case "release": {
        const lease = handle(step.holder, step.key, step.pick)
        if (!lease) break
        if (live(step.key)?.id !== lease.id) {
          staleId = lease.id
          staleKey = step.key
        }
        const expected = rows.get(step.key)?.id === lease.id
        expect(ok(await lease.release())).toBe(expected)
        if (expected) rows.delete(step.key)
        if (beliefs.get(slot(step.holder, step.key)) === lease) beliefs.delete(slot(step.holder, step.key))
        break
      }
    }

    const after = await views()
    for (const index of keys) {
      const current = after[index]!
      expect(current === null ? null : { key: current.key, id: current.id, expiresAt: current.expiresAt }).toEqual(view(index))

      const believers = holders.filter((who) => {
        const lease = beliefs.get(slot(who, index))
        return lease !== undefined && clock.now < lease.expiresAt.getTime()
      })
      expect(believers.length).toBeLessThanOrEqual(1)
      for (const who of believers) expect(current?.id).toBe(beliefs.get(slot(who, index))!.id)

      if (current && crashedAt.has(current.id)) expect(current.expiresAt.getTime()).toBeLessThanOrEqual(crashedAt.get(current.id)! + maxTtlMs)
      if (current) expect(current.expiresAt.getTime()).toBeGreaterThan(clock.now)
    }
    if (staleId !== undefined && staleKey !== undefined) expect(after[staleKey]?.id).toBe(before[staleKey]?.id)
  }
}

describe.each([memoryBackend, sqliteBackend(), pgliteBackend()])("LeaseStore conformance on $name", (backend) => {
  it("keeps the invariants of packages/runtime/formal/LeaseStore.tla", async () => {
    await fc.assert(fc.asyncProperty(fc.array(command, { minLength: 1, maxLength: 40 }), commands => check(backend, commands)), propertyRuns())
  }, 120_000)
})

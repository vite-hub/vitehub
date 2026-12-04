import fc from "fast-check"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { kvRateLimitDriver } from "../src/drivers/kv.ts"
import { memoryRateLimitDriver } from "../src/drivers/memory.ts"

import type { Result } from "@vite-hub/runtime"
import type { RateLimitKVStorage } from "../src/drivers/kv.ts"
import type { RateLimitDriver, RateLimitDriverInput, RateLimitDriverPeekResult, RateLimitDriverResult } from "../src/types.ts"

const keys = ["a", "b"]

type Command =
  | { kind: "advance", ms: number }
  | { kind: "consume", key: number }
  | { kind: "peek", key: number }
  | { kind: "refund", key: number }
  | { kind: "reset", key: number }

const key = fc.nat({ max: keys.length * 2 - 1 })
const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("consume"), key }), weight: 4 },
  fc.record({ kind: fc.constant("refund"), key }),
  fc.record({ kind: fc.constant("reset"), key }),
  fc.record({ kind: fc.constant("peek"), key }),
  fc.record({ kind: fc.constant("advance"), ms: fc.oneof(fc.nat({ max: 90_000 }), fc.constantFrom(1, 499, 500, 1_000, 1_500, 59_999, 60_000)) }),
)

interface Entry {
  count: number
  rejected: number
  resetAt: number
}

interface Clock {
  now: number
}

interface Driver {
  consume: (input: RateLimitDriverInput) => Promise<RateLimitDriverResult>
  peek: (input: RateLimitDriverInput) => Promise<RateLimitDriverPeekResult>
  refund: (input: RateLimitDriverInput) => Promise<void>
  reset: (input: RateLimitDriverInput) => Promise<void>
}

async function value<T>(outcome: Promise<Result<T>> | Result<T>): Promise<T> {
  const [error, result] = await outcome
  if (error) throw error
  return result
}

function wrap(driver: Required<Pick<RateLimitDriver, "consume" | "peek" | "refund" | "reset">>): Driver {
  return {
    consume: async input => await value(driver.consume(input)),
    peek: async input => await value(driver.peek(input)),
    refund: async (input) => { await value(driver.refund(input)) },
    reset: async (input) => { await value(driver.reset(input)) },
  }
}

function memoryKV(clock: Clock): RateLimitKVStorage {
  const values = new Map<string, { expiresAt: number, value: number }>()
  const live = (name: string) => {
    const item = values.get(name)
    return item && item.expiresAt > clock.now ? item : undefined
  }
  return {
    async get(name) {
      return [undefined, live(name)?.value ?? null]
    },
    async increment(name, ttl) {
      const item = live(name)
      const next = item ? { ...item, value: item.value + 1 } : { expiresAt: clock.now + ttl * 1_000, value: 1 }
      values.set(name, next)
      return [undefined, next.value]
    },
  }
}

interface Setup {
  driver: Driver
  maxEntries?: number
  name: "kv" | "memory"
}

const setups = {
  kv: (clock: Clock): Setup => ({ driver: wrap(kvRateLimitDriver({ now: () => clock.now, storage: memoryKV(clock) })), name: "kv" }),
  memory: (clock: Clock, maxEntries: number): Setup => ({ driver: wrap(memoryRateLimitDriver({ maxEntries, now: () => clock.now })), maxEntries, name: "memory" }),
}

async function play(setup: Setup, clock: Clock, limit: number, windows: [number, number], commands: Command[]): Promise<void> {
  const entries = new Map<string, Entry>()
  const lastRemaining = new Map<string, number>()
  const windowOf = (index: number) => windows[Math.floor(index / keys.length)]!
  const input = (index: number): RateLimitDriverInput => ({ key: keys[index % keys.length]!, limit, name: "model", windowMs: windowOf(index) })
  const liveEntry = (name: string) => {
    const entry = entries.get(name)
    return entry && entry.resetAt > clock.now ? entry : undefined
  }
  const used = (entry: Entry) => setup.name === "kv" ? entry.count + entry.rejected : entry.count

  for (const step of commands) {
    const name = "key" in step ? `${windowOf(step.key)}:${keys[step.key % keys.length]}` : ""
    switch (step.kind) {
      case "advance":
        clock.now += step.ms
        break
      case "consume": {
        for (const [other, entry] of entries) if (entry.resetAt <= clock.now) entries.delete(other)
        if (setup.maxEntries !== undefined && !entries.has(name) && entries.size >= setup.maxEntries) {
          await expect(setup.driver.consume(input(step.key))).rejects.toThrow("reached maxEntries")
          break
        }
        const windowMs = windowOf(step.key)
        const resetAt = Math.floor(clock.now / windowMs) * windowMs + windowMs
        const entry = liveEntry(name) ?? { count: 0, rejected: 0, resetAt }
        expect(entry.resetAt).toBe(resetAt)
        const result = await setup.driver.consume(input(step.key))
        expect(result.resetAt! - windowMs).toBeLessThanOrEqual(clock.now)
        expect(result.resetAt).toBeGreaterThan(clock.now)
        if (entry.count >= limit) {
          if (setup.name === "kv") entry.rejected += 1
          entries.set(name, entry)
          expect(result).toEqual({ allowed: false, remaining: 0, resetAt, retryAfter: Math.max(1, Math.ceil((resetAt - clock.now) / 1_000)), used: used(entry) })
          expect(result.retryAfter).toBeLessThanOrEqual(Math.ceil(windowMs / 1_000))
          break
        }
        entry.count += 1
        entries.set(name, entry)
        expect(result).toEqual({ allowed: true, remaining: limit - entry.count, resetAt, used: used(entry) })
        expect(entry.count).toBeLessThanOrEqual(limit)
        const previous = lastRemaining.get(name)
        if (previous !== undefined) expect(result.remaining).toBeLessThanOrEqual(previous)
        lastRemaining.set(name, result.remaining!)
        break
      }
      case "refund": {
        const entry = liveEntry(name)
        if (!entry || entry.count === 0) break
        await setup.driver.refund(input(step.key))
        entry.count -= 1
        lastRemaining.delete(name)
        break
      }
      case "reset":
        await setup.driver.reset(input(step.key))
        entries.delete(name)
        lastRemaining.delete(name)
        break
      case "peek": {
        const entry = liveEntry(name)
        await expect(setup.driver.peek(input(step.key))).resolves.toEqual(entry ? { resetAt: entry.resetAt, used: used(entry) } : { resetAt: undefined, used: 0 })
        break
      }
    }
    for (const [other, entry] of entries) if (entry.resetAt <= clock.now) lastRemaining.delete(other)
  }
}

interface Event {
  caller: number
  key: string
  kind: "get" | "increment"
  value: number
}

function scheduledKV(scheduler: fc.Scheduler, log: Event[]): (caller: number) => RateLimitKVStorage {
  const values = new Map<string, number>()
  return caller => ({
    get: async name => await scheduler.schedule(Promise.resolve(), `${caller} get ${name}`).then((): Result<unknown> => {
      log.push({ caller, key: name, kind: "get", value: values.get(name) ?? 0 })
      return [undefined, values.get(name) ?? null]
    }),
    increment: async name => await scheduler.schedule(Promise.resolve(), `${caller} increment ${name}`).then((): Result<number> => {
      const next = (values.get(name) ?? 0) + 1
      values.set(name, next)
      log.push({ caller, key: name, kind: "increment", value: next })
      return [undefined, next]
    }),
  })
}

function checkLog(log: Event[], allowed: Map<number, number>, limit: number): void {
  let held = 0
  let refunds = 0
  let lastRemaining: number | undefined
  let refundsAtLast = 0
  for (const event of log) {
    if (event.kind !== "increment") continue
    if (event.key.endsWith(":refunds")) {
      held -= 1
      refunds += 1
      continue
    }
    if (event.key.endsWith(":rejected")) continue
    const remaining = allowed.get(event.caller)
    if (remaining === undefined) continue
    held += 1
    expect(held).toBeLessThanOrEqual(limit)
    expect(remaining).toBeLessThanOrEqual(limit - held)
    if (lastRemaining !== undefined && refunds === refundsAtLast) expect(remaining).toBeLessThanOrEqual(lastRemaining)
    lastRemaining = remaining
    refundsAtLast = refunds
  }
  expect(refunds).toBeLessThanOrEqual(allowed.size)
}

describe("rate limit drivers against KVRateLimit.tla", () => {
  for (const name of ["memory", "kv"] as const) {
    it(`${name} driver matches the fixed-window model for two window lengths, with rollover at the window end`, async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 3 }),
          fc.constantFrom<[number, number]>([1_000, 1_000], [1_000, 1_500], [1_500, 60_000], [1_000, 60_000]),
          fc.integer({ min: 1, max: 4 }),
          fc.integer({ min: 1, max: 3e7 }).map(minute => minute * 60_000),
          fc.array(command, { maxLength: 50 }),
          async (limit, windows, maxEntries, start, commands) => {
            const clock = { now: start }
            await play(name === "kv" ? setups.kv(clock) : setups.memory(clock, maxEntries), clock, limit, windows, commands)
          },
        ),
        propertyRuns(),
      )
    })
  }

  it("kv driver never holds more than limit slots when consume and refund calls interleave", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.integer({ min: 1, max: 3 }),
        fc.array(fc.boolean(), { minLength: 2, maxLength: 5 }),
        async (scheduler, limit, refunds) => {
          const log: Event[] = []
          const storage = scheduledKV(scheduler, log)
          const allowed = new Map<number, number>()
          const input: RateLimitDriverInput = { key: "user", limit, name: "model", windowMs: 60_000 }
          const callers = refunds.map(async (refund, caller) => {
            const driver = wrap(kvRateLimitDriver({ now: () => 1_000, storage: storage(caller) }))
            const result = await driver.consume(input)
            if (!result.allowed) return
            allowed.set(caller, result.remaining!)
            expect(result.remaining).toBeGreaterThanOrEqual(0)
            if (refund) await driver.refund(input)
          })
          await scheduler.waitFor(Promise.all(callers))
          checkLog(log, allowed, limit)
        },
      ),
      propertyRuns(),
    )
  })

  it("kv driver rejects a request whose credit read came before a refund landed", async () => {
    const clock = { now: 1_000 }
    const storage = memoryKV(clock)
    let entered!: () => void
    const reachedIncrement = new Promise<void>((resolve) => { entered = resolve })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const slow: RateLimitKVStorage = {
      ...storage,
      async increment(name, ttl) {
        entered()
        await gate
        return await storage.increment(name, ttl)
      },
    }
    const input: RateLimitDriverInput = { key: "user", limit: 1, windowMs: 60_000 }
    const first = wrap(kvRateLimitDriver({ now: () => clock.now, storage }))
    await expect(first.consume(input)).resolves.toMatchObject({ allowed: true })
    const second = wrap(kvRateLimitDriver({ now: () => clock.now, storage: slow })).consume(input)
    await reachedIncrement
    await first.refund(input)
    release()
    await expect(second).resolves.toMatchObject({ allowed: false })
    await expect(first.consume(input)).resolves.toMatchObject({ allowed: true })
  })

  for (const name of ["memory", "kv"] as const) {
    it(`${name} driver gives the refund of a request from before a reset to the counter after it`, async () => {
      const clock = { now: 1_000 }
      const { driver } = name === "kv" ? setups.kv(clock) : setups.memory(clock, 10)
      const input: RateLimitDriverInput = { key: "user", limit: 1, windowMs: 60_000 }
      await expect(driver.consume(input)).resolves.toMatchObject({ allowed: true })
      await driver.reset(input)
      await expect(driver.consume(input)).resolves.toMatchObject({ allowed: true })
      await driver.refund(input)
      await expect(driver.consume(input)).resolves.toMatchObject({ allowed: true })
    })
  }
})

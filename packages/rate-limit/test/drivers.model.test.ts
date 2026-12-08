import fc from "fast-check"
import { parseDuration } from "@vite-hub/runtime"
import { describe, expect, it } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import { durableObjectRateLimitDriver } from "../src/drivers/durable-object.ts"
import { kvRateLimitDriver } from "../src/drivers/kv.ts"
import { memoryRateLimitDriver } from "../src/drivers/memory.ts"
import { memoryDurableObjects } from "./fixtures/memory-durable-object.ts"

import type { Result } from "@vite-hub/runtime"
import type { RateLimitKVStorage } from "../src/drivers/kv.ts"
import type { RateLimitDriver, RateLimitDriverInput, RateLimitDriverPeekResult, RateLimitDriverRefundInput, RateLimitDriverResult } from "../src/types.ts"

const keys = ["a", "b"]

type Command =
  | { kind: "advance", ms: number }
  | { kind: "consume", key: number }
  | { kind: "peek", key: number }
  | { kind: "refund", pick: number }
  | { kind: "reset", key: number }

const key = fc.nat({ max: keys.length * 2 - 1 })
const command: fc.Arbitrary<Command> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("consume"), key }), weight: 4 },
  { arbitrary: fc.record({ kind: fc.constant("refund"), pick: fc.nat() }), weight: 2 },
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
  refund: (input: RateLimitDriverRefundInput) => Promise<void>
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
    async increment(name, { ttl }) {
      const item = live(name)
      const next = item ? { ...item, value: item.value + 1 } : { expiresAt: clock.now + parseDuration(ttl), value: 1 }
      values.set(name, next)
      return [undefined, next.value]
    },
  }
}

interface Setup {
  driver: Driver
  maxEntries?: number
  name: "durable-object" | "kv" | "memory"
}

const setups = {
  "durable-object": (clock: Clock): Setup => ({ driver: wrap(durableObjectRateLimitDriver({ binding: memoryDurableObjects(() => clock.now) })), name: "durable-object" }),
  kv: (clock: Clock): Setup => ({ driver: wrap(kvRateLimitDriver({ now: () => clock.now, storage: memoryKV(clock) })), name: "kv" }),
  memory: (clock: Clock, maxEntries: number): Setup => ({ driver: wrap(memoryRateLimitDriver({ maxEntries, now: () => clock.now })), maxEntries, name: "memory" }),
}

interface Held {
  entry: Entry
  key: number
  name: string
  token: string
}

async function play(setup: Setup, clock: Clock, limit: number, windows: [number, number], commands: Command[]): Promise<void> {
  const entries = new Map<string, Entry>()
  const held: Held[] = []
  const lastRemaining = new Map<string, number>()
  const windowOf = (index: number) => windows[Math.floor(index / keys.length)]!
  const input = (index: number): RateLimitDriverInput => ({ algorithm: "fixed-window", cost: 1, key: keys[index % keys.length]!, limit, name: "model", windowMs: windowOf(index) })
  const liveEntry = (name: string) => {
    const entry = entries.get(name)
    return entry && entry.resetAt > clock.now ? entry : undefined
  }
  const used = (entry: Entry) => setup.name === "memory" ? entry.count : entry.count + entry.rejected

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
          if (setup.name !== "memory") entry.rejected += 1
          entries.set(name, entry)
          expect(result).toEqual({ allowed: false, remaining: 0, resetAt, retryAfter: Math.max(1, Math.ceil((resetAt - clock.now) / 1_000)), used: used(entry) })
          expect(result.retryAfter).toBeLessThanOrEqual(Math.ceil(windowMs / 1_000))
          break
        }
        entry.count += 1
        entries.set(name, entry)
        expect(result).toEqual({ allowed: true, refundToken: expect.any(String), remaining: limit - entry.count, resetAt, used: used(entry) })
        expect(entry.count).toBeLessThanOrEqual(limit)
        held.push({ entry, key: step.key, name, token: result.refundToken! })
        const previous = lastRemaining.get(name)
        if (previous !== undefined) expect(result.remaining).toBeLessThanOrEqual(previous)
        lastRemaining.set(name, result.remaining!)
        break
      }
      case "refund": {
        if (held.length === 0) break
        const [request] = held.splice(step.pick % held.length, 1)
        await setup.driver.refund({ ...input(request!.key), token: request!.token })
        if (liveEntry(request!.name) !== request!.entry) break
        request!.entry.count -= 1
        lastRemaining.delete(request!.name)
        break
      }
      case "reset":
        await setup.driver.reset(input(step.key))
        entries.delete(name)
        lastRemaining.delete(name)
        break
      case "peek": {
        const entry = liveEntry(name)
        const remaining = setup.name === "durable-object" || setup.name === "kv" ? { remaining: limit - (entry?.count ?? 0) } : {}
        await expect(setup.driver.peek(input(step.key))).resolves.toEqual({ ...remaining, resetAt: entry?.resetAt, used: entry ? used(entry) : 0 })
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
  const held = new Map<string, number>()
  const refunds = new Map<string, number>()
  const admitted = new Map<string, number>()
  const last = new Map<string, { credits: number, remaining: number }>()
  const credits = new Map<string, number>()
  for (const event of log) {
    if (event.kind === "get" && (event.key.endsWith(":refunds") || event.key.endsWith(":rejected"))) credits.set(`${event.caller}:${event.key}`, event.value)
    if (event.kind !== "increment" || event.key.endsWith(":rejected") || event.key.endsWith(":generation")) continue
    if (event.key.endsWith(":refunds")) {
      const counter = event.key.slice(0, -":refunds".length)
      held.set(counter, (held.get(counter) ?? 0) - 1)
      refunds.set(counter, (refunds.get(counter) ?? 0) + 1)
      expect(refunds.get(counter)).toBeLessThanOrEqual(admitted.get(counter) ?? 0)
      continue
    }
    const remaining = allowed.get(event.caller)
    if (remaining === undefined) continue
    const count = (held.get(event.key) ?? 0) + 1
    held.set(event.key, count)
    admitted.set(event.key, (admitted.get(event.key) ?? 0) + 1)
    expect(count).toBeLessThanOrEqual(limit)
    expect(remaining).toBeLessThanOrEqual(limit - count)
    const previous = last.get(event.key)
    const read = (credits.get(`${event.caller}:${event.key}:refunds`) ?? 0) + (credits.get(`${event.caller}:${event.key}:rejected`) ?? 0)
    if (previous && read <= previous.credits) expect(remaining).toBeLessThanOrEqual(previous.remaining)
    last.set(event.key, { credits: read, remaining })
  }
}

describe("rate limit drivers against KVRateLimit.tla", () => {
  for (const name of ["memory", "kv", "durable-object"] as const) {
    it(`${name} driver matches the fixed-window model for two window lengths, with rollover at the window end`, async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 1, max: 3 }),
          fc.constantFrom<[number, number]>([1_000, 1_000], [1_000, 1_500], [1_500, 60_000], [1_000, 60_000]),
          fc.integer({ min: 1, max: 4 }),
          fc.integer({ min: 1, max: 3e7 }).map(minute => minute * 60_000),
          fc.array(command, { maxLength: 50, size: "max" }),
          async (limit, windows, maxEntries, start, commands) => {
            const clock = { now: start }
            await play(name === "memory" ? setups.memory(clock, maxEntries) : setups[name](clock), clock, limit, windows, commands)
          },
        ),
        propertyRuns(),
      )
    })
  }

  it("kv driver never holds more than limit slots when consume, refund, and reset calls interleave", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.scheduler(),
        fc.integer({ min: 1, max: 3 }),
        fc.array(fc.boolean(), { minLength: 2, maxLength: 5 }),
        fc.boolean(),
        async (scheduler, limit, refunds, reset) => {
          const log: Event[] = []
          const storage = scheduledKV(scheduler, log)
          const allowed = new Map<number, number>()
          const input: RateLimitDriverInput = { algorithm: "fixed-window", cost: 1, key: "user", limit, name: "model", windowMs: 60_000 }
          const callers = refunds.map(async (refund, caller) => {
            const driver = wrap(kvRateLimitDriver({ now: () => 1_000, storage: storage(caller) }))
            const result = await driver.consume(input)
            if (!result.allowed) return
            allowed.set(caller, result.remaining!)
            expect(result.remaining).toBeGreaterThanOrEqual(0)
            if (refund) await driver.refund({ ...input, token: result.refundToken! })
          })
          if (reset) callers.push(wrap(kvRateLimitDriver({ now: () => 1_000, storage: storage(refunds.length) })).reset(input))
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
      async increment(name, options) {
        entered()
        await gate
        return await storage.increment(name, options)
      },
    }
    const input: RateLimitDriverInput = { algorithm: "fixed-window", cost: 1, key: "user", limit: 1, windowMs: 60_000 }
    const first = wrap(kvRateLimitDriver({ now: () => clock.now, storage }))
    const allowed = await first.consume(input)
    expect(allowed).toMatchObject({ allowed: true })
    const second = wrap(kvRateLimitDriver({ now: () => clock.now, storage: slow })).consume(input)
    await reachedIncrement
    await first.refund({ ...input, token: allowed.refundToken! })
    release()
    await expect(second).resolves.toMatchObject({ allowed: false })
    await expect(first.consume(input)).resolves.toMatchObject({ allowed: true })
  })

  for (const name of ["memory", "kv", "durable-object"] as const) {
    it(`${name} driver ignores a refund from before a reset or a window end`, async () => {
      const clock = { now: 1_000 }
      const { driver } = name === "memory" ? setups.memory(clock, 10) : setups[name](clock)
      const input: RateLimitDriverInput = { algorithm: "fixed-window", cost: 1, key: "user", limit: 1, windowMs: 60_000 }
      const beforeReset = await driver.consume(input)
      await driver.reset(input)
      await expect(driver.consume(input)).resolves.toMatchObject({ allowed: true })
      await driver.refund({ ...input, token: beforeReset.refundToken! })
      await expect(driver.consume(input)).resolves.toMatchObject({ allowed: false })
      const lastInWindow = await driver.consume({ ...input, key: "other" })
      clock.now = 60_000
      await expect(driver.consume({ ...input, key: "other" })).resolves.toMatchObject({ allowed: true })
      await driver.refund({ ...input, key: "other", token: lastInWindow.refundToken! })
      await expect(driver.consume({ ...input, key: "other" })).resolves.toMatchObject({ allowed: false })
    })
  }
})

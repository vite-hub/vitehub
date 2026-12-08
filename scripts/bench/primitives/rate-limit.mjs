import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { repoRoot } from "../lib.mjs"
import { measure, parseBenchArgs, report } from "./harness.mjs"

const args = parseBenchArgs()
const out = args.out ? resolve(args.out) : undefined
const work = mkdtempSync(join(tmpdir(), "bench-rate-limit-"))
process.chdir(work)

const rateRequire = createRequire(join(repoRoot, "packages/rate-limit/package.json"))
const kvRequire = createRequire(join(repoRoot, "packages/kv/package.json"))
const load = name => import(pathToFileURL(rateRequire.resolve(name)).href)
const { createRateLimiter } = await load("@vite-hub/rate-limit")
const { memoryRateLimitDriver } = await load("@vite-hub/rate-limit/drivers/memory")
const { kvRateLimitDriver } = await load("@vite-hub/rate-limit/drivers/kv")
const { kv } = await import(pathToFileURL(kvRequire.resolve("@vite-hub/kv")).href)

const calls = { count: 0 }
const countingStorage = {
  get: (key) => { calls.count++; return kv.get(key) },
  increment: (key, options) => { calls.count++; return kv.increment(key, options) },
}
const counter = {
  reset: () => { calls.count = 0 },
  total: () => calls.count,
}

function counting(driver) {
  return {
    ...driver,
    consume: (input) => { calls.count++; return driver.consume(input) },
    peek: (input) => { calls.count++; return driver.peek(input) },
  }
}

function ok(label) {
  return (value) => {
    if (!value) throw new Error(`${label} did not run`)
  }
}

const policy = { limit: 1_000_000_000, window: "1h" }
const hour = 3_600_000
const results = []

for (const n of args.sizes) {
  const driver = memoryRateLimitDriver({ maxEntries: n + 10_000_000 })
  const limiter = createRateLimiter({ ...policy, driver: counting(driver), name: "bench" })
  const rawInput = key => ({ key, limit: policy.limit, name: "bench", windowMs: hour })
  for (let index = 0; index < n; index++) driver.consume(rawInput(`seed:${index}`))
  if (driver.size() !== n) throw new Error(`seeded ${driver.size()} entries, wanted ${n}`)
  const existing = index => `seed:${(index * 7919) % Math.max(n, 1)}`
  const fresh = index => `fresh:${n}:${Math.random()}:${index}`

  const memoryCases = {
    "memory consume existing key": {
      raw: async (index) => {
        calls.count++
        const [, result] = driver.consume(rawInput(existing(index)))
        return result.allowed
      },
      vitehub: async index => (await limiter.consume({ key: existing(index) }))[0] === undefined,
    },
    "memory consume new key": {
      raw: async (index) => {
        calls.count++
        const [, result] = driver.consume(rawInput(fresh(index)))
        return result.allowed
      },
      vitehub: async index => (await limiter.consume({ key: fresh(index) }))[0] === undefined,
    },
    "memory peek": {
      raw: async (index) => {
        calls.count++
        const [, result] = driver.peek(rawInput(existing(index)))
        return result.used > 0
      },
      vitehub: async (index) => {
        const [error, counter] = await limiter.peek({ key: existing(index) })
        return !error && counter.used > 0
      },
    },
  }
  for (const [name, variants] of Object.entries(memoryCases)) {
    results.push(await measure({ check: ok(name), count: counter, iterations: args.iterations * 20, name, rounds: args.rounds, size: n, variants }))
    console.error(`rate-limit ${name} n=${n} done`)
  }

  const entries = Array.from({ length: n }, (_, index) => ({ key: `seed:${index}`, value: index }))
  for (let offset = 0; offset < n; offset += 1000) {
    const [error] = await kv.setMany(entries.slice(offset, offset + 1000))
    if (error) throw error
  }
  const kvLimiter = createRateLimiter({ ...policy, driver: kvRateLimitDriver({ storage: countingStorage }), name: "bench" })
  const kvCases = {
    "kv-driver consume (raw: one kv.increment)": {
      raw: async (index) => {
        calls.count++
        const [error, value] = await kv.increment(`raw:${n}:${index % 1000}`, { ttl: policy.window })
        if (error) throw error
        return value
      },
      vitehub: async (index) => {
        const [error] = await kvLimiter.consume({ key: `k:${n}:${index % 1000}` })
        if (error?.code === "RATE_LIMIT_UNAVAILABLE") throw new Error(`kv driver unavailable: ${error.cause?.message}`)
        return error === undefined
      },
    },
  }
  for (const [name, variants] of Object.entries(kvCases)) {
    results.push(await measure({ check: ok(name), count: counter, iterations: Math.min(args.iterations, 100), name, rounds: args.rounds, size: n, variants }))
    console.error(`rate-limit ${name} n=${n} done`)
  }
}
await report(results, out, "driver calls (memory rows) or kv calls (kv row)")
rmSync(work, { force: true, recursive: true })
process.exit(0)

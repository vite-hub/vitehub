import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { repoRoot } from "../lib.mjs"
import { countFsCalls, measure, parseBenchArgs, report } from "./harness.mjs"

const args = parseBenchArgs()
const out = args.out ? resolve(args.out) : undefined
const work = mkdtempSync(join(tmpdir(), "bench-kv-"))
process.chdir(work)
const count = countFsCalls()

const kvRequire = createRequire(join(repoRoot, "packages/kv/package.json"))
const { kv } = await import(pathToFileURL(kvRequire.resolve("@vite-hub/kv")).href)
const { default: createRawDriver } = await import(pathToFileURL(kvRequire.resolve("unstorage/drivers/fs-lite")).href)

function ok(label) {
  return (value) => {
    if (value === undefined || value === false) throw new Error(`${label} returned ${String(value)}`)
  }
}

const results = []
for (const n of args.sizes) {
  const rawBase = join(work, `raw-${n}`)
  rmSync(rawBase, { force: true, recursive: true })
  mkdirSync(rawBase, { recursive: true })
  const raw = createRawDriver({ base: rawBase })
  const entries = Array.from({ length: n }, (_, index) => ({ key: `item:${index}`, value: { index, text: "x".repeat(64) } }))
  for (let offset = 0; offset < n; offset += 1000) {
    const [error] = await kv.setMany(entries.slice(offset, offset + 1000))
    if (error) throw error
    await Promise.all(entries.slice(offset, offset + 1000).map(entry => raw.setItem(entry.key.replaceAll(":", "_"), JSON.stringify(entry.value))))
  }
  const pick = index => (index * 7919) % n
  const rawKey = index => `item_${pick(index)}`
  const key = index => `item:${pick(index)}`
  const cases = {
    get: {
      check: ok("get"),
      raw: async index => (await raw.getItem(rawKey(index))) ?? undefined,
      vitehub: async (index) => {
        const [error, value] = await kv.get(key(index))
        if (error) throw error
        return value ?? undefined
      },
    },
    has: {
      check: ok("has"),
      raw: index => raw.hasItem(rawKey(index)),
      vitehub: async (index) => {
        const [error, value] = await kv.has(key(index))
        if (error) throw error
        return value
      },
    },
    set: {
      check: ok("set"),
      raw: async index => (await raw.setItem(rawKey(index), JSON.stringify({ index })), true),
      vitehub: async (index) => {
        const [error] = await kv.set(key(index), { index })
        if (error) throw error
        return true
      },
    },
    list100: {
      check: value => ok("list")(value >= Math.min(n, 100) ? value : undefined),
      raw: async () => (await raw.getKeys("")).slice(0, 100).length,
      vitehub: async () => {
        const [error, page] = await kv.list({ limit: 100 })
        if (error) throw error
        return page.keys.length
      },
    },
  }
  for (const [name, variants] of Object.entries(cases)) {
    const iterations = name === "list100" && n >= 100000 ? 3 : name === "list100" && n >= 1000 ? 20 : args.iterations
    const { check, ...rest } = variants
    results.push(await measure({ check, count, iterations, name, rounds: args.rounds, size: n, variants: rest }))
    console.error(`kv ${name} n=${n} done`)
  }
}
await report(results, out, "fs calls")
rmSync(work, { force: true, recursive: true })
process.exit(0)

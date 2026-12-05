import { writeFile } from "node:fs/promises"
import fs from "node:fs"
import fsp from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { loadavg } from "node:os"
import { parseArgs } from "node:util"

import { fingerprint, summarize } from "../lib.mjs"

export function parseBenchArgs(extra = {}) {
  const { values } = parseArgs({
    options: {
      iterations: { default: "300", type: "string" },
      out: { type: "string" },
      rounds: { default: "10", type: "string" },
      sizes: { default: "10,1000,100000", type: "string" },
      ...extra,
    },
  })
  return { ...values, iterations: Number(values.iterations), rounds: Number(values.rounds), sizes: values.sizes.split(",").map(Number) }
}

const counted = ["readFile", "writeFile", "rename", "rm", "stat", "unlink", "readdir", "opendir", "mkdir", "utimes", "link", "lstat", "rmdir", "open"]

const countedCallbacks = ["mkdir", "rmdir", "stat", "lstat", "utimes", "readdir", "readFile", "writeFile", "rename", "unlink", "open", "existsSync", "statSync", "readFileSync", "writeFileSync", "readdirSync", "mkdirSync", "unlinkSync", "renameSync"]

export function countFsCalls() {
  const counts = new Map()
  for (const name of counted) {
    const original = fsp[name]
    fsp[name] = (...args) => {
      counts.set(name, (counts.get(name) ?? 0) + 1)
      return original.apply(fsp, args)
    }
  }
  for (const name of countedCallbacks) {
    const original = fs[name]
    fs[name] = (...args) => {
      counts.set(`fs.${name}`, (counts.get(`fs.${name}`) ?? 0) + 1)
      return original.apply(fs, args)
    }
  }
  syncBuiltinESMExports()
  return {
    reset: () => counts.clear(),
    total: () => [...counts.values()].reduce((sum, value) => sum + value, 0),
  }
}

export async function measure({ before, check, count, iterations, name, rounds, size, variants }) {
  const entries = Object.entries(variants)
  const perOp = {}
  for (const [label, run] of entries) {
    for (let index = 0; index < 20; index++) check(await run(index))
    const counter = count?.[label] ?? count
    await before?.(label)
    if (counter?.reset) {
      counter.reset()
      for (let index = 0; index < 50; index++) await run(index)
      perOp[label] = counter.total() / 50
    }
  }
  const samples = Object.fromEntries(entries.map(([label]) => [label, []]))
  let done = 0
  for (let round = 0; round < rounds; round++) {
    const order = round % 2 ? [...entries].reverse() : entries
    for (const [label, run] of order) {
      await before?.(label)
      const started = performance.now()
      for (let index = 0; index < iterations; index++) {
        check(await run(index))
        done++
      }
      samples[label].push((iterations / (performance.now() - started)) * 1000)
    }
  }
  const result = { call: name, done, iterations, load: loadavg()[0], n: size, perOp, rounds }
  for (const [label] of entries) result[label] = { ...summarize(samples[label]), samples: samples[label] }
  return result
}

export function ratioOf(result, fast, slow) {
  return Math.round((result[fast].median / result[slow].median) * 100) / 100
}

export async function report(results, out, unit) {
  const lines = ["call | n | vitehub ops/s median (min) | raw ops/s median (min) | ratio raw/vitehub (median) | count per op vitehub / raw | load"]
  for (const result of results) {
    const vitehub = result.vitehub
    const raw = result.raw
    lines.push(`${result.call} | ${result.n} | ${vitehub.median} (${vitehub.min}) | ${raw.median} (${raw.min}) | ${ratioOf(result, "raw", "vitehub")} | ${result.perOp.vitehub} / ${result.perOp.raw} ${unit} | ${result.load}`)
  }
  console.log(lines.join("\n"))
  if (out) await writeFile(out, `${JSON.stringify({ machine: fingerprint(), results }, null, 2)}\n`)
}

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { compareOptions, loadVariants, printGain } from "./compare.mjs"
import { countFsCalls, measure, parseBenchArgs, report } from "./harness.mjs"

const args = parseBenchArgs(compareOptions)
const out = args.out ? resolve(args.out) : undefined
const count = countFsCalls()
const drivers = await loadVariants("packages/blob", "drivers/fs.ts", args.baseline)
const body = new TextEncoder().encode("x".repeat(256))

function ok(label) {
  return (value) => {
    if (value === undefined || value === false || value === null) throw new Error(`${label} returned ${String(value)}`)
  }
}

async function inBatches(total, run, size = 100) {
  for (let offset = 0; offset < total; offset += size) {
    await Promise.all(Array.from({ length: Math.min(size, total - offset) }, (_, index) => run(offset + index)))
  }
}

const results = []
for (const n of args.sizes) {
  const work = mkdtempSync(join(tmpdir(), "bench-blob-"))
  const base = join(work, "store")
  const rawBase = join(work, "raw")
  const looseBase = join(work, "loose")
  mkdirSync(base, { recursive: true })
  mkdirSync(rawBase, { recursive: true })
  mkdirSync(looseBase, { recursive: true })
  const names = Object.fromEntries(Object.entries(drivers).map(([label, module]) => [label, module.createDriver({ base, driver: "fs" })]))
  const path = index => `d${index % 100}/f${index}.txt`
  await inBatches(n, async index => await names.vitehub.put(path(index), body, { contentType: "text/plain" }))
  for (let index = 0; index < 100; index++) mkdirSync(join(rawBase, `d${index}`), { recursive: true })
  for (let index = 0; index < 100; index++) mkdirSync(join(looseBase, `d${index}`), { recursive: true })
  await inBatches(n, async index => await writeFile(join(rawBase, path(index)), body))
  for (let index = 0; index < n; index++) writeFileSync(join(looseBase, path(index)), body)
  const loose = Object.fromEntries(Object.entries(drivers).map(([label, module]) => [label, module.createDriver({ base: looseBase, driver: "fs" })]))
  mkdirSync(join(base, "outside"), { recursive: true })
  mkdirSync(join(rawBase, "outside"), { recursive: true })
  for (let index = 0; index < 20; index++) {
    writeFileSync(join(base, "outside", `e${index}.txt`), body)
    writeFileSync(join(rawBase, "outside", `e${index}.txt`), body)
  }
  const pick = index => (index * 7919) % n
  let sequence = 0
  const cases = {
    head: {
      raw: async index => await stat(join(rawBase, path(pick(index)))),
      variants: label => async index => await names[label].head(path(pick(index))),
    },
    "head of a file added outside the driver": {
      raw: async index => await stat(join(rawBase, "outside", `e${index % 20}.txt`)),
      variants: label => async index => await names[label].head(`outside/e${index % 20}.txt`),
    },
    "head without sidecar": {
      raw: async index => await stat(join(looseBase, path(pick(index)))),
      variants: label => async index => await loose[label].head(path(pick(index))),
    },
    get: {
      raw: async index => await readFile(join(rawBase, path(pick(index)))),
      variants: label => async index => await names[label].get(path(pick(index))),
    },
    put: {
      raw: async () => {
        const key = join(rawBase, `new-${sequence++}.txt`)
        await writeFile(`${key}.tmp`, body)
        await rename(`${key}.tmp`, key)
        return true
      },
      variants: label => async () => await names[label].put(`new/${label}-${sequence++}.txt`, body, { contentType: "text/plain" }),
    },
    "put overwrite": {
      raw: async (index) => {
        const key = join(rawBase, path(pick(index)))
        await writeFile(`${key}.tmp`, body)
        await rename(`${key}.tmp`, key)
        return true
      },
      variants: label => async index => await names[label].put(path(pick(index)), body, { contentType: "text/plain" }),
    },
    "put then delete": {
      raw: async () => {
        const key = join(rawBase, `gone-${sequence++}.txt`)
        await writeFile(key, body)
        await rm(key)
        return true
      },
      variants: label => async () => {
        const key = `gone/${label}-${sequence++}.txt`
        await names[label].put(key, body, {})
        return await names[label].delete([key]) ?? true
      },
    },
    "list limit 100": {
      raw: async () => (await readdir(rawBase)).slice(0, 100),
      variants: label => async () => (await names[label].list({ limit: 100 })).blobs,
    },
    "list prefix d5/": {
      raw: async () => await readdir(join(rawBase, "d5")),
      variants: label => async () => (await names[label].list({ limit: 100, prefix: "d5/" })).blobs,
    },
    "list folded": {
      raw: async () => await readdir(rawBase),
      variants: label => async () => (await names[label].list({ folded: true, limit: 100 })).folders,
    },
  }
  for (const [name, spec] of Object.entries(cases)) {
    const variants = { raw: spec.raw }
    for (const label of Object.keys(names)) variants[label] = spec.variants(label)
    const slow = n >= 100000 && name.startsWith("list") ? 20 : n >= 100000 && name === "head without sidecar" ? 50 : args.iterations
    results.push(await measure({ check: ok(name), count, iterations: slow, name, rounds: args.rounds, size: n, variants }))
    console.error(`blob ${name} n=${n} done`)
  }
  rmSync(work, { force: true, recursive: true })
}
await report(results, out, "fs calls")
printGain(results)
process.exit(0)

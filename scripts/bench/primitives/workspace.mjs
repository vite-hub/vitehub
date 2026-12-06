import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { appendFile, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { compareOptions, loadVariants, printGain } from "./compare.mjs"
import { countFsCalls, measure, parseBenchArgs, report } from "./harness.mjs"

const args = parseBenchArgs({ ...compareOptions, skip: { default: "", type: "string" }, stores: { default: "memory,local", type: "string" } })
const out = args.out ? resolve(args.out) : undefined
const count = countFsCalls()
const defines = await loadVariants("packages/workspace", "core/define.ts", args.baseline)
const registries = await loadVariants("packages/workspace", "core/registry.ts", args.baseline)
const workspaces = await loadVariants("packages/workspace", "core/workspace.ts", args.baseline)
const fsOps = await loadVariants("packages/workspace", "fs-ops.ts", args.baseline)
const labels = Object.keys(workspaces)

function ok(label) {
  return (value) => {
    if (value === undefined || value === false || value === null) throw new Error(`${label} returned ${String(value)}`)
  }
}

async function inBatches(total, run, size = 50) {
  for (let offset = 0; offset < total; offset += size) {
    await Promise.all(Array.from({ length: Math.min(size, total - offset) }, (_, index) => run(offset + index)))
  }
}

const results = []
for (const driver of args.stores.split(",")) {
  for (const n of args.sizes) {
    const work = mkdtempSync(join(tmpdir(), `bench-workspace-${driver}-`))
    const roots = Object.fromEntries(labels.map(label => [label, join(work, label)]))
    const rawRoot = join(work, "raw")
    const rawMap = new Map()
    const handles = {}
    for (const label of labels) {
      mkdirSync(roots[label], { recursive: true })
      const store = driver === "local" ? { driver, locks: "process", root: roots[label] } : { driver }
      const definition = registries[label].registerWorkspace(`bench-${driver}-${n}-${label}`, defines[label].defineWorkspace({ store }))
      handles[label] = { definition, workspace: workspaces[label].createWorkspace(definition) }
    }
    const path = index => `d${index % 100}/f${index}.txt`
    const smallPath = index => `small/f${index}.txt`
    const seeded = performance.now()
    for (const label of labels) {
      await handles[label].workspace.mkdir("small", { recursive: true })
      await inBatches(n, async index => await handles[label].workspace.writeFile(path(index), `content ${index}`))
      await inBatches(10, async index => await handles[label].workspace.writeFile(smallPath(index), "x"))
    }
    console.error(`workspace ${driver} n=${n} seeded in ${Math.round(performance.now() - seeded)} ms`)
    mkdirSync(rawRoot, { recursive: true })
    for (let index = 0; index < 100; index++) mkdirSync(join(rawRoot, `d${index}`), { recursive: true })
    for (let index = 0; index < n; index++) {
      if (driver === "local") await writeFile(join(rawRoot, path(index)), `content ${index}`)
      else rawMap.set(path(index), `content ${index}`)
    }
    if (driver === "local") mkdirSync(join(rawRoot, "small"))
    for (let index = 0; index < 10; index++) {
      if (driver === "local") await writeFile(join(rawRoot, smallPath(index)), "x")
      else rawMap.set(smallPath(index), "x")
    }
    const pick = index => (index * 7919) % n
    let sequence = 0
    const rawWrite = async (key, value) => {
      if (driver !== "local") return rawMap.set(key, value)
      await writeFile(`${join(rawRoot, key)}.tmp`, value)
      await rename(`${join(rawRoot, key)}.tmp`, join(rawRoot, key))
    }
    const cases = {
      readFile: {
        raw: async index => driver === "local" ? await readFile(join(rawRoot, path(pick(index))), "utf8") : rawMap.get(path(pick(index))),
        variants: label => async index => await handles[label].workspace.readFile(path(pick(index))),
      },
      stat: {
        raw: async index => driver === "local" ? await stat(join(rawRoot, path(pick(index)))) : rawMap.has(path(pick(index))),
        variants: label => async index => await handles[label].workspace.stat(path(pick(index))),
      },
      exists: {
        raw: async index => driver === "local" ? await stat(join(rawRoot, path(pick(index)))).then(() => true) : rawMap.has(path(pick(index))),
        variants: label => async index => await handles[label].workspace.exists(path(pick(index))) || undefined,
      },
      "writeFile overwrite": {
        raw: async index => (await rawWrite(path(pick(index)), `edit ${index}`), true),
        variants: label => async index => await handles[label].workspace.writeFile(path(pick(index)), `edit ${index}`),
      },
      "writeFile new": {
        raw: async () => (await rawWrite(`d1/new-${sequence++}.txt`, "new"), true),
        variants: label => async () => await handles[label].workspace.writeFile(`d1/new-${label}-${sequence++}.txt`, "new"),
      },
      "list small directory": {
        raw: async () => driver === "local" ? await readdir(join(rawRoot, "small")) : [...rawMap.keys()].filter(key => key.startsWith("small/")),
        variants: label => async () => await handles[label].workspace.list("small"),
      },
      appendFile: {
        raw: async () => (driver === "local" ? await appendFile(join(rawRoot, "log.txt"), "line\n") : rawMap.set("log.txt", `${rawMap.get("log.txt") ?? ""}line\n`), true),
        variants: label => async () => (await fsOps[label].appendWorkspaceFile(handles[label].workspace, "log.txt", "line\n"), true),
      },
      "copy one file": {
        raw: async index => (driver === "local" ? await writeFile(join(rawRoot, `d2/copy-${sequence++}.txt`), await readFile(join(rawRoot, path(pick(index))))) : rawMap.set(`d2/copy-${sequence++}.txt`, rawMap.get(path(pick(index)))), true),
        variants: label => async index => (await fsOps[label].copyWorkspacePath(handles[label].workspace, path(pick(index)), `d2/copy-${label}-${sequence++}.txt`), true),
      },
      "write then rm": {
        raw: async () => {
          const key = `gone-${sequence++}.txt`
          await rawWrite(key, "x")
          if (driver === "local") await rm(join(rawRoot, key))
          else rawMap.delete(key)
          return true
        },
        variants: label => async () => {
          const key = `gone-${label}-${sequence++}.txt`
          await handles[label].workspace.writeFile(key, "x")
          await handles[label].workspace.rm(key)
          return true
        },
      },
      glob: {
        raw: async () => driver === "local" ? await import("node:fs/promises").then(module => module.readdir(join(rawRoot, "d5"))) : [...rawMap.keys()].filter(key => key.startsWith("d5/")),
        variants: label => async () => await handles[label].workspace.glob("d5/*.txt"),
      },
    }
    for (const [name, spec] of Object.entries(cases)) {
      if (args.skip.split(",").includes(`${driver} ${name}@${n}`)) continue
      const variants = { raw: spec.raw }
      for (const label of labels) variants[label] = spec.variants(label)
      const slow = n >= 100000 && (name === "glob" || name === "list small directory") ? 10 : args.iterations
      results.push(await measure({ check: ok(name), count, iterations: slow, name: `${driver} ${name}`, rounds: args.rounds, size: n, variants }))
      console.error(`workspace ${driver} ${name} n=${n} done`)
    }
    rmSync(work, { force: true, recursive: true })
  }
}
await report(results, out, "fs calls")
printGain(results)
process.exit(0)

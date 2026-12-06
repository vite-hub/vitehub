import { resolve } from "node:path"

import { measure, parseBenchArgs, report } from "./harness.mjs"
import { repoRoot } from "../lib.mjs"

const args = parseBenchArgs()
const out = args.out ? resolve(args.out) : undefined
const { createHarness, until } = await import(resolve(repoRoot, "packages/sync/test/client-harness.ts"))

const results = []
for (const n of args.sizes) {
  const harness = createHarness()
  harness.server.live = false
  for (let index = 0; index < n; index++) harness.server.write({ id: `row-${index}`, ownerId: "ada", title: `todo ${index}` })
  const { store } = harness.open()
  await until(() => store.getState().rows.length === n, 120000)
  const raw = new Map(store.getState().rows.map(row => [row.id, row]))
  const pick = index => `row-${(index * 7919) % n}`
  let sequence = 0
  const cases = {
    "get one row": {
      raw: index => raw.get(pick(index)) !== undefined,
      vitehub: index => store.get(pick(index)) !== undefined,
    },
    "update one row, read state": {
      raw: (index) => {
        raw.set(pick(index), { id: pick(index), ownerId: "ada", title: `raw ${index}` })
        return [...raw.values()].length > 0
      },
      vitehub: (index) => {
        store.update(pick(index), { title: `edit ${index}` })
        return store.getState().rows.length > 0
      },
    },
    "insert one row, read state": {
      raw: () => {
        const id = `raw-${sequence++}`
        raw.set(id, { id, ownerId: "ada", title: "new" })
        return [...raw.values()].length > 0
      },
      vitehub: () => {
        store.insert({ id: `new-${sequence++}`, title: "new" })
        return store.getState().rows.length > 0
      },
    },
    "insert one row": {
      raw: () => {
        const id = `rawb-${sequence++}`
        raw.set(id, { id, ownerId: "ada", title: "new" })
        return true
      },
      vitehub: () => {
        store.insert({ id: `newb-${sequence++}`, title: "new" })
        return true
      },
    },
  }
  for (const [name, spec] of Object.entries(cases)) {
    const iterations = n >= 100000 ? 20 : args.iterations
    results.push(await measure({ check: value => value === true, iterations, name, rounds: args.rounds, size: n, variants: { raw: async index => spec.raw(index), vitehub: async index => spec.vitehub(index) } }))
    console.error(`sync-client ${name} n=${n} done`)
  }
  harness.close()
}
await report(results, out, "calls")
process.exit(0)

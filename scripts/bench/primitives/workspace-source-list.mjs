import { mkdtempSync, rmSync } from "node:fs"
import { loadavg, tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"

import { summarize } from "../lib.mjs"
import { compareOptions, loadVariants } from "./compare.mjs"

const usage = `Usage:
  node --experimental-transform-types scripts/bench/primitives/workspace-source-list.mjs [--concurrency N] [--directories N] [--files N] [--rounds N] [--baseline dir]

Lists every directory of a materialized startup Source through an Invocation overlay, the walk a hosted session does
before it copies files, and compares it with the same walk on the raw local store (locks: "process"). --concurrency
runs that many overlays at once, like concurrent Agent Invocations. The facade forwards the store and metadata targets
like useWorkspaceFacade does; without them the overlay rematerializes the whole Source on the first list. --baseline points at another copy of
packages/workspace, such as one extracted from origin/main, to compare both in one run.`

const { values } = parseArgs({
  options: {
    ...compareOptions,
    concurrency: { default: "1", type: "string" },
    directories: { default: "52", type: "string" },
    files: { default: "5", type: "string" },
    help: { type: "boolean" },
    rounds: { default: "5", type: "string" },
  },
})
if (values.help) {
  console.log(usage)
  process.exit(0)
}
const [concurrency, directories, perDirectory, rounds] = [values.concurrency, values.directories, values.files, values.rounds].map(Number)
const modules = {
  index: await loadVariants("packages/workspace", "index.ts", values.baseline),
  local: await loadVariants("packages/workspace", "storage/local.ts", values.baseline),
  metadataTarget: await loadVariants("packages/workspace", "storage/metadata-target.ts", values.baseline),
  resolution: await loadVariants("packages/workspace", "sources/resolution.ts", values.baseline),
  storeTarget: await loadVariants("packages/workspace", "storage/target.ts", values.baseline),
  workspace: await loadVariants("packages/workspace", "core/workspace.ts", values.baseline),
}
const files = Array.from({ length: directories * perDirectory }, (_, index) => ({
  content: `file ${index}\n`.repeat(20),
  path: `group-${index % directories % 6}/dir-${index % directories}/file-${index}.md`,
}))
const invocation = { context: { entries: () => new Map().entries(), get: () => undefined, has: () => false, toJSON: () => ({}) } }

function facade(label, workspace) {
  const result = {
    fs: {
      exists: async path => await workspace.exists(path),
      glob: async (pattern, options) => await workspace.glob(pattern, options),
      list: async (path, options) => await workspace.list(path, options),
      materializeSources: async options => await workspace.materializeSources(options),
      readFile: async (path, options) => await workspace.readFile(path, options),
      search: async query => await workspace.search(query),
      stat: async path => await workspace.stat(path),
    },
    getMeta: async key => await workspace.getMeta?.(key),
    history: workspace.history,
    tools: { inspect: () => ({}), none: () => ({}) },
  }
  modules.metadataTarget[label].forwardWorkspaceMetadataTarget(workspace, result)
  modules.storeTarget[label].forwardWorkspaceStoreTarget(workspace, result)
  return result
}

async function walk(list) {
  let count = 0
  const queue = [""]
  for (const directory of queue) {
    for (const entry of await list(directory)) {
      count++
      if (entry.type === "directory") queue.push(entry.path)
    }
  }
  return { count, directories: queue.length }
}

async function time(run) {
  const started = performance.now()
  const walks = await Promise.all(Array.from({ length: concurrency }, run))
  return { ms: performance.now() - started, walk: walks[0] }
}

const lines = ["variant | concurrency | listed directories | raw walk ms median (min) | overlay walk ms median (min) | overlay/raw | load"]
for (const label of Object.keys(modules.workspace)) {
  const root = mkdtempSync(join(tmpdir(), `bench-workspace-source-list-${label}-`))
  try {
    const definition = {
      name: "bench-source-list",
      sources: { docs: modules.index[label].custom({ files, materialize: "startup", mount: "docs" }) },
      store: { driver: "local", locks: "process", root },
    }
    const base = modules.workspace[label].createWorkspace(definition)
    await base.materializeSources()
    const store = modules.local[label].createLocalWorkspaceStore(root, { locks: "process" })
    const raw = []
    const overlay = []
    let walked
    for (let round = 0; round < rounds; round++) {
      raw.push((await time(async () => await walk(async path => await store.list(path)))).ms)
      const result = await time(async () => {
        const { workspace } = await modules.resolution[label].createWorkspaceSourceResolutionFacade(facade(label, base), definition, { invocation, overlay: true })
        return await walk(async path => await workspace.fs.list(path))
      })
      overlay.push(result.ms)
      walked = result.walk
    }
    const [rawSummary, overlaySummary] = [summarize(raw), summarize(overlay)]
    lines.push(`${label} | ${concurrency} | ${walked.directories} | ${rawSummary.median} (${rawSummary.min}) | ${overlaySummary.median} (${overlaySummary.min}) | ${Math.round(overlaySummary.median / rawSummary.median * 10) / 10} | ${loadavg()[0].toFixed(1)}`)
  }
  finally {
    rmSync(root, { force: true, recursive: true })
  }
}
console.log(lines.join("\n"))

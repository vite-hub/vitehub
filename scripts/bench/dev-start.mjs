import { fork } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { createRequire, syncBuiltinESMExports } from "node:module"
import { dirname, join, resolve, sep } from "node:path"
import { parseArgs } from "node:util"

import { fingerprint, repoRoot, summarize } from "./lib.mjs"

const usage = `Usage: vp run bench dev-start [--sizes 10,100,1000] [--runs 5] [--warmup 1] [--out file] [--keep] [--budget file] [--config-file]

Generates one app for each size with that many Definitions spread over Agents, Workflows, Schedules, Queues,
Rate Limits, and Workspaces. For each run it starts the Vite dev server in a fresh process and records:
  listen     ms from process start until the server listens
  response   ms from process start until the first response of /api/bench-health
  manifest   ms from changing the ID of one Rate Limit until .vitehub/rate-limit/manifest.json names it
  rediscover ms from that change until its hot update hooks finish in all Vite environments
  *Cpu       CPU ms of the dev server process for listen, response, and rediscover
Each child disables the Node compile cache so warmups cannot change the response/listen baseline.
After startup goes idle, the child collects garbage before timing the route edit.
The last warmup counts the Definition files read and parsed in each phase. With no warmup, a separate
process collects counts after the timed runs.

--budget file compares the medians of each size with the limits in file, such as scripts/bench/dev-start.budget.json,
prints a table, and exits 1 when a value is above its limit or a size has none. The limits are the median of the
per-run response/listen ratios (adjusted for listenFloor) and ms ceilings for listen, response, and rediscover.

--config-file moves the ViteHub options from vite.config.ts to vitehub.config.ts.`

/**
 * @typedef {{ definitions: number, listen: { median: number }, response: { median: number }, rediscover: { median: number }, samples: { listenMs: number, responseMs: number }[] }} Result
 * @typedef {{ definitions: number, metric: string, value: number, limit?: number, unit: string, ok: boolean, raw: string }} BudgetRow
 */

const round = value => Math.round(value * 100) / 100

/** @param {Result["samples"]} samples */
function medianResponseOverListen(samples, listenFloor = 0) {
  const ratios = samples.map(({ listenMs, responseMs }) => (responseMs + Math.max(0, listenFloor - listenMs)) / Math.max(listenFloor, listenMs)).sort((left, right) => left - right)
  const middle = Math.floor(ratios.length / 2)
  return ratios.length % 2 ? ratios[middle] : (ratios[middle - 1] + ratios[middle]) / 2
}

/**
 * @param {Result[]} results
 * @param {Record<string, { responseOverListen?: number, listenFloor?: number, listen?: number, response?: number, rediscover?: number }>} budget
 * @returns {BudgetRow[]}
 */
export function checkBudget(results, budget) {
  const check = (definitions, metric, value, limit, unit, raw) => ({ definitions, limit, metric, ok: typeof limit === "number" && value <= limit, raw, unit, value })
  return results.flatMap((result) => {
    const limits = budget[result.definitions]
    const { listen, rediscover, response } = result
    const raw = `response ${response.median} ms, listen ${listen.median} ms (medians)` + (limits?.listenFloor ? `, listen floor ${limits.listenFloor} ms` : "")
    return [
      check(result.definitions, "response/listen", medianResponseOverListen(result.samples, limits?.listenFloor), limits?.responseOverListen, "", raw),
      check(result.definitions, "listen", listen.median, limits?.listen, " ms", raw),
      check(result.definitions, "response", response.median, limits?.response, " ms", raw),
      check(result.definitions, "rediscover", rediscover.median, limits?.rediscover, " ms", `rediscover ${rediscover.median} ms`),
    ]
  })
}

/** @param {BudgetRow[]} rows */
export function formatBudget(rows) {
  const lines = rows.map((row) => {
    const over = typeof row.limit === "number" ? row.value - row.limit : undefined
    const result = row.ok ? "ok" : over === undefined ? "no budget" : `over by ${over < 0.01 ? "<0.01" : round(over)}${row.unit}`
    return [
      String(row.definitions).padStart(11),
      row.metric.padEnd(15),
      `${round(row.value)}${row.unit}`.padStart(10),
      (typeof row.limit === "number" ? `${row.limit}${row.unit}` : "none").padStart(10),
      result.padEnd(14),
      row.raw,
    ].join("  ")
  })
  return [`${"Definitions".padStart(11)}  ${"metric".padEnd(15)}  ${"value".padStart(10)}  ${"limit".padStart(10)}  ${"result".padEnd(14)}  raw times`, ...lines].join("\n")
}

const kinds = [
  {
    dir: "agents",
    source: index => `import { defineAgent } from "vite-hub/agent"\n\nexport default defineAgent({\n  description: "Bench Agent ${index}.",\n  driver: {\n    async run() {\n      return { text: "agent-${index}" }\n    },\n  },\n})\n`,
  },
  {
    dir: "workflows",
    source: index => `import { defineWorkflow } from "vite-hub/workflow"\n\nexport default defineWorkflow<{ value: number }>({\n  run: async ({ payload }) => ({ value: payload.value + ${index} }),\n})\n`,
  },
  {
    dir: "schedules",
    source: index => `import { defineSchedule } from "vite-hub/schedule"\n\nexport default defineSchedule({\n  cron: "${index % 60} * * * *",\n  run: () => ({ marker: "schedule-${index}" }),\n})\n`,
  },
  {
    dir: "queues",
    source: index => `import { defineQueue } from "vite-hub/queue"\n\nexport default defineQueue<{ value: number }>({\n  run: async ({ payload }) => ({ value: payload.value + ${index} }),\n})\n`,
  },
  {
    dir: "api/limited",
    file: index => `limited-${index}.get.ts`,
    source: index => `import { requireRateLimit } from "vite-hub/rate-limit"\n\nexport default async (event: Request) => {\n  await requireRateLimit(event, "limit-${index}", { key: "bench", limit: ${index + 1}, window: "1m" })\n  return { ok: ${index} }\n}\n`,
  },
  {
    dir: "workspaces",
    source: () => `import { defineWorkspace } from "vite-hub/workspace"\n\nexport default defineWorkspace({\n  store: { driver: "memory" },\n})\n`,
  },
]

const manifestFile = ".vitehub/rate-limit/manifest.json"
const touchedRoute = "server/api/limited/limited-0.get.ts"
const touchedId = "limit-touched"

export function generateApp(directory, count, { configFile = false } = {}) {
  rmSync(directory, { force: true, recursive: true })
  const server = join(directory, "server")
  for (let index = 0; index < count; index++) {
    const kind = kinds[index % kinds.length]
    const number = Math.floor(index / kinds.length)
    const name = kind.file?.(number) ?? `${kind.dir.split("/").at(-1).replace(/s$/, "")}-${number}.ts`
    const file = join(server, kind.dir, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, kind.source(number))
  }
  mkdirSync(join(server, "api"), { recursive: true })
  writeFileSync(join(server, "api/bench-health.get.ts"), "export default () => ({ ok: true })\n")
  writeFileSync(join(directory, "package.json"), `${JSON.stringify({ name: `bench-dev-start-${count}`, private: true, type: "module" }, null, 2)}\n`)
  const options = `{ host: "node", kv: true, rateLimit: true, agent: { models: { emulate: false } } }`
  if (configFile) writeFileSync(join(directory, "vitehub.config.ts"), `import { defineVitehubConfig } from "vite-hub"\n\nexport default defineVitehubConfig(${options})\n`)
  writeFileSync(join(directory, "vite.config.ts"), `import { defineConfig } from "vite"\nimport { vitehub } from "vite-hub"\n\nexport default defineConfig({\n  plugins: [vitehub(${configFile ? "" : options})],\n})\n`)
}

function counter(appRoot) {
  const serverDir = `${join(appRoot, "server")}${sep}`
  const reads = []
  const parses = []
  const lists = []
  const traces = []
  process.on("exit", () => {
    if (traces.length) writeFileSync(join(appRoot, "traces.txt"), [...new Map(traces.map(trace => [trace, 0])).keys()].map(trace => `${traces.filter(item => item === trace).length}x\n${trace}`).join("\n\n"))
  })
  const inServer = path => typeof path === "string" && path.startsWith(serverDir)
  const pathOf = (file) => {
    if (file instanceof URL) return file.pathname
    return typeof file === "string" ? resolve(file) : undefined
  }
  const fs = createRequire(import.meta.url)("node:fs")
  const readFileSync = fs.readFileSync
  const readFile = fs.readFile
  const promisesReadFile = fs.promises.readFile
  fs.readFileSync = function (file, ...rest) {
    const path = pathOf(file)
    if (inServer(path)) {
      reads.push(path)
      if (process.env.DEV_START_TRACE && path.endsWith(process.env.DEV_START_TRACE)) traces.push(new Error("read").stack.split("\n").slice(2, 7).join("\n"))
    }
    return readFileSync.call(this, file, ...rest)
  }
  fs.readFile = function (file, ...rest) {
    const path = pathOf(file)
    if (inServer(path)) reads.push(path)
    return readFile.call(this, file, ...rest)
  }
  fs.promises.readFile = function (file, ...rest) {
    const path = pathOf(file)
    if (inServer(path)) reads.push(path)
    return promisesReadFile.call(this, file, ...rest)
  }
  const readdirSync = fs.readdirSync
  const readdir = fs.promises.readdir
  fs.readdirSync = function (directory, ...rest) {
    const path = pathOf(directory)
    if (inServer(`${path}${sep}`)) lists.push(path)
    return readdirSync.call(this, directory, ...rest)
  }
  fs.promises.readdir = function (directory, ...rest) {
    const path = pathOf(directory)
    if (inServer(`${path}${sep}`)) lists.push(path)
    return readdir.call(this, directory, ...rest)
  }
  syncBuiltinESMExports()
  const viteRequire = createRequire(join(dirname(createRequire(join(appRoot, "package.json")).resolve("vite")), "../../rolldown/shared/index.mjs"))
  const binding = viteRequire(viteBindingSpecifier(viteRequire))
  for (const method of ["parseSync", "parse"]) {
    const original = binding[method]
    binding[method] = function (file, ...rest) {
      const path = typeof file === "string" ? resolve(appRoot, file) : ""
      parses.push(path)
      if (process.env.DEV_START_TRACE && path.endsWith(process.env.DEV_START_TRACE)) traces.push(new Error("parse").stack.split("\n").slice(2, 7).join("\n"))
      return original.call(this, file, ...rest)
    }
  }
  return {
    snapshot() {
      const parsedInServer = parses.filter(inServer)
      return {
        directoriesListed: new Set(lists).size,
        filesParsed: new Set(parsedInServer).size,
        lists: lists.length,
        filesRead: new Set(reads).size,
        parses: parsedInServer.length,
        parsesTotal: parses.length,
        reads: reads.length,
      }
    },
    reset() {
      reads.length = 0
      parses.length = 0
      lists.length = 0
    },
  }
}

function viteBindingSpecifier(viteRequire) {
  const target = `${process.platform}-${process.arch}${process.platform === "linux" ? "-gnu" : ""}`
  const local = join(dirname(viteRequire.resolve("vite")), "../../rolldown", `rolldown-binding.${target}.node`)
  if (existsSync(local)) return local
  for (const specifier of [`@voidzero-dev/vite-plus-${target}`, `@rolldown/binding-${target}`]) {
    try {
      return viteRequire.resolve(specifier)
    }
    catch {
      // The next candidate binding may exist.
    }
  }
  throw new Error(`Cannot find the native binding that Vite loads for ${target}`)
}

async function waitFor(check, timeoutMs, label) {
  const started = performance.now()
  while (performance.now() - started < timeoutMs) {
    if (await check()) return
    await new Promise(resolvePromise => setTimeout(resolvePromise, 5))
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`)
}

/** @template T @param {string} route @param {() => T} sample */
export function measureRouteUpdate(route, sample) {
  const { promise, resolve } = Promise.withResolvers()
  let armed = false
  /** @type {import('vite').Plugin} */
  const plugin = {
    name: "bench:measure-route-update",
    enforce: "post",
    hotUpdate: {
      order: "post",
      handler({ file, server, type }) {
        if (!armed || type !== "update" || file !== route || this.environment !== Object.values(server.environments).at(-1)) return
        armed = false
        resolve(sample())
      },
    },
  }
  return {
    plugin,
    arm() {
      armed = true
      return promise
    },
  }
}

function cpuMs() {
  const usage = process.cpuUsage()
  return (usage.user + usage.system) / 1000
}

/** @param {import("vite").ViteDevServer} server */
export async function waitForStartup(server) {
  await Promise.all(Object.values(server.environments).map(environment => environment.waitForRequestsIdle()))
}

async function child(appRoot) {
  const counts = process.argv[4] === "--count" ? counter(appRoot) : undefined
  process.chdir(appRoot)
  const viteEntry = createRequire(join(appRoot, "package.json")).resolve("vite")
  const { createServer, normalizePath } = await import(viteEntry)
  const routePath = join(appRoot, touchedRoute)
  const measurement = measureRouteUpdate(normalizePath(routePath), () => ({ time: performance.now(), cpu: cpuMs(), counts: counts?.snapshot() }))
  const server = await createServer({ configFile: join(appRoot, "vite.config.ts"), logLevel: "silent", plugins: [measurement.plugin], root: appRoot, server: { host: "127.0.0.1", port: 0, strictPort: false } })
  await server.listen()
  const listenMs = performance.now()
  const listenCpuMs = cpuMs()
  const startup = counts?.snapshot()
  const address = server.httpServer.address()
  const url = `http://127.0.0.1:${address.port}/api/bench-health`
  let status = 0
  await waitFor(async () => {
    status = await fetch(url).then(response => response.status).catch(() => 0)
    return status === 200
  }, 120_000, url)
  const responseMs = performance.now()
  const responseCpuMs = cpuMs()
  const response = counts?.snapshot()
  await waitForStartup(server)
  await globalThis.gc?.({ type: "major", execution: "async" })
  await new Promise(resolvePromise => setTimeout(resolvePromise, 500))
  const manifestPath = join(appRoot, manifestFile)
  const route = readFileSync(routePath, "utf8")
  if (!route.includes(`"limit-0"`)) throw new Error(`${touchedRoute} does not declare limit-0`)
  counts?.reset()
  const settled = measurement.arm()
  const touchedCpuMs = cpuMs()
  const touched = performance.now()
  writeFileSync(routePath, route.replace(`"limit-0"`, `"${touchedId}"`))
  await waitFor(() => existsSync(manifestPath) && readFileSync(manifestPath, "utf8").includes(touchedId), 120_000, `${touchedId} in ${manifestFile}`)
  const manifestMs = performance.now() - touched
  const sample = await settled
  const rediscoverMs = sample.time - touched
  const rediscoverCpuMs = sample.cpu - touchedCpuMs
  const rediscover = sample.counts
  writeFileSync(routePath, route)
  await server.close()
  process.send({ counts: { rediscover, response, startup }, listenCpuMs, listenMs, manifestMs, rediscoverCpuMs, rediscoverMs, responseCpuMs, responseMs }, () => process.exit(0))
}

function runChild(appRoot, count) {
  return new Promise((resolvePromise, reject) => {
    const started = performance.now()
    const process_ = fork(import.meta.filename, ["--child", appRoot, ...(count ? ["--count"] : [])], {
      cwd: appRoot,
      env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1" },
      execArgv: [...process.execArgv, "--expose-gc"],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    })
    let result
    const timer = setTimeout(() => process_.kill("SIGKILL"), 300_000)
    process_.on("message", (message) => {
      result = message
    })
    process_.on("error", reject)
    process_.on("exit", (code) => {
      clearTimeout(timer)
      if (!result) reject(new Error(`dev-start child exited with ${code} after ${Math.round(performance.now() - started)} ms`))
      else resolvePromise(result)
    })
  })
}

/**
 * @template { { counts?: unknown } } T
 * @param {string[]} roots
 * @param {number} warmup
 * @param {number} repetitions
 * @param {(root: string, count: boolean) => Promise<T>} run
 */
export async function sampleRuns(roots, warmup, repetitions, run) {
  /** @type {{ root: string, counts: unknown, runs: T[] }[]} */
  const apps = roots.map(root => ({ root, counts: undefined, runs: [] }))
  for (let index = 0; index < warmup; index++) {
    for (const app of apps) app.counts = (await run(app.root, index === warmup - 1)).counts
  }
  for (let index = 0; index < repetitions; index++) {
    const cycle = Math.floor(index / apps.length)
    const offset = (index + cycle) % apps.length
    for (let slot = 0; slot < apps.length; slot++) {
      const app = apps[(offset + slot) % apps.length]
      app.runs.push(await run(app.root, false))
    }
  }
  for (const app of apps) app.counts ??= (await run(app.root, true)).counts
  return apps
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      budget: { type: "string" },
      "config-file": { type: "boolean" },
      help: { type: "boolean" },
      keep: { type: "boolean" },
      out: { type: "string" },
      runs: { default: "5", type: "string" },
      sizes: { default: "10,100,1000", type: "string" },
      warmup: { default: "1", type: "string" },
    },
  })
  if (values.help) {
    console.log(usage)
    return 0
  }
  const budget = values.budget ? JSON.parse(readFileSync(values.budget, "utf8")) : undefined
  const machine = fingerprint()
  const results = []
  const sizes = values.sizes.split(",").map(Number)
  const roots = sizes.map(size => join(repoRoot, ".bench/dev-start", `app-${size}`))
  for (const [index, root] of roots.entries()) generateApp(root, sizes[index], { configFile: values["config-file"] })
  await new Promise(resolvePromise => setTimeout(resolvePromise, 2500))
  const samples = await sampleRuns(roots, Number(values.warmup), Number(values.runs), runChild)
  for (const [index, { root: appRoot, counts, runs }] of samples.entries()) {
    const size = sizes[index]
    const result = {
      counts,
      definitions: size,
      listen: summarize(runs.map(run => run.listenMs)),
      listenCpu: summarize(runs.map(run => run.listenCpuMs)),
      manifest: summarize(runs.map(run => run.manifestMs)),
      rediscover: summarize(runs.map(run => run.rediscoverMs)),
      rediscoverCpu: summarize(runs.map(run => run.rediscoverCpuMs)),
      response: summarize(runs.map(run => run.responseMs)),
      responseCpu: summarize(runs.map(run => run.responseCpuMs)),
      samples: runs.map(({ counts: _counts, ...times }) => times),
    }
    results.push(result)
    console.error(`${size} Definitions: listen ${result.listen.median}/${result.listen.min} ms, response ${result.response.median}/${result.response.min} ms, manifest ${result.manifest.median}/${result.manifest.min} ms, rediscover ${result.rediscover.median}/${result.rediscover.min} ms (median/min), parsed ${JSON.stringify(result.counts)}`)
    if (!values.keep) rmSync(appRoot, { force: true, recursive: true })
  }
  const json = `${JSON.stringify({ machine, machineAfter: fingerprint().loadavg, results }, null, 2)}\n`
  if (values.out) await writeFile(values.out, json)
  process.stdout.write(json)
  if (!budget) return 0
  const rows = checkBudget(results, budget)
  console.error(`\nBudget from ${values.budget}:\n${formatBudget(rows)}`)
  const failures = rows.filter(row => !row.ok)
  if (!failures.length) return 0
  console.error("Dev-start budget failed:", failures.map(row => `${row.definitions} ${row.metric} ${row.value}${row.unit} (limit ${row.limit ?? "missing"})`).join(", "))
  return 1
}

if (process.argv[2] === "--child") await child(process.argv[3])
else if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) process.exitCode = await main(process.argv.slice(2))

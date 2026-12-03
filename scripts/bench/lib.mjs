import { execFileSync, spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { arch, availableParallelism, cpus, loadavg, platform, release, totalmem } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

export const repoRoot = resolve(import.meta.dirname, "../..")

function round(value) {
  return Math.round(value * 10) / 10
}

function commit() {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim()
  }
  catch {
    return undefined
  }
}

export function fingerprint() {
  return {
    commit: commit(),
    cores: availableParallelism(),
    cpu: cpus()[0]?.model.trim(),
    loadavg: loadavg().map(round),
    memoryGB: Math.round(totalmem() / 1024 ** 3),
    node: process.version,
    os: `${platform()} ${release()} ${arch()}`,
    time: new Date().toISOString(),
  }
}

export function summarize(samples) {
  if (samples.length === 0) throw new Error("summarize needs at least one sample")
  const sorted = [...samples].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]
  return {
    max: round(sorted.at(-1)),
    median: round(median),
    min: round(sorted[0]),
    n: sorted.length,
    p95: round(p95),
    spread: sorted[0] > 0 ? round(((sorted.at(-1) - sorted[0]) / sorted[0]) * 100) : 0,
  }
}

export function timeCommand(command, args = [], options = {}) {
  return new Promise((resolvePromise) => {
    const started = performance.now()
    const child = spawn(command, args, {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...options.env },
      shell: options.shell ?? false,
      stdio: options.stdio ?? "inherit",
    })
    child.on("error", error => resolvePromise({ code: 1, error: error.message, ms: round(performance.now() - started) }))
    child.on("close", (code, signal) => resolvePromise({ code: code ?? 1, ms: round(performance.now() - started), signal: signal ?? undefined }))
  })
}

const functionRunner = `
const [url, name, args] = JSON.parse(process.argv[1])
const fn = (await import(url))[name]
if (typeof fn !== "function") throw new Error(name + " is not a function export of " + url)
const started = performance.now()
await fn(...args)
const ms = performance.now() - started
process.send({ ms }, () => process.disconnect())
`

export function timeFunction(modulePath, exportName = "default", args = [], options = {}) {
  return new Promise((resolvePromise, reject) => {
    const url = pathToFileURL(resolve(modulePath)).href
    const child = spawn(process.execPath, ["--input-type=module", "-e", functionRunner, JSON.stringify([url, exportName, args])], {
      cwd: options.cwd ?? repoRoot,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    })
    let ms
    child.on("message", (message) => {
      ms = message.ms
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (code !== 0 || ms === undefined) reject(new Error(`${exportName} from ${modulePath} exited with ${code}`))
      else resolvePromise({ code, ms: round(ms) })
    })
  })
}

export async function bench(name, task, { runs = 10, warmup = 0 } = {}) {
  const machine = fingerprint()
  for (let index = 0; index < warmup; index++) await task()
  const samples = []
  for (let index = 0; index < runs; index++) {
    const result = await task()
    if (result.code !== 0) throw new Error(`${name} failed on run ${index + 1} with exit ${result.code}`)
    samples.push(result.ms)
  }
  return { name, unit: "ms", ...summarize(samples), samples, machine }
}

const usage = `Usage:
  vp run bench <script> [args]               run scripts/bench/<script>.mjs
  vp run bench [--runs N] [--warmup N] [--out file] -- <command> [args]
                                             run a command N times in fresh processes`

async function main(argv) {
  const [first, ...rest] = argv
  if (!first || first === "--help") {
    console.log(usage)
    return 0
  }
  if (!first.startsWith("-")) {
    const script = join(import.meta.dirname, `${first}.mjs`)
    if (first === "lib" || !existsSync(script)) {
      console.error(`Unknown bench script: ${first}\n${usage}`)
      return 2
    }
    return (await timeCommand(process.execPath, [script, ...rest])).code
  }
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: argv,
    options: {
      out: { type: "string" },
      runs: { default: "10", type: "string" },
      warmup: { default: "0", type: "string" },
    },
  })
  const [command, ...args] = positionals
  if (!command) {
    console.error(usage)
    return 2
  }
  const result = await bench([command, ...args].join(" "), () => timeCommand(command, args, { stdio: ["ignore", "ignore", "inherit"] }), {
    runs: Number(values.runs),
    warmup: Number(values.warmup),
  })
  const json = `${JSON.stringify(result, null, 2)}\n`
  if (values.out) await writeFile(values.out, json)
  process.stdout.write(json)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) process.exitCode = await main(process.argv.slice(2))

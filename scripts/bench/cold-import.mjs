import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { fingerprint, repoRoot, summarize } from "./lib.mjs"

const usage = `Usage:
  node scripts/bench/cold-import.mjs [--runs N] [--packages a,b] [--entries a,b] [--out file]
  node scripts/bench/cold-import.mjs --server <file> [--path /] [--runs N] [--out file]

Imports each public runtime entry in fresh node processes and prints median, min, and p95 import time, and the number
and bytes of modules that one more import loads. Runtime entries are the package exports that are not Vite, Nuxt, Vue,
CLI, or static assets. vite-hub re-exports the @vite-hub packages, so it runs only when --packages names it. Build the
packages first: vp run build.

--server starts a built Node server in fresh processes and measures the time to the first response of --path, and
the modules that one more start loads until it stops.`

const STATIC_TARGET = /\.(?:css|json)$|\.iife\.js$/
const NOT_RUNTIME = /(?:^|\/)(?:vite|nuxt|vue|cli)$/

const importer = `
const started = performance.now()
await import(process.argv[1])
process.stdout.write(JSON.stringify({ ms: performance.now() - started }))
process.exit(0)
`

const moduleCounter = list => `
import { writeFileSync } from "node:fs"
import { registerHooks } from "node:module"
const urls = new Set()
registerHooks({ load(url, context, nextLoad) { urls.add(url); return nextLoad(url, context) } })
const write = () => writeFileSync(${JSON.stringify(list)}, [...urls].join("\\n"))
process.on("exit", write)
process.once("SIGTERM", () => {
  write()
  process.exit(0)
})
`

function runtimeEntries() {
  return readdirSync(join(repoRoot, "packages"), { withFileTypes: true }).flatMap((dir) => {
    const root = join(repoRoot, "packages", dir.name)
    const manifestPath = join(root, "package.json")
    if (!dir.isDirectory() || !existsSync(manifestPath)) return []
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
    if (manifest.private || manifest.name === "@vite-hub/cli") return []
    return Object.keys(manifest.exports ?? {}).flatMap((subpath) => {
      if (subpath.includes("*") || subpath === "./package.json" || NOT_RUNTIME.test(subpath)) return []
      return [{ root, packageName: manifest.name, specifier: subpath === "." ? manifest.name : `${manifest.name}${subpath.slice(1)}` }]
    })
  })
}

function run(args, options = {}) {
  return new Promise((resolvePromise) => {
    const started = performance.now()
    const child = spawn(process.execPath, args, { cwd: options.cwd ?? repoRoot, env: { ...process.env, NO_COLOR: "1", ...options.env }, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => {
      stdout += chunk
    })
    child.stderr.on("data", (chunk) => {
      stderr += chunk
    })
    child.on("close", code => resolvePromise({ code: code ?? 1, stderr, stdout, wallMs: performance.now() - started }))
  })
}

function packageOf(url) {
  if (!url.startsWith("file:")) return url.startsWith("node:") ? "node:" : "other"
  const path = fileURLToPath(url)
  const match = /node_modules\/((?:@[^/]+\/)?[^/]+)\/(?!.*node_modules\/)/.exec(path)
  if (match) return match[1]
  const local = /packages\/([^/]+)\//.exec(path)
  return local ? `packages/${local[1]}` : relative(repoRoot, path)
}

function loadedModules(list) {
  const urls = existsSync(list) ? readFileSync(list, "utf8").split("\n").filter(Boolean) : []
  const byPackage = new Map()
  let bytes = 0
  for (const url of urls) {
    const size = url.startsWith("file:") ? statSync(fileURLToPath(url)).size : 0
    bytes += size
    const name = packageOf(url)
    const entry = byPackage.get(name) ?? { bytes: 0, modules: 0, name }
    entry.bytes += size
    entry.modules++
    byPackage.set(name, entry)
  }
  const top = [...byPackage.values()].sort((left, right) => right.bytes - left.bytes).slice(0, 8)
  return { bytes, modules: urls.length, top }
}

async function countModules(task) {
  const dir = mkdtempSync(join(tmpdir(), "vitehub-bench-cold-import-"))
  const list = join(dir, "modules.txt")
  try {
    await task(["--import", `data:text/javascript,${encodeURIComponent(moduleCounter(list))}`])
    return loadedModules(list)
  }
  finally {
    rmSync(dir, { force: true, recursive: true })
  }
}

async function measureEntry(entry, runs) {
  const options = { cwd: entry.root }
  const resolution = await run(["--input-type=module", "-e", "console.log(import.meta.resolve(process.argv[1]))", entry.specifier], options)
  if (resolution.code !== 0) throw new Error(`Could not resolve ${entry.specifier}:\n${resolution.stderr}`)
  const file = fileURLToPath(resolution.stdout.trim())
  if (STATIC_TARGET.test(file)) return undefined
  if (!existsSync(file)) throw new Error(`${relative(repoRoot, file)} does not exist. Build the packages first: vp run build`)

  const args = ["--input-type=module", "-e", importer, entry.specifier]
  const warm = await run(args, options)
  if (warm.code !== 0) return { error: warm.stderr.split("\n").find(line => /Error/.test(line))?.trim() ?? `exit ${warm.code}`, specifier: entry.specifier }
  const samples = []
  for (let index = 0; index < runs; index++) {
    const result = await run(args, options)
    if (result.code !== 0) throw new Error(`${entry.specifier} exited with ${result.code} on run ${index + 1}:\n${result.stderr}`)
    samples.push(JSON.parse(result.stdout).ms)
  }
  return { specifier: entry.specifier, ...summarize(samples), ...await countModules(nodeArgs => run([...nodeArgs, ...args], options)), samples: samples.map(Math.round) }
}

function freePort() {
  return new Promise((resolvePromise, reject) => {
    const server = createServer()
    server.on("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => resolvePromise(port))
    })
  })
}

async function firstResponse(file, path, nodeArgs = []) {
  const port = await freePort()
  const started = performance.now()
  const child = spawn(process.execPath, [...nodeArgs, file], { env: { ...process.env, HOST: "127.0.0.1", NITRO_HOST: "127.0.0.1", NITRO_PORT: String(port), PORT: String(port) }, stdio: ["ignore", "ignore", "pipe"] })
  let stderr = ""
  child.stderr.on("data", (chunk) => {
    stderr += chunk
  })
  const exited = new Promise(resolvePromise => child.on("exit", resolvePromise))
  try {
    while (performance.now() - started < 30_000) {
      if (child.exitCode !== null) throw new Error(`${file} exited with ${child.exitCode}:\n${stderr}`)
      const response = await fetch(`http://127.0.0.1:${port}${path}`).catch(() => undefined)
      if (response) {
        await response.arrayBuffer()
        return { ms: performance.now() - started, status: response.status }
      }
      await new Promise(resolvePromise => setTimeout(resolvePromise, 5))
    }
    throw new Error(`${file} did not answer ${path} in 30 s:\n${stderr}`)
  }
  finally {
    child.kill()
    await exited
  }
}

async function measureServer(file, path, runs) {
  const warm = await firstResponse(file, path)
  const samples = []
  for (let index = 0; index < runs; index++) samples.push((await firstResponse(file, path)).ms)
  const modules = await countModules(nodeArgs => firstResponse(file, path, nodeArgs))
  return { file: relative(repoRoot, file), path, status: warm.status, ...summarize(samples), ...modules, samples: samples.map(Math.round) }
}

function format(result) {
  if (result.error) return `${result.specifier.padEnd(52)} error ${result.error}`
  return `${result.specifier.padEnd(52)} median ${String(result.median).padStart(7)} ms  min ${String(result.min).padStart(7)} ms  p95 ${String(result.p95).padStart(7)} ms  modules ${String(result.modules).padStart(5)}  ${Math.round(result.bytes / 1024)} KB`
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      entries: { type: "string" },
      help: { type: "boolean" },
      out: { type: "string" },
      packages: { type: "string" },
      path: { default: "/", type: "string" },
      runs: { default: "10", type: "string" },
      server: { type: "string" },
    },
  })
  if (values.help) {
    console.log(usage)
    return 0
  }
  const runs = Number(values.runs)
  const machine = fingerprint()
  const results = []
  if (values.server) {
    const result = await measureServer(resolve(values.server), values.path, runs)
    console.error(`${result.file} ${result.path} -> ${result.status}  median ${result.median} ms  min ${result.min} ms  p95 ${result.p95} ms  modules ${result.modules}  ${Math.round(result.bytes / 1024)} KB`)
    results.push(result)
  }
  else {
    const packages = values.packages?.split(",")
    const specifiers = values.entries?.split(",")
    const entries = runtimeEntries().filter(entry => specifiers ? specifiers.includes(entry.specifier) : packages ? packages.includes(entry.packageName) : entry.packageName !== "vite-hub")
    for (const entry of entries) {
      const result = await measureEntry(entry, runs)
      if (!result) continue
      console.error(format(result))
      results.push(result)
    }
    if (results.length === 0) throw new Error("No runtime entry matches --packages or --entries")
  }
  const json = `${JSON.stringify({ machine: { ...machine, loadavgAfter: fingerprint().loadavg }, results }, null, 2)}\n`
  if (values.out) await writeFile(values.out, json)
  else process.stdout.write(json)
  return 0
}

process.exitCode = await main(process.argv.slice(2))

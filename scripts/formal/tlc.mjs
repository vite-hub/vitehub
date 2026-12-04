import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const tla = {
  version: "1.7.4",
  url: "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar",
  sha256: "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88",
}
const cacheDir = join(repo, "node_modules/.cache/vitehub-formal")
const everySpec = ["scripts/formal/", ".github/workflows/ci.yml"]

const usage = `Usage: node scripts/formal/tlc.mjs [options] [spec.tla ...]

Runs TLC on each TLA+ spec that has a .cfg file next to it, and prints a result table.
With no spec paths, it runs every spec in the repository.

Options:
  --since <ref>  Run only the specs whose .tla, .cfg, or sources changed since <ref>.
  --list         Print the selected specs and exit without running TLC.
  --workers <n>  TLC worker threads. The default is the number of CPUs, at most 4.
  -h, --help     Show this help.

A .cfg file names the source files that its spec models in a comment line:
  \\* sources: packages/runtime/src/lease.ts packages/database/src/runtime/leases.ts
A .tla file in that line is a module that the spec can extend or instance.`

function git(args) {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`)
  return result.stdout.split("\n").filter(Boolean)
}

function findSpecs() {
  return git(["ls-files", "--cached", "--others", "--exclude-standard", "*.tla"])
    .filter(path => !path.includes("node_modules/") && existsSync(join(repo, path.replace(/\.tla$/, ".cfg"))))
    .sort()
}

function readSpec(path) {
  const cfg = path.replace(/\.tla$/, ".cfg")
  const sources = readFileSync(join(repo, cfg), "utf8").split("\n")
    .flatMap(line => line.match(/^\s*\\\*\s*sources:\s*(.+)$/)?.[1].trim().split(/\s+/) ?? [])
  return { path, cfg, name: basename(path, ".tla"), sources }
}

function selectChanged(specs, ref) {
  const [base] = git(["merge-base", ref, "HEAD"])
  const changed = git(["diff", "--name-only", base])
  const touches = paths => changed.some(file => paths.some(path => path.endsWith("/") ? file.startsWith(path) : file === path))
  if (touches(everySpec)) return specs
  return specs.filter(spec => touches([spec.path, spec.cfg, ...spec.sources]))
}

async function download() {
  const jar = join(cacheDir, `tla2tools-${tla.version}.jar`)
  if (existsSync(jar) && sha256(readFileSync(jar)) === tla.sha256) return jar
  mkdirSync(cacheDir, { recursive: true })
  console.log(`Downloading tla2tools.jar ${tla.version}`)
  const response = await fetch(tla.url)
  if (!response.ok) throw new Error(`Download of ${tla.url} failed with HTTP ${response.status}.`)
  const bytes = Buffer.from(await response.arrayBuffer())
  const digest = sha256(bytes)
  if (digest !== tla.sha256) throw new Error(`tla2tools.jar has sha256 ${digest}, but ${tla.sha256} is pinned. The download is not the pinned release.`)
  const partial = `${jar}.${process.pid}.partial`
  writeFileSync(partial, bytes)
  renameSync(partial, jar)
  return jar
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex")
}

function checkJava() {
  const result = spawnSync("java", ["-version"], { encoding: "utf8" })
  if (result.error || result.status !== 0) throw new Error("TLC needs Java 11 or later on the PATH. Install a JDK, such as `apt install default-jre-headless`.")
}

function parse(output, exitCode) {
  const count = (pattern) => {
    const match = output.match(pattern)
    return match ? Number(match[1].replaceAll(/[.,]/g, "")) : undefined
  }
  const violations = [...output.matchAll(/^Error: (?:Invariant|Action property|Temporal property) (\S+) is violated/gm)].map(match => match[1])
  const holds = output.includes("Model checking completed. No error has been found.")
  const result = holds && exitCode === 0
    ? "holds"
    : violations.length ? `violated: ${violations.join(", ")}` : `failed (exit ${exitCode})`
  return {
    result,
    states: count(/^([\d.,]+) states generated/m),
    distinct: count(/states generated, ([\d.,]+) distinct states found/m),
    depth: count(/^The depth of the complete state graph search is (\d+)/m),
  }
}

function runTlc(jar, spec, workers) {
  const meta = mkdtempSync(join(tmpdir(), "vitehub-tlc-"))
  const library = [...new Set(spec.sources.filter(source => source.endsWith(".tla")).map(source => join(repo, dirname(source))))]
  const args = ["-XX:+UseParallelGC", ...(library.length ? [`-DTLA-Library=${library.join(":")}`] : []), "-cp", jar, "tlc2.TLC", "-workers", String(workers), "-metadir", meta, "-config", basename(spec.cfg), basename(spec.path)]
  const started = performance.now()
  return new Promise((resolvePromise, reject) => {
    const child = spawn("java", args, { cwd: join(repo, dirname(spec.path)), stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    child.stdout.on("data", (chunk) => { output += chunk })
    child.stderr.on("data", (chunk) => { output += chunk })
    child.on("error", reject)
    child.on("close", (code) => {
      rmSync(meta, { force: true, recursive: true })
      resolvePromise({ ...parse(output, code ?? 1), output, seconds: (performance.now() - started) / 1000 })
    })
  })
}

function table(rows) {
  const format = value => value === undefined ? "-" : typeof value === "number" ? value.toLocaleString("en-US") : value
  const lines = [
    "| Spec | States found | Distinct states | Depth | Time | Result |",
    "| --- | ---: | ---: | ---: | ---: | --- |",
    ...rows.map(row => `| ${row.spec} | ${format(row.states)} | ${format(row.distinct)} | ${format(row.depth)} | ${row.seconds.toFixed(1)} s | ${row.result} |`),
  ]
  return lines.join("\n")
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      since: { type: "string" },
      list: { type: "boolean" },
      workers: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  })
  if (values.help) {
    console.log(usage)
    return
  }
  const all = findSpecs().map(readSpec)
  const named = positionals.map(path => relative(repo, resolve(path)))
  for (const path of named) if (!all.some(spec => spec.path === path)) throw new Error(`${path} is not a .tla file with a .cfg file next to it.`)
  let specs = named.length ? all.filter(spec => named.includes(spec.path)) : all
  if (values.since) specs = selectChanged(specs, values.since)
  if (values.list) {
    for (const spec of specs) console.log(spec.path)
    return
  }
  if (!specs.length) {
    console.log("No TLA+ spec to check.")
    return
  }
  const workers = values.workers ? Number(values.workers) : Math.min(4, availableParallelism())
  if (!Number.isSafeInteger(workers) || workers < 1) throw new Error(`--workers must be a positive integer, not ${JSON.stringify(values.workers)}.`)
  checkJava()
  const jar = await download()
  const rows = []
  for (const spec of specs) {
    console.log(`Checking ${spec.path} with ${spec.cfg}`)
    const row = await runTlc(jar, spec, workers)
    rows.push({ spec: spec.path, ...row })
    if (row.result !== "holds") console.log(row.output)
  }
  const report = table(rows)
  console.log(`\nTLC ${tla.version}, ${workers} workers\n\n${report}`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## TLC\n\n${report}\n`)
  if (rows.some(row => row.result !== "holds")) process.exitCode = 1
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})

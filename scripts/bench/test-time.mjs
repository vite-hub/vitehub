import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { loadavg, tmpdir } from "node:os"
import { basename, dirname, join, relative } from "node:path"
import { parseArgs } from "node:util"

import { fingerprint, repoRoot, summarize, timeCommand } from "./lib.mjs"

const LEADING_BUILD = /^vp run (?:--cache )?-t [@\w./-]+#build$/
const VITEST = /^vp test(?:\s|$)/
const REPORT_PATH = process.platform === "win32" ? '"%VITEHUB_BENCH_REPORT%"' : '"$VITEHUB_BENCH_REPORT"'

const usage = `Usage:
  node scripts/bench/test-time.mjs [--packages a,b] [--runs N] [--out file]
  node scripts/bench/test-time.mjs --report file [--top N]`

function loadPackages() {
  return readdirSync(join(repoRoot, "packages"), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(repoRoot, "packages", entry.name, "package.json")))
    .map((entry) => {
      const dir = join(repoRoot, "packages", entry.name)
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
      return { dir, name: manifest.name, short: entry.name, test: manifest.scripts?.test }
    })
    .filter(pkg => pkg.test)
    .sort((left, right) => left.name.localeCompare(right.name))
}

function selectPackages(packages, list) {
  if (!list) return packages
  return list.split(",").map(entry => entry.trim()).filter(Boolean).map((entry) => {
    const pkg = packages.find(candidate => candidate.name === entry || candidate.short === entry)
    if (!pkg) throw new Error(`No package with a test script: ${entry}`)
    return pkg
  })
}

function splitScript(script) {
  const segments = script.split(/\s*&&\s*/).map(segment => segment.trim())
  const firstTest = segments.findIndex(segment => !LEADING_BUILD.test(segment))
  return { builds: segments.slice(0, firstTest), tests: segments.slice(firstTest) }
}

function exec(pkg, command, env) {
  return timeCommand("corepack", ["pnpm", "--dir", pkg.dir, "--shell-mode", "exec", command], { env })
}

function configLabel(command) {
  const config = /--config\s+(\S+)/.exec(command)?.[1]
  return config ? ` (${basename(config)})` : ""
}

function readReport(path, label) {
  if (!existsSync(path)) return { failedTests: undefined, files: [] }
  const report = JSON.parse(readFileSync(path, "utf8"))
  return { failedTests: report.numFailedTests, files: report.testResults.map(result => ({
    file: `${relative(repoRoot, result.name)}${label}`,
    ms: Math.round(result.endTime - result.startTime),
    status: result.status,
    tests: result.assertionResults.length,
  })) }
}

async function runOnce(pkg, tests, outputDir, index) {
  const load = loadavg().map(value => Math.round(value * 10) / 10)
  const segments = []
  for (const [position, command] of tests.entries()) {
    const reportPath = join(outputDir, `run-${index}-${position}.json`)
    const output = REPORT_PATH
    const timed = VITEST.test(command) ? `${command} --reporter=dot --reporter=json --outputFile.json=${output}` : command
    const result = await exec(pkg, timed, { VITEHUB_BENCH_REPORT: reportPath })
    const { failedTests, files } = VITEST.test(command) ? readReport(reportPath, configLabel(command)) : { failedTests: undefined, files: [] }
    segments.push({ code: result.code, command, failedTests, files, wallMs: result.ms })
  }
  return {
    loadavg: load,
    passed: segments.every(segment => segment.code === 0),
    segments,
    wallMs: Math.round(segments.reduce((total, segment) => total + segment.wallMs, 0)),
  }
}

async function measurePackage(pkg, runs) {
  const { builds, tests } = splitScript(pkg.test)
  const machine = fingerprint()
  for (const command of builds) {
    const build = await exec(pkg, command)
    if (build.code !== 0) return { build: command, error: `build failed with exit ${build.code}`, machine }
  }
  const outputDir = mkdtempSync(join(tmpdir(), "vitehub-test-time-"))
  const results = []
  try {
    for (let index = 0; index < runs; index++) {
      console.log(`\n[test-time] ${pkg.name} run ${index + 1}/${runs}`)
      results.push(await runOnce(pkg, tests, outputDir, index))
    }
  }
  finally {
    rmSync(outputDir, { force: true, recursive: true })
  }
  const fileSamples = new Map()
  for (const run of results) {
    for (const file of run.segments.flatMap(segment => segment.files)) {
      fileSamples.set(file.file, [...fileSamples.get(file.file) ?? [], file.ms])
    }
  }
  const files = Object.fromEntries([...fileSamples]
    .map(([file, samples]) => [file, summarize(samples)])
    .sort(([, left], [, right]) => right.median - left.median))
  return {
    files,
    machine,
    runs: results.map(run => ({
      ...run,
      segments: run.segments.map(({ files: segmentFiles, ...segment }) => ({
        ...segment,
        fileCount: segmentFiles.length,
        fileMs: segmentFiles.reduce((total, file) => total + file.ms, 0),
        failedFiles: segmentFiles.filter(file => file.status !== "passed").map(file => file.file),
      })),
    })),
    script: pkg.test,
    wall: summarize(results.map(run => run.wallMs)),
  }
}

function readResults(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { packages: {} }
}

function seconds(ms) {
  return (ms / 1000).toFixed(1)
}

function report(path, top) {
  const { packages } = readResults(path)
  const entries = Object.entries(packages).sort(([, left], [, right]) => (right.wall?.median ?? 0) - (left.wall?.median ?? 0))
  const lines = ["| Package | Runs | Median wall (s) | Min wall (s) | Spread | Load at start | Passed |", "| --- | --- | --- | --- | --- | --- | --- |"]
  for (const [name, result] of entries) {
    if (!result.wall) {
      lines.push(`| ${name} | 0 | | | | ${result.machine.loadavg[0]} | ${result.error} |`)
      continue
    }
    const loads = result.runs.map(run => run.loadavg[0]).join(", ")
    const passed = result.runs.map(run => (run.passed ? "yes" : "no")).join(", ")
    lines.push(`| ${name} | ${result.wall.n} | ${seconds(result.wall.median)} | ${seconds(result.wall.min)} | ${result.wall.n > 1 ? `${result.wall.spread}%` : ""} | ${loads} | ${passed} |`)
  }
  const files = entries
    .flatMap(([name, result]) => Object.entries(result.files ?? {}).map(([file, stats]) => ({ file, name, ...stats })))
    .sort((left, right) => right.median - left.median)
    .slice(0, top)
  lines.push("", "| Test file | Package | Median (s) | Min (s) | Runs |", "| --- | --- | --- | --- | --- |")
  for (const file of files) lines.push(`| \`${file.file}\` | ${file.name} | ${seconds(file.median)} | ${seconds(file.min)} | ${file.n} |`)
  console.log(lines.join("\n"))
}

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      packages: { type: "string" },
      report: { type: "string" },
      runs: { default: "1", type: "string" },
      top: { default: "20", type: "string" },
    },
  })
  if (values.report) {
    report(values.report, Number(values.top))
    return 0
  }
  const runs = Number(values.runs)
  if (!Number.isInteger(runs) || runs < 1) {
    console.error(usage)
    return 2
  }
  const out = values.out ?? join(repoRoot, "test-results/test-time.json")
  const packages = selectPackages(loadPackages(), values.packages)
  await mkdir(dirname(out), { recursive: true })
  let failed = false
  for (const pkg of packages) {
    const result = await measurePackage(pkg, runs)
    failed ||= !result.wall || result.runs.some(run => !run.passed)
    const results = readResults(out)
    results.packages[pkg.name] = result
    await writeFile(out, `${JSON.stringify(results, null, 2)}\n`)
    console.log(`[test-time] ${pkg.name}: ${result.wall ? `median ${seconds(result.wall.median)}s, min ${seconds(result.wall.min)}s` : result.error}`)
  }
  console.log(`[test-time] wrote ${out}`)
  return failed ? 1 : 0
}

process.exitCode = await main()

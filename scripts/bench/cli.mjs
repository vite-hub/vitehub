import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { parseArgs } from "node:util"

import { fingerprint, repoRoot, summarize, timeCommand } from "./lib.mjs"

const usage = `Usage:
  node scripts/bench/cli.mjs [--runs N] [--apps a,b] [--commands a,b] [--bin file] [--out file]

Runs each vitehub command in fresh processes in each app and prints median, min, and p95 wall time, and the number of
modules that one more run loads. Build vite-hub first: vp run -t vite-hub#build. A Nuxt app needs \`nuxt prepare\`.`

const apps = ["playground/vite", "templates/nuxt/dashboard"]

const commands = {
  "help": ["--help"],
  "help-cold": ["--help"],
  "kv-list": ["kv", "list"],
  "status": ["status", "--offline"],
  "inspect": ["inspect", "definitions"],
  "agent-invocations": ["agent", "invocations", "list"],
}

const moduleCounter = list => `
import { writeFileSync } from "node:fs"
import { registerHooks } from "node:module"
const urls = new Set()
registerHooks({ load(url, context, nextLoad) { urls.add(url); return nextLoad(url, context) } })
process.on("exit", () => writeFileSync(${JSON.stringify(list)}, [...urls].join("\\n")))
`

function clearCliCache(cwd) {
  rmSync(join(cwd, ".vitehub/cli/help.json"), { force: true })
}

async function measure(bin, cwd, name, args, runs) {
  const cold = name.endsWith("-cold")
  const run = async (nodeArgs = []) => {
    if (cold) clearCliCache(cwd)
    return await timeCommand(process.execPath, [...nodeArgs, bin, ...args], { cwd, env: { NO_COLOR: "1" }, stdio: ["ignore", "ignore", "pipe"] })
  }
  const warm = await run()
  const samples = []
  for (let index = 0; index < runs; index++) {
    const result = await run()
    if (result.code !== warm.code) throw new Error(`${name} in ${cwd} exited with ${result.code} on run ${index + 1}, the warmup exited with ${warm.code}`)
    samples.push(result.ms)
  }
  const dir = mkdtempSync(join(tmpdir(), "vitehub-bench-cli-"))
  const list = join(dir, "modules.txt")
  try {
    await run(["--import", `data:text/javascript,${encodeURIComponent(moduleCounter(list))}`])
    const modules = existsSync(list) ? readFileSync(list, "utf8").split("\n").filter(Boolean).length : undefined
    return { app: relative(repoRoot, cwd), command: `vitehub ${args.join(" ")}`, exit: warm.code, modules, name, ...summarize(samples), samples }
  }
  finally {
    rmSync(dir, { force: true, recursive: true })
  }
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      apps: { type: "string" },
      bin: { default: join(repoRoot, "packages/vite-hub/dist/bin.js"), type: "string" },
      commands: { type: "string" },
      help: { type: "boolean" },
      out: { type: "string" },
      runs: { default: "20", type: "string" },
    },
  })
  if (values.help) {
    console.log(usage)
    return 0
  }
  if (!existsSync(values.bin)) {
    console.error(`${values.bin} does not exist. Build vite-hub first: vp run -t vite-hub#build`)
    return 1
  }
  const selectedApps = values.apps?.split(",") ?? apps
  const selectedCommands = values.commands?.split(",") ?? Object.keys(commands)
  for (const name of selectedCommands) {
    if (!commands[name]) throw new Error(`Unknown command ${name}. Known: ${Object.keys(commands).join(", ")}`)
  }
  const machine = fingerprint()
  const results = []
  for (const app of selectedApps) {
    const cwd = join(repoRoot, app)
    for (const name of selectedCommands) {
      const result = await measure(values.bin, cwd, name, commands[name], Number(values.runs))
      results.push(result)
      console.error(`${app.padEnd(26)} ${name.padEnd(18)} median ${String(result.median).padStart(7)} ms  min ${String(result.min).padStart(7)} ms  p95 ${String(result.p95).padStart(7)} ms  modules ${result.modules}  exit ${result.exit}`)
    }
    clearCliCache(cwd)
  }
  const report = { machine: { ...machine, loadavgAfter: fingerprint().loadavg }, results }
  const json = `${JSON.stringify(report, null, 2)}\n`
  if (values.out) await writeFile(values.out, json)
  else process.stdout.write(json)
  return 0
}

process.exitCode = await main(process.argv.slice(2))

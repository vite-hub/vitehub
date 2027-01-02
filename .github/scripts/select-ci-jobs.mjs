#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { findServiceTests } from "../../test/service-tests.mjs"

const root = resolve(import.meta.dirname, "../..")

const nothing = Object.fromEntries(["console-pixels", "formal", "package-exports", "registry", "schedule-os", "service-tests", "ui-frameworks", "ui-sdk"].map(job => [job, false]))

const paths = {
  "agent-frameworks": /^packages\/(agent\/(frameworks\/|src\/(internal\/|react\.ts$|svelte\.svelte\.ts$|vue\.ts$|invocations-vue\.ts$|invocation-|messages\.ts$))|auth\/(src\/(internal\/|react\.ts$|svelte\.svelte\.ts$|vue\.ts$|AuthPermission\.svelte|abilit|client-extension\.ts$)|test\/fixtures\/abilities\.ts$))/,
  "console-pixels": /^(packages\/vite-hub\/src\/console\/|packages\/kit\/src\/styles\/|packages\/vite-hub\/test\/console-pixels\.browser\.mjs$|playground\/console\/)/,
  "schedule-os": /^(packages\/schedule\/|packages\/internal\/src\/systemd\.ts$|\.github\/workflows\/ci\.yml$|\.github\/actions\/setup\/)/,
  "service-tests": /^(test\/service-tests\.mjs$|packages\/[^/]+\/src\/.*(postgres|redis|libsql|upstash))/,
  "ui-frameworks": /^(packages\/ui\/(registry|frameworks)\/|packages\/ui\/src\/(internal\/(highlight|message-scroller)-core|headless\/message-scroller)\.ts$|packages\/comments\/src\/|packages\/kit\/src\/styles\/tokens\.css$|patches\/@ui-sdk__)/,
  "ui-sdk": /^(patches\/@ui-sdk__|packages\/kit\/(src\/styles\/|test\/browser\/|vite\.config\.ts)|packages\/ui\/test\/browser\/(parity|ui-sdk-keyboard)|\.github\/scripts\/check-ui-sdk\.mjs)/,
  "workflow-lint": /^\.github\//,
}
const registryItems = /^(packages\/ui\/registry\/(?![^/]+\/(react|svelte)\/)|packages\/internal\/src\/payload-text\.ts$|test\/registry-install\/|patches\/@ui-sdk__)/
const registrySources = /^(packages\/ui\/(registry|src)\/|packages\/ui\/package\.json|packages\/kit\/src\/styles\/tokens\.css)/

function exportTargets(value) {
  if (typeof value === "string") return [value]
  return value && typeof value === "object" ? Object.values(value).flatMap(exportTargets) : []
}

function renamedOutputs(configPath, source) {
  if (!existsSync(configPath)) return []
  return [...readFileSync(configPath, "utf8").matchAll(/"([^"]+)": "(src\/[^"]+)"/g)]
    .filter(([, , entrySource]) => entrySource === source)
    .map(([, output]) => output)
}

export function changesPublicEntry(file) {
  if (file === "test/consumer/public-package-exports.test.ts") return true
  const [, directory, path] = /^(packages\/[^/]+)\/(.+)$/.exec(file) ?? []
  const entry = /^src\/(.+?)(?:\/index)?\.m?tsx?$/.exec(path ?? "")?.[1]
  const manifestPath = join(root, directory ?? "", "package.json")
  if ((path !== "package.json" && !entry) || !existsSync(manifestPath)) return false
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
  if (manifest.private) return false
  if (path === "package.json") return true
  const outputs = [entry, `${entry}/index`, ...renamedOutputs(join(root, directory, "vite.config.ts"), path)]
  return exportTargets(manifest.exports)
    .some(target => outputs.includes(/^\.\/dist\/(.+?)(?:\.d|\.iife)?\.m?[jt]s$/.exec(target)?.[1]))
}

export function selectJobs({ event, files = [], formalSpecs = "", fullSuite = false, lockfileDiff = "", serviceTests = [], stacked = false }) {
  const matches = pattern => files.some(file => pattern.test(file))
  const agentFrameworks = fullSuite || matches(paths["agent-frameworks"])
  const workflowLint = fullSuite || matches(paths["workflow-lint"])
  if (stacked) return { ...nothing, "agent-frameworks": agentFrameworks, "workflow-lint": workflowLint }
  const hasBase = event === "pull_request"
  const uiSdkChanged = /^[-+].*@ui-sdk\//m.test(lockfileDiff)
  const consumerContractsRun = fullSuite
  return {
    "console-pixels": hasBase && matches(paths["console-pixels"]),
    "agent-frameworks": agentFrameworks,
    "formal": fullSuite || formalSpecs.trim() !== "",
    "package-exports": !consumerContractsRun && files.some(changesPublicEntry),
    "registry": fullSuite || matches(registryItems) || (matches(registrySources) && "compare"),
    "schedule-os": fullSuite || matches(paths["schedule-os"]),
    "service-tests": fullSuite || matches(paths["service-tests"]) || files.some(file => serviceTests.includes(file)),
    "ui-frameworks": fullSuite || matches(paths["ui-frameworks"]) || uiSdkChanged,
    "ui-sdk": fullSuite || matches(paths["ui-sdk"]) || uiSdkChanged,
    "workflow-lint": workflowLint,
  }
}

export function packageTestShards(packages) {
  const shards = []
  const remaining = new Set(packages)
  function add(name, group, testArgs, nodeOptions) {
    const selected = group.filter(pkg => packages.includes(pkg))
    if (!selected.length) return
    for (const pkg of selected) remaining.delete(pkg)
    shards.push({ name, packages: selected.join(","), testArgs, nodeOptions })
  }

  const heap = "--max-old-space-size=6144"
  for (const part of ["1/2", "2/2"]) {
    add(`agent ${part}`, ["@vite-hub/agent"], `--shard=${part}`)
    add(`database ${part}`, ["@vite-hub/database"], `--shard=${part}`)
    add(`vite-hub ${part}`, ["vite-hub"], `--project=vite-hub --shard=${part}`, heap)
    add(`vite-hub large memory ${part}`, ["vite-hub"], `--project=large-memory --shard=${part}`, heap)
  }
  add("vite-hub migration order", ["vite-hub"], "--project=!vite-hub --project=!large-memory", heap)
  add("workflow output", ["@vite-hub/workflow"], "test/vite-output.test.ts")
  add("workflow", ["@vite-hub/workflow"], "--exclude test/vite-output.test.ts")
  add("workspace", ["@vite-hub/workspace"])
  add("presets and content", ["@vite-hub/presets", "@vite-hub/content"])
  add("storage and delivery", ["@vite-hub/blob", "@vite-hub/sandbox", "@vite-hub/email", "@vite-hub/kv", "@vite-hub/markdown-template", "@vite-hub/queue"])
  add("auth and schedule", ["@vite-hub/auth", "@vite-hub/schedule", "@vite-hub/channels", "@vite-hub/sync"])
  add("internal and browser", ["@vite-hub/internal", "@vite-hub/browser", "@vite-hub/comments"])
  add("docs, ui, and cli", ["@vite-hub/docs", "@vite-hub/ui", "@vite-hub/cli"])
  add("other packages", [...remaining])
  return shards
}

function main() {
  const run = (command, args) => execFileSync(command, args, { cwd: root, encoding: "utf8", maxBuffer: 1024 ** 3, stdio: ["ignore", "pipe", "inherit"] })
  const event = process.env.GITHUB_EVENT_NAME
  const fullSuite = process.env.FULL_SUITE === "true"
  const base = process.env.BASE_REF
  if (event === "pull_request" && !base) throw new Error("A pull request needs BASE_REF")
  const range = `${base}...HEAD`
  const selected = selectJobs({
    event,
    fullSuite,
    stacked: process.env.STACKED === "true",
    ...(event === "pull_request" && {
      files: run("git", ["diff", "--name-only", "-z", "--no-renames", range]).split("\0").filter(Boolean),
      formalSpecs: run(process.execPath, ["scripts/formal/tlc.mjs", "--list", "--since", base]),
      lockfileDiff: run("git", ["diff", range, "--", "pnpm-lock.yaml", "pnpm-workspace.yaml"]),
      serviceTests: findServiceTests(root),
    }),
  })
  const packages = run(process.execPath, ["test/run-package-task.mjs", "test", "--list", ...(fullSuite ? [] : ["--affected", base])])
  const shards = packageTestShards(packages.trim().split(",").filter(Boolean))
  const lines = Object.entries({
    ...selected,
    "package-tests": shards.length > 0,
    "package-shards": JSON.stringify(shards),
  }).map(([job, value]) => `${job}=${value}\n`).join("")
  process.stdout.write(lines)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

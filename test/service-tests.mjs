#!/usr/bin/env node
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

export const serviceVariables = Object.freeze(["VITEHUB_TEST_POSTGRES_URL", "VITEHUB_TEST_REDIS_URL", "VITEHUB_TEST_LIBSQL_URL", "VITEHUB_TEST_UPSTASH_TOKEN", "VITEHUB_TEST_UPSTASH_URL", "BLOB_CONFORMANCE_MINIO_ENDPOINT", "BLOB_CONFORMANCE_AZURE_CONNECTION_STRING"])

const leadingBuild = /^vp run (?:--cache )?-t ([@\w./-]+)#build$/

export function findServiceTests(root) {
  const result = spawnSync("git", [
    "grep",
    "-l",
    "-E",
    serviceVariables.join("|"),
    "--",
    ":(glob)packages/*/test/**/*.test.ts",
  ], { cwd: root, encoding: "utf8" })
  if (result.status === 1) return []
  if (result.status !== 0) throw new Error(`git grep failed: ${result.stderr || result.error?.message}`)
  return result.stdout.split("\n").filter(Boolean).sort()
}

export function groupByPackage(files) {
  const groups = new Map()
  for (const file of files) {
    const [, name] = file.split("/")
    const directory = `packages/${name}`
    groups.set(directory, [...groups.get(directory) ?? [], relative(directory, file)])
  }
  return groups
}

export function shardPackages(groups, shard) {
  const [index, count] = shard.split("/").map(Number)
  if (!/^\d+\/\d+$/.test(shard) || index < 1 || index > count) throw new Error(`--shard must look like 1/3, not ${shard}.`)
  return new Map([...groups].filter((_, position) => position % count === index - 1))
}

export function packageBuilds(testScript) {
  const builds = []
  for (const part of String(testScript ?? "").split("&&").map(command => command.trim())) {
    const match = leadingBuild.exec(part)
    if (!match) break
    builds.push(match[1])
  }
  return builds
}

function runVp(vp, args, cwd) {
  console.log(`[service-tests] ${relative(process.cwd(), cwd) || "."}: vp ${args.join(" ")}`)
  const result = spawnSync(process.execPath, [vp, ...args], { cwd, stdio: "inherit" })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function main() {
  const root = resolve(import.meta.dirname, "..")
  const { values } = parseArgs({ options: { list: { type: "boolean" }, shard: { type: "string", default: "1/1" } } })
  const groups = shardPackages(groupByPackage(findServiceTests(root)), values.shard)
  if (values.list) {
    for (const [directory, files] of groups) console.log(`${directory}: ${files.join(" ")}`)
    return
  }
  if (groups.size === 0) {
    console.log(`[service-tests] No package test reads ${serviceVariables.join(", ")}.`)
    return
  }
  const sources = [...groups].flatMap(([directory, files]) => files.map(file => readFileSync(join(root, directory, file), "utf8")))
  const missing = serviceVariables.filter(name => sources.some(source => source.includes(name)) && !process.env[name])
  if (missing.length) {
    console.error(`[service-tests] Set ${missing.join(" and ")}. A service test skips when its variable is not set.`)
    process.exit(1)
  }

  const vp = fileURLToPath(new URL("./bin/vp", import.meta.resolve("vite-plus/package.json")))
  for (const [directory, files] of groups) {
    const manifest = JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8"))
    for (const name of packageBuilds(manifest.scripts?.test)) runVp(vp, ["run", "--cache", "-t", `${name}#build`], root)
    runVp(vp, ["test", "run", "--no-file-parallelism", ...files], join(root, directory))
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

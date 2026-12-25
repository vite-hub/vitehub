import { execFileSync, spawnSync } from "node:child_process"
import { globSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const cli = resolve(root, "node_modules/vite-doctor/dist/cli.mjs")
const hasHeapLimit = /(?:^|\s)--max-old-space-size(?:=|\s|$)/.test(process.env.NODE_OPTIONS ?? "")
const codemodInputApps = ["packages/codemods/examples/nuxt-safe-runtime-config"]
const appRoots = globSync([
  "fixtures/tutorials/*/package.json",
  "packages/*/examples/*/package.json",
  "packages/*/frameworks/package.json",
  "playground/*/package.json",
], { cwd: root }).map(dirname).filter(app => !codemodInputApps.includes(app)).sort()

function writeNuxtDoctorManifest(app) {
  if (!globSync("nuxt.config.*", { cwd: resolve(root, app) }).length) return
  const { status, error } = spawnSync(resolve(root, app, "node_modules/.bin/nuxt"), ["prepare"], { cwd: resolve(root, app), stdio: "inherit" })
  if (error) throw error
  if (status !== 0) throw new Error(`nuxt prepare failed in ${app}`)
}

function scan(project, config, baseline) {
  const nodeArgs = hasHeapLimit ? [] : [project === "." ? "--max-old-space-size=8192" : "--max-old-space-size=1024"]
  const { status, error, signal } = spawnSync(process.execPath, [
    ...nodeArgs, cli, project, "--config", resolve(root, config), "--baseline", resolve(root, baseline),
    "--strict", "--no-cache", "--max-warnings", "0", "--new-only", ...process.argv.slice(2),
  ], { cwd: root, stdio: "inherit" })
  if (error) throw error
  if (signal) throw new Error(`Doctor scan for ${project} stopped with ${signal}`)
  if (status !== 0 && process.env.GITHUB_ACTIONS === "true" && !process.argv.includes("--update-baseline")) {
    throw new Error(`Doctor scan for ${project} failed with exit code ${status}`)
  }
  if (status !== 0) process.exitCode = status
}

execFileSync(process.execPath, ["node_modules/nuxt/bin/nuxt.mjs", "prepare"], {
  cwd: resolve(root, "packages/flags/examples/nuxt"),
  env: { ...process.env, VITEHUB_DOCTOR: "1" },
  stdio: "inherit",
})

scan(".", "doctor.strict.config.mjs", "doctor-baseline.json")
for (const app of appRoots) {
  writeNuxtDoctorManifest(app)
  scan(app, "doctor.app.config.mjs", `doctor-app-baselines/${app}.json`)
}

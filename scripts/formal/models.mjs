import { spawnSync } from "node:child_process"
import { readdirSync } from "node:fs"
import { join } from "node:path"

const dir = "test/formal"
const models = readdirSync(dir).filter(name => name.endsWith(".tla.ts")).sort()
const failed = []
for (const model of models) {
  console.log(`=== ${model}`)
  const run = spawnSync(process.execPath, ["node_modules/tla/dist/cli.js", join(dir, model), "-noGenerateSpecTE", "-noGenerateSpecTEBin"], { stdio: "inherit" })
  if (run.status !== 0) failed.push(`${model} (exit ${run.status})`)
}
if (failed.length) {
  console.error(`Model check failed: ${failed.join(", ")}`)
  process.exit(1)
}
console.log(`${models.length} models passed`)

import { spawnSync } from "node:child_process"

const steps = [
  ["vp", ["run", "--cache", "--filter", "@vite-hub/agent...", "--filter", "@vite-hub/ui...", "--filter", "@vite-hub/docs...", "--filter", "vite-hub...", "build"]],
  ["nuxi", ["prepare"]],
]

const localInstall = !process.env.CI && process.env.npm_command === "install"

if (process.env.VITEHUB_SKIP_DOCS_PREPARE === "1") {
  console.log("Skipping the docs build and nuxi prepare (VITEHUB_SKIP_DOCS_PREPARE=1).")
}
else if (localInstall) {
  console.log("Skipping the docs build and nuxi prepare. The docs scripts (dev, build, test, typecheck) run them when needed.")
}
else {
  for (const [command, args] of steps) {
    const result = spawnSync(command, args, { stdio: "inherit", shell: process.platform === "win32" })
    if (result.error) throw result.error
    if (result.status !== 0) process.exit(result.status ?? 1)
  }
}

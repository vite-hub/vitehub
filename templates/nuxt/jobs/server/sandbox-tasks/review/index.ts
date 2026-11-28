import { spawn } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

interface Input {
  cloneUrl: string
  ref?: string
  /** `http.<url>.extraheader` for a private repository, passed through GIT_CONFIG_* so it is not in the process list. */
  auth?: { key: string, value: string }
}

// This file runs in the Sandbox, not in the app server. It clones the repository and runs its test and lint scripts.
export default async function review(input: Input) {
  const lines: string[] = []
  const run = (command: string, args: string[], cwd: string, env: Record<string, string> = {}) => new Promise<number>((resolve) => {
    lines.push(`$ ${[command, ...args].join(" ")}`)
    const child = spawn(command, args, { cwd, env: { ...process.env, CI: "1", ...env } })
    const output = (chunk: Buffer) => lines.push(...chunk.toString().split("\n").filter(Boolean))
    child.stdout.on("data", output)
    child.stderr.on("data", output)
    child.on("error", (error) => {
      lines.push(error.message)
      resolve(127)
    })
    child.on("close", code => resolve(code ?? 1))
  })

  const directory = await mkdtemp(join(tmpdir(), "review-"))
  const auth = input.auth ? { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: input.auth.key, GIT_CONFIG_VALUE_0: input.auth.value } : undefined
  const branch = input.ref ? ["--branch", input.ref] : []
  const cloned = await run("git", ["clone", "--depth", "1", ...branch, input.cloneUrl, directory], tmpdir(), auth)
  if (cloned !== 0) throw new Error(`git clone exited with ${cloned}.\n${lines.slice(-20).join("\n")}`)

  const commit = await new Promise<string>((resolve) => {
    const child = spawn("git", ["rev-parse", "HEAD"], { cwd: directory })
    let sha = ""
    child.stdout.on("data", (chunk: Buffer) => sha += chunk.toString())
    child.on("close", () => resolve(sha.trim()))
  })

  const pkg: { scripts?: Record<string, string>, dependencies?: object, devDependencies?: object } = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))
  const manager = existsSync(join(directory, "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(directory, "yarn.lock")) ? "yarn" : "npm"
  const wanted = ["test", "lint"].filter(name => pkg.scripts?.[name])
  if (wanted.length && (pkg.dependencies || pkg.devDependencies)) {
    if (manager === "npm") await run("npm", ["install", "--no-audit", "--no-fund"], directory)
    else await run("corepack", [manager, "install"], directory)
  }
  const checks: { name: string, command: string, exitCode: number, durationMs: number }[] = []
  for (const name of wanted) {
    const started = Date.now()
    const exitCode = manager === "npm" ? await run("npm", ["run", name], directory) : await run("corepack", [manager, "run", name], directory)
    checks.push({ name, command: `${manager} run ${name}`, exitCode, durationMs: Date.now() - started })
  }
  return { commit, checks, log: lines.slice(-200) }
}

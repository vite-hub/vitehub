import { execFile, spawn } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { mkdir, mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

type Input = { cloneUrl: string, ref?: string } | { archive: Uint8Array, commit: string }
const git = promisify(execFile)

export default async function review(input: Input) {
  const lines: string[] = []
  const run = (command: string, args: string[], cwd: string) => new Promise<number>((resolve) => {
    lines.push(`$ ${[command, ...args].join(" ")}`)
    const child = spawn(command, args, { cwd, env: { CI: "1", HOME: process.env.HOME, PATH: process.env.PATH } })
    const output = (chunk: Buffer) => lines.push(...chunk.toString().split("\n").filter(Boolean))
    child.stdout.on("data", output)
    child.stderr.on("data", output)
    child.on("error", (error) => {
      lines.push(error.message)
      resolve(127)
    })
    child.on("close", code => resolve(code ?? 1))
  })

  const work = await mkdtemp(join(tmpdir(), "review-"))
  const directory = join(work, "source")
  let commit: string
  if ("archive" in input) {
    await mkdir(directory)
    const archive = join(work, "source.tar.gz")
    writeFileSync(archive, input.archive)
    const extracted = await run("tar", ["-xzf", archive, "--strip-components=1"], directory)
    if (extracted !== 0) throw new Error(`Archive extraction exited with ${extracted}.\n${lines.slice(-20).join("\n")}`)
    commit = input.commit
  }
  else {
    const branch = input.ref ? ["--branch", input.ref] : []
    const cloned = await run("git", ["clone", "--depth", "1", ...branch, "--", input.cloneUrl, directory], work)
    if (cloned !== 0) throw new Error(`git clone exited with ${cloned}.\n${lines.slice(-20).join("\n")}`)
    if (input.ref) {
      const { stdout } = await git("git", ["branch", "--show-current"], { cwd: directory })
      if (stdout.trim() !== input.ref) throw new Error(`Branch ${input.ref} does not exist.`)
    }
    const { stdout } = await git("git", ["rev-parse", "HEAD"], { cwd: directory })
    commit = stdout.trim()
  }

  const manifest = join(directory, "package.json")
  const pkg: unknown = existsSync(manifest) ? JSON.parse(readFileSync(manifest, "utf8")) : {}
  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) throw new Error("Expected package.json to contain an object.")
  const scripts: unknown = Reflect.get(pkg, "scripts")
  const manager = existsSync(join(directory, "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(directory, "yarn.lock")) ? "yarn" : "npm"
  const wanted = ["test", "lint"].filter(name => scripts && typeof scripts === "object" && typeof Reflect.get(scripts, name) === "string")
  const checks: { name: string, command: string, exitCode: number, durationMs: number }[] = []
  if (wanted.length && ["dependencies", "devDependencies", "optionalDependencies"].some(name => Object.hasOwn(pkg, name))) {
    const started = Date.now()
    const exitCode = manager === "npm" ? await run("npm", ["install", "--no-audit", "--no-fund"], directory) : await run("corepack", [manager, "install"], directory)
    if (exitCode !== 0) {
      checks.push({ name: "install", command: `${manager} install`, exitCode, durationMs: Date.now() - started })
      return { commit, checks, log: lines.slice(-200) }
    }
  }
  for (const name of wanted) {
    const started = Date.now()
    const exitCode = manager === "npm" ? await run("npm", ["run", name], directory) : await run("corepack", [manager, "run", name], directory)
    checks.push({ name, command: `${manager} run ${name}`, exitCode, durationMs: Date.now() - started })
  }
  return { commit, checks, log: lines.slice(-200) }
}

import { execFile, spawnSync } from "node:child_process"
import { generateKeyPairSync, type KeyObject } from "node:crypto"
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { promisify } from "node:util"
import { onTestFinished } from "vitest"

const exec = promisify(execFile)
let cachedRsaKey: KeyObject | undefined

export async function tempDir(prefix = "vitehub-presets-"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await exec("git", args, { cwd })).stdout.trim()
}

export async function gitAsTest(cwd: string, ...args: string[]): Promise<string> {
  return await git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.test", ...args)
}

export async function gitCommit(cwd: string, message: string): Promise<string> {
  await git(cwd, "add", "-A")
  await gitAsTest(cwd, "commit", "-q", "-m", message)
  return await git(cwd, "rev-parse", "HEAD")
}

export function gitSync(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout
}

export async function pullRequestGitFixture(): Promise<{ root: string, source: string, target: string, head: string }> {
  const root = await tempDir("vitehub-pr-git-")
  const source = join(root, "source")
  const target = join(root, "provider")
  await mkdir(source)
  await mkdir(target)
  await git(source, "init", "-b", "feature")
  await git(source, "config", "user.name", "Test")
  await git(source, "config", "user.email", "test@example.com")
  await git(source, "remote", "add", "origin", "https://github.com/acme/base.git")
  await git(source, "remote", "set-url", "--push", "origin", "https://github.com/contributor/fork.git")
  await writeFile(join(source, "file.txt"), "before\n")
  await git(source, "add", ".")
  await git(source, "commit", "-m", "base")
  await cp(join(source, "file.txt"), join(target, "file.txt"))
  return { root, source, target, head: await git(source, "rev-parse", "HEAD") }
}

export function testPrivateKey(type: "pkcs1" | "pkcs8" = "pkcs8"): string {
  cachedRsaKey ??= generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey
  return cachedRsaKey.export({ format: "pem", type }).toString()
}

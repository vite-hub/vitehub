import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { isBuiltin, registerHooks } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { stripVTControlCharacters } from "node:util"

import { afterEach, vi } from "vitest"

import { runViteHubCli } from "../src/index.ts"

import type { ViteHubCliSpawn } from "@vite-hub/internal/cli"
import type { HostCliRun } from "@vite-hub/internal/host-credentials"
import type { ProvisionStep } from "@vite-hub/internal/provision"
import type { Result } from "whocalls"

const directories: string[] = []
const packageResolvers: ReturnType<typeof registerHooks>[] = []

afterEach(async () => {
  for (const hooks of packageResolvers.splice(0)) hooks.deregister()
  await Promise.all(directories.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

export function isolateProjectPackages(root: string): void {
  const issuer = pathToFileURL(join(root, "package.json")).href
  packageResolvers.push(registerHooks({
    resolve(specifier, context, nextResolve) {
      const name = specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/")
      if (context.parentURL === issuer && !isBuiltin(specifier) && !existsSync(join(root, "node_modules", name))) {
        throw Object.assign(new Error(`Cannot find module '${specifier}' in the test project`), { code: "MODULE_NOT_FOUND" })
      }
      return nextResolve(specifier, context)
    },
  }))
}

export async function createProject(files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-cli-setup-"))
  directories.push(root)
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await writeFile(join(root, file), content)
  }
  return root
}

export const pnpmManifest: string = JSON.stringify({ name: "app", packageManager: "pnpm@10.0.0", type: "module" })

export function viteConfig(options: string): string {
  return `import { defineConfig } from "vite"\nimport { vitehub } from "vite-hub"\n\nexport default defineConfig({\n  plugins: [vitehub(${options})],\n})\n`
}

interface SetupRun<T> {
  exitCode: number
  json: T
  loadConfig: ReturnType<typeof vi.fn>
  stderr: string
  stdout: string
}

const noSpawn: ViteHubCliSpawn = async (command) => {
  throw new Error(`setup tests must not spawn ${command}`)
}

interface FakeManifest {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

function specifierName(specifier: string): string {
  return specifier.includes("://") ? specifier : specifier.replace(/(?<=.)@.*$/u, "")
}

export function fakePackageManager(root: string): { calls: string[][], spawn: ViteHubCliSpawn } {
  const calls: string[][] = []
  const spawn: ViteHubCliSpawn = async (command, args) => {
    calls.push([command, ...args])
    const [verb, ...rest] = args
    const dev = rest[0] === "-D" || rest[0] === "-d"
    const names = dev ? rest.slice(1) : rest
    const file = join(root, "package.json")
    const manifest = JSON.parse(await readFile(file, "utf8")) as FakeManifest
    if (verb === "add" || verb === "install") {
      const field = dev ? "devDependencies" : "dependencies"
      manifest[field] = { ...manifest[field], ...Object.fromEntries(names.map(name => [specifierName(name), "1.0.0"])) }
    }
    else if (verb === "remove" || verb === "uninstall") {
      for (const field of ["dependencies", "devDependencies"] as const) {
        for (const name of names) delete manifest[field]?.[name]
        if (manifest[field] && !Object.keys(manifest[field]).length) delete manifest[field]
      }
    }
    else {
      throw new Error(`fake package manager does not know ${command} ${args.join(" ")}`)
    }
    await writeFile(file, JSON.stringify(manifest))
    return { exitCode: 0 }
  }
  return { calls, spawn }
}

export const noHostCli: HostCliRun = async () => ({ exitCode: 1, stdout: "" })

interface SetupRunOptions {
  fetch?: typeof fetch
  provisionRoot?: string
  provisionSteps?: () => readonly ProvisionStep[]
  runHostCli?: HostCliRun
  spawn?: ViteHubCliSpawn
  terminal?: boolean
}

export async function runSetup<T = Record<string, unknown>>(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}, options: SetupRunOptions = {}): Promise<SetupRun<T>> {
  let stdout = ""
  let stderr = ""
  const loadConfig = vi.fn(async () => {
    throw new Error("setup commands must not load the config")
  })
  const exitCode = await runViteHubCli({
    args,
    cwd,
    env,
    fetch: options.fetch ?? (async (input: string | URL | Request) => {
      throw new Error(`unexpected request to ${String(input)}`)
    }),
    loadConfig,
    loadProvision: async () => ({ rootDir: options.provisionRoot ?? cwd, steps: options.provisionSteps?.() ?? [] }),
    runHostCli: options.runHostCli ?? noHostCli,
    spawn: options.spawn ?? noSpawn,
    stderr: { write: (chunk: string | Uint8Array) => { stderr += String(chunk) } },
    stdout: { isTTY: options.terminal, write: (chunk: string | Uint8Array) => { stdout += String(chunk) } },
  })
  const json = (args.includes("--json") ? JSON.parse(stdout) : {}) as T
  return { exitCode, json, loadConfig, stderr, stdout }
}

export async function runOperationCommand<T = Record<string, unknown>>(args: string[], cwd: string, env: NodeJS.ProcessEnv = {}, options: SetupRunOptions = {}) {
  const run = await runSetup<Result<T>>(args, cwd, env, { ...options, terminal: true })
  const text = stripVTControlCharacters(run.stdout).replace(/^✔ .*\n\n/u, "").replace(/^changed: \w+\n$/mu, "")
  return { ...run, failure: run.json.ok ? undefined : run.json.failure, json: (run.json.ok ? run.json.output : undefined) as T, text }
}

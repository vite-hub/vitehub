import { existsSync, readFileSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { matchesGlob } from "node:path"
import { stripVTControlCharacters } from "node:util"

import { isRecord } from "@vite-hub/internal/object"
import { dirname, join, relative } from "pathe"
import { isMap, parseDocument } from "yaml"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { setupExitCodes, setupFailure } from "./envelope.ts"
import { declaresNuxt5, pnpmWorkspaceFile } from "./project.ts"
import { formatInstallCommand, installArgs } from "./status.ts"

import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { FeatureId } from "@vite-hub/internal/features"
import type { SetupPackageManager, SetupProject } from "./project.ts"

/**
 * The packages with build scripts that a ViteHub app installs: Nuxt 4 and Workflow install esbuild, Workflow installs
 * `@swc/core` and cbor-extract, and Wrangler on Cloudflare installs esbuild and workerd. pnpm 11 and later stop the
 * install while a build script waits for approval. Each of these packages runs without its build script: esbuild,
 * workerd, and `@swc/core` load the binary of their platform package, and cbor-extract loads its prebuilt addon, so the
 * app declines every one of them.
 */
export function declinedBuilds(project: Pick<SetupProject, "framework" | "nuxt">, host: ViteHubHost | "unknown", features: readonly FeatureId[]): string[] {
  const workflow = features.includes("workflow")
  const cloudflare = host === "cloudflare"
  return [
    ...((project.framework === "nuxt" && !declaresNuxt5(project.nuxt)) || workflow || cloudflare ? ["esbuild"] : []),
    ...(cloudflare ? ["workerd"] : []),
    ...(workflow ? ["@swc/core", "cbor-extract"] : []),
  ]
}

/** A change to the pnpm build policy. `path` is relative to the project root, and `file` is absolute. */
export interface PnpmBuildsChange {
  path: string
  file: string
  before?: string
  after: string
}

function named(policy: unknown, name: string): boolean {
  if (!isRecord(policy)) return false
  if (policy.dangerouslyAllowAllBuilds === true) return true
  const matches = (key: unknown) => typeof key === "string" && (key === name || key.startsWith(`${name}@`))
  if (isRecord(policy.allowBuilds) && Object.keys(policy.allowBuilds).some(matches)) return true
  return ["onlyBuiltDependencies", "ignoredBuiltDependencies", "neverBuiltDependencies"].some((key) => {
    const list = policy[key]
    return Array.isArray(list) && list.some(matches)
  })
}

function pnpmBuildPolicyFile(root: string): string {
  const local = join(root, "pnpm-workspace.yaml")
  const workspace = pnpmWorkspaceFile(root)
  if (!workspace || workspace === local) return local
  const document = parseDocument(readFileSync(workspace, "utf8"))
  if (document.errors.length) return workspace
  const policy: unknown = document.toJS()
  if (!isRecord(policy) || !Array.isArray(policy.packages)) return workspace
  const path = relative(dirname(workspace), root)
  const patterns = policy.packages.filter((pattern): pattern is string => typeof pattern === "string")
  const includes = (pattern: string) => matchesGlob(path, pattern.replace(/^\.\//u, "").replace(/\/$/u, ""))
  return patterns.some(pattern => !pattern.startsWith("!") && includes(pattern))
    && !patterns.some(pattern => pattern.startsWith("!") && includes(pattern.slice(1))) ? workspace : local
}

/**
 * Adds `allowBuilds: { <name>: false }` for each of `names` that the pnpm build policy does not name yet. It edits the
 * `pnpm-workspace.yaml` of the project or of its pnpm workspace, or creates one in the project. Undefined when the
 * package manager is not pnpm, or when the policy already names every package.
 */
export function planPnpmBuilds(project: Pick<SetupProject, "packageManager" | "root">, names: readonly string[]): PnpmBuildsChange | undefined {
  if (project.packageManager !== "pnpm" || !names.length) return
  const file = pnpmBuildPolicyFile(project.root)
  const before = existsSync(file) ? readFileSync(file, "utf8") : undefined
  const document = parseDocument(before ?? "")
  if (document.errors.length || (document.contents !== null && !isMap(document.contents))) return
  const policy: unknown = document.toJS()
  const missing = names.filter(name => !named(policy, name))
  if (!missing.length) return
  if (document.has("allowBuilds") && !isMap(document.get("allowBuilds", true))) return
  for (const name of missing) document.setIn(["allowBuilds", name], false)
  return { after: document.toString(), file, path: relative(project.root, file), ...(before === undefined ? {} : { before }) }
}

/** Writes a planned build policy change. Throws when the file changed after the plan. */
export async function writePnpmBuilds(change: PnpmBuildsChange): Promise<void> {
  if (change.before === undefined) {
    await mkdir(dirname(change.file), { recursive: true })
    try {
      await writeFile(change.file, change.after, { flag: "wx" })
    }
    catch {
      throw setupFailure(cliErrorDiagnostics.SETUP_FILE_EXISTS({ file: change.path }), setupExitCodes.conflict)
    }
    return
  }
  if (await readFile(change.file, "utf8") !== change.before) throw setupFailure(cliErrorDiagnostics.SETUP_STALE_PLAN({ file: change.path }), setupExitCodes.stalePlan)
  await writeFile(change.file, change.after)
}

function ignoredBuilds(output: string): string[] {
  const list = output.match(/Ignored build scripts:\s*((?:@[^\s/,]+\/)?[\w.-]+(?:@[^\s,]+)?(?:,\s*(?:@[^\s/,]+\/)?[\w.-]+(?:@[^\s,]+)?)*)/u)?.[1]
  return list ? list.split(",").map(spec => spec.trim().replace(/(?<=.)@[^@]*$/u, "")) : []
}

/** What the setup command reports when an install fails. `filesWritten` is `possible` after a scaffold that may have written files. */
export interface SetupInstallFailure {
  filesWritten: boolean | "possible"
  root: string
}

/**
 * Installs `packages` with the package manager. The package manager's error output still reaches the terminal, and a
 * failure throws `SETUP_INSTALL_FAILED` with that output, so `--json` shows the real error too.
 */
export async function installPackages(context: Pick<ViteHubCliContext, "env" | "spawn"> & Partial<Pick<ViteHubCliContext, "stderr">>, packageManager: SetupPackageManager, packages: readonly string[], dev: boolean, failure: SetupInstallFailure): Promise<void> {
  const commandArgs = installArgs(packageManager, packages, dev)
  const tails = { stderr: "", stdout: "" }
  const onOutput = (text: string, stream: keyof typeof tails) => {
    context.stderr?.write(text)
    tails[stream] = (tails[stream] + text).slice(-16_384)
  }
  const result = await context.spawn(packageManager, commandArgs, { cwd: failure.root, env: context.env, onOutput, stderr: "pipe", stdout: "pipe" })
  if (result.stdout && !tails.stdout) onOutput(result.stdout, "stdout")
  if (result.stderr && !tails.stderr) onOutput(result.stderr, "stderr")
  if (result.exitCode === 0) return
  const streams = [tails.stdout, tails.stderr].map(stripVTControlCharacters)
  const output = streams.map(text => text.trim().split("\n").map(line => line.trimEnd()).filter(Boolean).slice(-20).join("\n")).filter(Boolean).join("\n")
  const ignored = packageManager === "pnpm" ? [...new Set(streams.flatMap(ignoredBuilds))] : []
  throw setupFailure(cliErrorDiagnostics.SETUP_INSTALL_FAILED({
    command: formatInstallCommand(packageManager, commandArgs),
    exitCode: result.exitCode ?? result.signal,
    filesWritten: failure.filesWritten,
    ...(output ? { output } : {}),
    ...(ignored.length ? { ignored, workspaceFile: pnpmBuildPolicyFile(failure.root) } : {}),
  }), setupExitCodes.error)
}

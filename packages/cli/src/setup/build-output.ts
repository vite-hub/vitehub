import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"

import { resolveDeploymentPlan } from "@vite-hub/internal/deployment"
import { join } from "pathe"

import { cliErrorDiagnostics } from "../error-diagnostics.ts"
import { isRecord, optionalString } from "./deploy/host.ts"
import { setupFailure, setupExitCodes } from "./envelope.ts"

import type { DeploymentDeployManifest, DeploymentEnvEntry, DeploymentWriteTarget } from "@vite-hub/internal/build/deployment-plan-output"
import type { ViteHubCliContext } from "@vite-hub/internal/cli"
import type { DeployHost } from "./deploy/host.ts"
import type { SetupProject } from "./project.ts"

/** Fails when `package.json` has no `build` script. Deploy calls it before it creates anything on the host. */
export async function requireBuildScript(project: SetupProject): Promise<string> {
  const command = `${project.packageManager} run build`
  const manifest: unknown = existsSync(join(project.root, "package.json")) ? JSON.parse(await readFile(join(project.root, "package.json"), "utf8")) : undefined
  if (!isRecord(manifest) || !isRecord(manifest.scripts) || typeof manifest.scripts.build !== "string") {
    throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_BUILD_FAILED({ command, framework: project.framework }), setupExitCodes.error)
  }
  return command
}

/**
 * Runs the build script for `host`. VITEHUB_HOST_SOURCE=cli makes `host` win over a `host` literal in vitehub().
 * `migrate` sets VITEHUB_MIGRATE_ON_DEPLOY to `1` to apply Postgres migrations or `0` to skip them.
 */
export async function build(project: SetupProject, host: DeployHost, context: ViteHubCliContext, { migrate }: { migrate?: boolean } = {}): Promise<void> {
  const command = await requireBuildScript(project)
  const env = { ...context.env, VITEHUB_HOST: host, VITEHUB_HOST_SOURCE: "cli", VITEHUB_LINK_ROOT: project.root, ...migrate === undefined ? {} : { VITEHUB_MIGRATE_ON_DEPLOY: migrate ? "1" : "0" } }
  const result = await context.spawn(project.packageManager, ["run", "build"], { cwd: project.root, env, stdout: "stderr" })
  if (result.exitCode !== 0) throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_BUILD_FAILED({ command, exitCode: result.exitCode ?? result.signal }), setupExitCodes.error)
}

export interface BuildOutput {
  outputDir: string
  identityName?: string
  /** The host variable names that the app reads, from `env` of `deployment.json`. Empty when the build lists none. */
  env: DeploymentEnvEntry[]
  /**
   * The folder of the stage env files that the app loads: Vite's resolved `envDir`, from `deployment.json`. It is
   * `false` when the app loads no env file, and the project root for a build that does not record it.
   */
  envDir: string | false
  /** What deploy does after the upload: the paths to check and the IndexNow submission. Empty when the build has none. */
  deploy: DeploymentDeployManifest
  writeTargets?: DeploymentWriteTarget[]
}

function readWriteTargets(value: unknown): DeploymentWriteTarget[] | undefined {
  if (!Array.isArray(value)) return
  return value.flatMap((entry): DeploymentWriteTarget[] => {
    if (!isRecord(entry)) return []
    const { resource, status, reason } = entry
    return typeof resource === "string" && typeof reason === "string" && (status === "shared" || status === "separate")
      ? [{ resource, status, reason }]
      : []
  })
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(item => typeof item === "string") : []
}

function readEnvEntry(value: unknown): DeploymentEnvEntry[] {
  if (!isRecord(value)) return []
  const names = stringList(value.names)
  const prefix = optionalString(value.prefix)
  if (!names.length && !prefix) return []
  const owners = stringList(value.owners)
  const path = optionalString(value.path)
  return [{
    ...(path ? { path } : {}),
    names,
    ...(prefix ? { prefix } : {}),
    required: value.required === true,
    secret: value.secret === true,
    hasDefault: value.hasDefault === true,
    ...(owners.length ? { owners } : {}),
  }]
}

function readDeploy(value: unknown): DeploymentDeployManifest {
  if (!isRecord(value)) return { check: [] }
  const check = stringList(value.check).filter(path => path.startsWith("/") && !path.startsWith("//"))
  const indexNow = isRecord(value.indexNow) ? value.indexNow : undefined
  const key = optionalString(indexNow?.key)
  const url = optionalString(indexNow?.url)
  return { check, ...(key && /^[\w-]{8,128}$/u.test(key) && url && URL.canParse(url) ? { indexNow: { key, url: new URL(url).origin } } : {}) }
}

/** Reads `<output>/deployment.json`, which the build writes, and checks that it is for `host`. */
export async function readBuildOutput(root: string, host: DeployHost): Promise<BuildOutput> {
  const outputDir = join(root, resolveDeploymentPlan(host).output.directory)
  const file = join(outputDir, "deployment.json")
  let manifest: unknown
  try {
    manifest = JSON.parse(await readFile(file, "utf8"))
  }
  catch {
    throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_OUTPUT_MISSING({ file }), setupExitCodes.error)
  }
  const built = isRecord(manifest) ? optionalString(manifest.host) : undefined
  if (built !== host) throw setupFailure(cliErrorDiagnostics.SETUP_DEPLOY_HOST_MISMATCH({ built: built ?? "an unknown host", host }), setupExitCodes.conflict)
  const identityName = isRecord(manifest) && isRecord(manifest.identity) ? optionalString(manifest.identity.name) : undefined
  const env = isRecord(manifest) && Array.isArray(manifest.env) ? manifest.env.flatMap(readEnvEntry) : []
  const recordedEnvDir = isRecord(manifest) ? manifest.envDir : undefined
  const envDir = recordedEnvDir === false ? false : typeof recordedEnvDir === "string" ? join(outputDir, recordedEnvDir) : root
  const deploy = readDeploy(isRecord(manifest) ? manifest.deploy : undefined)
  const writeTargets = readWriteTargets(isRecord(manifest) ? manifest.writeTargets : undefined)
  return { deploy, env, envDir, outputDir, ...(identityName ? { identityName } : {}), ...(writeTargets ? { writeTargets } : {}) }
}

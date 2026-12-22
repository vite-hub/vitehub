import { access, mkdir, writeFile } from "node:fs/promises"
import { basename, dirname, relative, resolve } from "node:path"

import type { DeploymentPlan, ViteHubHost } from "../deployment.ts"
import type { ViteHubProviderOutputEntry } from "../inspect.ts"
import { internalErrorDiagnostics } from "../error-diagnostics.ts"

/**
 * One set of host variables that the deployed app reads, as `deployment.json` lists it: a Server Env declaration, or
 * a variable that a primitive reads itself, such as `VITEHUB_SECRET` or `BLOB_READ_WRITE_TOKEN`.
 * It holds names only, so `vitehub deploy` can check the host without booting Vite. It never holds a value.
 */
export interface DeploymentEnvEntry {
  /** The declaration path, such as `env.server.github.token`, when it is safe to show. Primitive entries have none. */
  path?: string
  /** The host variable names, in read order. The first name that is set supplies the value. */
  names: readonly string[]
  /** Any variable whose name starts with this prefix supplies the value, such as `VITEHUB_CONSOLE_KEY_`. */
  prefix?: string
  required: boolean
  secret: boolean
  /** A default supplies the value when no name is set. */
  hasDefault: boolean
  /** The primitives that read these names, such as `blob`. Server Env declarations have none. */
  owners?: readonly string[]
}

/** What `vitehub deploy` does after it uploads the build, from `deploy` and `health` of `vitehub()`. */
export interface DeploymentDeployManifest {
  /** Paths on the deployed URL that must answer with a 2xx status, such as `/_vitehub/health`. */
  check: readonly string[]
  /** Submit the sitemap URLs of `url` to IndexNow after a production deploy. The site serves `/<key>.txt`. */
  indexNow?: { key: string, url: string }
}

/** What a primitive needs to know to name the variables it reads in the deployed app. */
export interface DeploymentEnvContext {
  host: ViteHubHost
}

/**
 * The host variables that a primitive reads itself, outside the Server Env registry, for one host and its resolved
 * config. A Vite plugin exposes it as `api.deploymentEnv`, and the build writes the result to `deployment.json`.
 * Return names only, never values.
 */
export type DeploymentEnvContribution = (context: DeploymentEnvContext) => readonly DeploymentEnvEntry[]

/** A write route whose scope is known from the resolved plugin config. Never include credentials. */
export interface DeploymentWriteTarget {
  resource: string
  status: "shared" | "separate"
  reason: string
}

export type DeploymentWriteTargetsContribution = (context: DeploymentEnvContext) => readonly DeploymentWriteTarget[]

const hostVariableName = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

function deploymentContribution(plugin: unknown, key: string): unknown {
  if (!plugin || typeof plugin !== "object") return
  const api: unknown = Reflect.get(plugin, "api")
  if (!api || typeof api !== "object") return
  return Reflect.get(api, key)
}

/** The entries that the Vite plugins contribute through `api.deploymentEnv` for one host. */
export function collectDeploymentEnv(plugins: readonly unknown[] | undefined, context: DeploymentEnvContext): DeploymentEnvEntry[] {
  return (plugins ?? []).flatMap((plugin) => {
    const contribution = deploymentContribution(plugin, "deploymentEnv")
    // SAFETY: `api.deploymentEnv` is the documented contribution member. Its result passes through `deploymentEnvEntry()`.
    return typeof contribution === "function" ? (contribution as DeploymentEnvContribution)(context) : []
  })
}

/** Reads the write targets contributed by resolved Vite plugins. */
export function collectDeploymentWriteTargets(plugins: readonly unknown[] | undefined, context: DeploymentEnvContext): DeploymentWriteTarget[] {
  return (plugins ?? []).flatMap((plugin) => {
    const contribution = deploymentContribution(plugin, "deploymentWriteTargets")
    // SAFETY: `api.deploymentWriteTargets` follows the typed contribution contract; deploy validates the manifest entries.
    return typeof contribution === "function" ? (contribution as DeploymentWriteTargetsContribution)(context) : []
  })
}

/**
 * Joins entries that read the same names: the result is required when one of them is, secret when one of them is,
 * and has a default only when all of them have one. Entries keep their first order.
 */
export function mergeDeploymentEnv(entries: readonly DeploymentEnvEntry[]): DeploymentEnvEntry[] {
  const merged = new Map<string, DeploymentEnvEntry>()
  for (const entry of entries) {
    const key = JSON.stringify([entry.path ?? null, entry.names, entry.prefix ?? null])
    const current = merged.get(key)
    if (!current) {
      merged.set(key, entry)
      continue
    }
    const owners = [...new Set([...current.owners ?? [], ...entry.owners ?? []])]
    merged.set(key, {
      ...current,
      required: current.required || entry.required,
      secret: current.secret || entry.secret,
      hasDefault: current.hasDefault && entry.hasDefault,
      ...(owners.length ? { owners } : {}),
    })
  }
  return [...merged.values()]
}

interface FinalizeDeploymentPlanOutputOptions {
  deploy?: DeploymentDeployManifest
  env?: readonly DeploymentEnvEntry[]
  envDir?: string | false
  identity?: {
    name: string
    source: string
  }
  outputDir?: string
  plan: DeploymentPlan
  rootDir: string
  serverDir?: string
  services?: object
  writeTargets?: readonly DeploymentWriteTarget[]
}

interface ResolvedPlanOutput {
  root: string
  entry?: string
  nitroFunctions?: string
}

function resolvePlanOutput(plan: DeploymentPlan, rootDir: string, outputDir?: string, serverDir?: string): ResolvedPlanOutput {
  const nitroOutputRoot = resolve(rootDir, outputDir ?? plan.output.directory)
  if (plan.host !== "netlify") {
    const entry = serverDir && plan.output.entry ? relative(nitroOutputRoot, resolve(serverDir, basename(plan.output.entry))).replaceAll("\\", "/") : plan.output.entry
    return { entry, root: nitroOutputRoot }
  }
  const root = basename(nitroOutputRoot) === "functions" && basename(dirname(nitroOutputRoot)) === "v1" ? dirname(dirname(nitroOutputRoot)) : nitroOutputRoot
  return { entry: plan.output.entry, nitroFunctions: resolve(root, "v1", "functions"), root }
}

/**
 * Lists the Provider Output that a Deployment Plan writes, for `vitehub inspect output`.
 * Paths use the resolved Nitro output directory when the host provides one.
 */
export function describeDeploymentPlanOutput(plan: DeploymentPlan, rootDir: string, outputDir?: string): ViteHubProviderOutputEntry[] {
  const output = resolvePlanOutput(plan, rootDir, outputDir)
  const entries: ViteHubProviderOutputEntry[] = [
    { description: "Deployment manifest with host, runtime, output, services, and Server Env names", owner: "vite-hub", path: resolve(output.root, "deployment.json") },
  ]
  if (plan.host === "cloudflare") {
    entries.push({ description: "Generated Cloudflare Worker config", owner: "vite-hub", path: resolve(output.root, "server/wrangler.json") })
  }
  if (plan.host === "vercel") {
    entries.push({ description: "Vercel Build Output config", owner: "vite-hub", path: resolve(output.root, "config.json") })
  }
  if (output.nitroFunctions) {
    entries.push({ description: "Nitro Netlify server functions", owner: "vite-hub", path: output.nitroFunctions })
  }
  if (plan.host === "netlify") {
    entries.push({ description: "Netlify function and static config output", owner: "vite-hub", path: resolve(output.root, "v1") })
  }
  return entries
}

function deploymentEnvEntry(entry: DeploymentEnvEntry): DeploymentEnvEntry {
  const owners = entry.owners?.filter(owner => /^[a-z][a-z0-9-]{0,63}$/.test(owner))
  return {
    ...(entry.path === undefined ? {} : { path: entry.path }),
    names: entry.names.filter(name => hostVariableName.test(name)),
    ...(entry.prefix !== undefined && hostVariableName.test(entry.prefix) ? { prefix: entry.prefix } : {}),
    required: entry.required,
    secret: entry.secret,
    hasDefault: entry.hasDefault,
    ...(owners?.length ? { owners } : {}),
  }
}

export async function finalizeDeploymentPlanOutput(options: FinalizeDeploymentPlanOutputOptions): Promise<void> {
  const output = resolvePlanOutput(options.plan, options.rootDir, options.outputDir, options.serverDir)
  const entry = output.entry ? resolve(output.root, output.entry) : undefined
  if (entry) {
    try {
      await access(entry)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      throw internalErrorDiagnostics.INTERNAL_B0040({ message: "[vitehub] The " + JSON.stringify(options.plan.host) + " host did not emit its required entry: " + entry + "." })
    }
  }
  const manifest = {
    host: options.plan.host,
    ...(options.identity ? { identity: options.identity } : {}),
    output: {
      ...options.plan.output,
      directory: relative(options.rootDir, output.root).replaceAll("\\", "/") || ".",
      ...(output.entry ? { entry: output.entry } : {}),
    },
    runtime: options.plan.runtime,
    services: options.services ?? options.plan.services,
    ...(options.env ? { env: options.env.map(deploymentEnvEntry).filter(entry => entry.names.length || entry.prefix) } : {}),
    ...(options.envDir === undefined ? {} : { envDir: options.envDir === false ? false : relative(output.root, options.envDir).replaceAll("\\", "/") || "." }),
    ...(options.deploy ? { deploy: options.deploy } : {}),
    ...(options.writeTargets ? { writeTargets: options.writeTargets.map(({ resource, status, reason }) => ({ resource, status, reason })) } : {}),
  }
  const manifestPath = resolve(output.root, "deployment.json")
  await mkdir(dirname(manifestPath), { recursive: true })
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8")
}

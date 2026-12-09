import { mkdir } from "node:fs/promises"
import { resolve } from "node:path"

import { workerEnvKey } from "../runtime/cloudflare-env-lookup.ts"
import { cleanProviderOutputConfig, writeProviderOutputConfig } from "./provider-output-config.ts"
import { toSafeAppName } from "./user-entry.ts"

import type { ProviderOutputConfigOwnership } from "./provider-output-config.ts"

export { collapseWranglerConfig, collapseWranglerConfigFile, isPlaceholderCloudflareId, wranglerEntrySpecs } from "./wrangler-bindings.ts"
export type { CollapseWranglerConfigOptions, WranglerEntryConflict, WranglerEntrySpec } from "./wrangler-bindings.ts"

export const defaultCloudflareCompatibilityDate = "2026-04-20"
export const cloudflareRuntimeExternal = "cloudflare:*"
export const vitehubD1BindingsFile = ".vitehub/d1-bindings.json"

/**
 * The Nitro plugin that gives `getActiveCloudflareEnv()` the Worker env. It reads the env of `cloudflare:workers` when
 * the Worker loads, and the env of each Durable Object that Nitro creates, which works with `disallow_importable_env`.
 * Code that runs outside a Worker request, such as a Durable Object socket message, close, or alarm, then finds its
 * bindings. A request env still comes first. The plugin does nothing outside Workers, such as in a Node prerender that
 * replaces `cloudflare:workers` with an empty env.
 */
export function renderCloudflareWorkerEnvPlugin(): string {
  const key = `Symbol.for(${JSON.stringify(workerEnvKey.description)})`
  return [
    "import { env } from \"cloudflare:workers\"",
    "",
    "const workers = typeof WebSocketPair === \"function\"",
    `if (workers) globalThis[${key}] = env`,
    "",
    "export default function vitehubCloudflareWorkerEnvPlugin(nitroApp) {",
    "  if (!workers) return",
    "  nitroApp.hooks.hook(\"cloudflare:durable:init\", (_object, { env }) => {",
    `    globalThis[${key}] = env`,
    "  })",
    "}",
    "",
  ].join("\n")
}

interface CloudflareWranglerConfigOptions {
  outputRoot?: string
  rootDir: string
  wranglerConfig?: object
  wranglerConfigDefaults?: object
  wranglerConfigOwnership?: ProviderOutputConfigOwnership
}

export function createDefaultCloudflareOutputRoot(rootDir: string): string {
  return resolve(rootDir, "dist", toSafeAppName(rootDir))
}

export async function writeCloudflareWranglerConfig(options: CloudflareWranglerConfigOptions): Promise<void> {
  const outputRoot = options.outputRoot ?? createDefaultCloudflareOutputRoot(options.rootDir)
  const configFile = resolve(outputRoot, "wrangler.json")
  if (!options.wranglerConfig) {
    await cleanProviderOutputConfig(configFile, options.wranglerConfigOwnership ?? {})
    return
  }

  await mkdir(outputRoot, { recursive: true })
  await writeProviderOutputConfig(
    configFile,
    options.wranglerConfig,
    options.wranglerConfigOwnership,
    { defaults: options.wranglerConfigDefaults, removeIfEmpty: true },
  )
}

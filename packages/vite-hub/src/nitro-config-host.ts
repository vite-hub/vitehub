/* Resolves the host from the project Nitro config in the Vite config context. A CLI host override and a runner build bypass the file. */
import { existsSync } from "node:fs"
import { join, resolve } from "node:path"
import { hostFromNitroPreset, resolveBuildRunner } from "@vite-hub/internal/deployment"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"

import type { ViteHubOptions } from "./plugins.ts"
import type { ConfigEnv, UserConfig } from "vite"

const configFiles = ["js", "ts", "mjs", "cjs", "mts", "cts", "json", "jsonc", "json5", "yaml", "yml", "toml"].map(extension => `nitro.config.${extension}`)

export function nitroConfigRoot(config: UserConfig & { vitehubCliRoot?: string }): string {
  return resolve(config.vitehubCliRoot ?? process.cwd(), config.nitro?.rootDir || config.root || ".")
}

export function hasNitroConfigFile(root: string): boolean {
  return configFiles.some(file => existsSync(join(root, file)))
}

export function hasCliHost(): boolean {
  return resolveBuildRunner() !== undefined || process.env.VITEHUB_HOST_SOURCE === "cli" && Boolean(hostFromNitroPreset(process.env.VITEHUB_HOST))
}

async function readNitroConfigPreset(root: string, { command, mode }: ConfigEnv): Promise<string | undefined> {
  const { loadOptions } = await import("nitro/builder")
  const fileName = [".env", ".env.local"]
  if (mode) fileName.push(`.env.${mode}`, `.env.${mode}.local`)
  const options = await loadOptions({ builder: "vite", dev: command === "serve", rootDir: root }, { dotenv: { fileName } })
  const preset = options._c12.layers?.find(layer => layer.configFile === "nitro.config")?.config?.preset
  return typeof preset === "string" ? preset : undefined
}

/**
 * Takes the host from the `preset` of `nitro.config.ts` when `host` is not set. When `host` is set and the preset
 * names another host, stops with `VITE_HUB_HOST_PRESET_CONFLICT`.
 */
export async function withNitroConfigHost(options: ViteHubOptions, root: string, env: ConfigEnv): Promise<ViteHubOptions> {
  if (hasCliHost() || !hasNitroConfigFile(root)) return options
  const preset = await readNitroConfigPreset(root, env)
  const presetHost = hostFromNitroPreset(preset)
  if (!preset || !presetHost) return options
  if (options.host === undefined) return { ...options, host: presetHost }
  if (options.host !== presetHost) throw viteHubErrorDiagnostics.VITE_HUB_HOST_PRESET_CONFLICT({ host: options.host, preset })
  return options
}

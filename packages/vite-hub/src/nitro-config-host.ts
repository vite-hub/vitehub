import { existsSync } from "node:fs"
import { join } from "node:path"
import { hostFromNitroPreset } from "@vite-hub/internal/deployment"

import { viteHubErrorDiagnostics } from "./error-diagnostics.ts"

import type { ViteHubOptions } from "./plugins.ts"

const configFiles = ["ts", "mts", "cts", "js", "mjs", "cjs", "json"].map(extension => `nitro.config.${extension}`)

export function hasNitroConfigFile(root: string): boolean {
  return configFiles.some(file => existsSync(join(root, file)))
}

async function readNitroConfigPreset(root: string): Promise<string | undefined> {
  const { loadOptions } = await import("nitro/builder")
  const options = await loadOptions({ dev: false, rootDir: root }, { dotenv: false })
  const preset = options._c12.layers?.find(layer => layer.configFile === "nitro.config")?.config?.preset
  return typeof preset === "string" ? preset : undefined
}

/**
 * Takes the host from the `preset` of `nitro.config.ts` when `host` is not set. When `host` is set and the preset
 * names another host, stops with `VITE_HUB_HOST_PRESET_CONFLICT`.
 */
export async function withNitroConfigHost(options: ViteHubOptions, root: string): Promise<ViteHubOptions> {
  const preset = await readNitroConfigPreset(root)
  const presetHost = hostFromNitroPreset(preset)
  if (!preset || !presetHost) return options
  if (options.host === undefined) return { ...options, host: presetHost }
  if (options.host !== presetHost) throw viteHubErrorDiagnostics.VITE_HUB_HOST_PRESET_CONFLICT({ host: options.host, preset })
  return options
}

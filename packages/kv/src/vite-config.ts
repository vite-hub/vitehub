import { normalizeKVOptions } from "./store-options.ts"
import { resolveHostPreset } from "@vite-hub/internal/hosting"

import type { KVResolutionInput } from "./store-options.ts"
import type { KVOptions, ResolvedKVModuleOptions } from "./types.ts"

export const KV_VITE_PLUGIN_NAME = "@vite-hub/kv/vite"
export const KV_VIRTUAL_CONFIG_ID = "#vitehub/kv/config"

export interface KVViteRuntimeConfig {
  hosting?: string
  kv: false | ResolvedKVModuleOptions
}

export function resolveKVViteConfig(
  kv: KVOptions | undefined,
  input: KVResolutionInput = {},
): KVViteRuntimeConfig {
  const env = input.env || process.env
  const hosting = resolveHostPreset({ env, hosting: input.hosting })
  const resolved = normalizeKVOptions(kv, { ...input, env, hosting })
  return { hosting, kv: resolved ?? false }
}

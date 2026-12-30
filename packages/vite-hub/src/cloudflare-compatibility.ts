import { isRecordOrFunction } from "@vite-hub/internal/object"

import { readProjectWranglerConfig } from "./cloudflare-custom-domain.ts"

export { applyCloudflareCompatibilityDate, type NitroCompatibilityDateOptions } from "./internal/cloudflare-compatibility-date.ts"

export function applyCloudflareNodeCompatOptOut(cloudflare: Record<string, unknown>, rootDir: string): void {
  if (cloudflare.nodeCompat === false) return
  const inline = isRecordOrFunction(cloudflare.wrangler) ? cloudflare.wrangler.compatibility_flags : undefined
  const project = readProjectWranglerConfig(rootDir)?.compatibility_flags
  if ([inline, project].some(flags => Array.isArray(flags) && flags.includes("no_nodejs_compat"))) cloudflare.nodeCompat = false
}

import { defaultCloudflareCompatibilityDate } from "@vite-hub/internal/build/cloudflare"
import { isRecordOrFunction } from "@vite-hub/internal/object"

import { readProjectWranglerConfig } from "./cloudflare-custom-domain.ts"

export interface NitroCompatibilityDateOptions {
  _c12?: { layers?: ReadonlyArray<{ config?: { compatibilityDate?: unknown } | null }> }
  _config?: { compatibilityDate?: unknown }
  compatibilityDate: Record<string, string>
}

export function applyCloudflareCompatibilityDate(options: NitroCompatibilityDateOptions): void {
  if (options._config?.compatibilityDate !== undefined
    || options._c12?.layers?.some(layer => layer.config?.compatibilityDate !== undefined)) return
  const value = process.env.NITRO_COMPATIBILITY_DATE || process.env.SERVER_COMPATIBILITY_DATE || process.env.COMPATIBILITY_DATE
  const date = value === "latest" ? new Date() : new Date(value ?? "")
  const cloudflare = process.env.COMPATIBILITY_DATE_CLOUDFLARE && options.compatibilityDate.cloudflare
  options.compatibilityDate = {
    default: Number.isNaN(date.getTime()) ? defaultCloudflareCompatibilityDate : date.toISOString().slice(0, 10),
    ...(cloudflare ? { cloudflare } : {}),
  }
}

export function applyCloudflareNodeCompatOptOut(cloudflare: Record<string, unknown>, rootDir: string): void {
  if (cloudflare.nodeCompat === false) return
  const inline = isRecordOrFunction(cloudflare.wrangler) ? cloudflare.wrangler.compatibility_flags : undefined
  const project = readProjectWranglerConfig(rootDir)?.compatibility_flags
  if ([inline, project].some(flags => Array.isArray(flags) && flags.includes("no_nodejs_compat"))) cloudflare.nodeCompat = false
}

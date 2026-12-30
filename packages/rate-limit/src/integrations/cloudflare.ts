import { encodeNameHex } from "@vite-hub/internal/integrations/hex"

const bindingPrefix = "RATE_LIMIT"
const maxBindingNameCache = 256
const bindingNames = new Map<string, string>()

export function getCloudflareRateLimitBindingName(name: string): string {
  const cached = bindingNames.get(name)
  if (cached !== undefined) return cached
  const encoded = encodeNameHex(name).toUpperCase()
  const bindingName = encoded ? `${bindingPrefix}_${encoded}` : bindingPrefix
  if (bindingNames.size >= maxBindingNameCache) {
    const oldest = bindingNames.keys().next().value
    if (oldest !== undefined) bindingNames.delete(oldest)
  }
  bindingNames.set(name, bindingName)
  return bindingName
}

/**
 * Cloudflare documents `period` as 10 or 60 seconds: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
 * With `cloudflare-binding`, a Rate Limit with another window counts in the Durable Object.
 */
export function isCloudflareRateLimitWindow(windowMs: number): boolean {
  return windowMs === 10_000 || windowMs === 60_000
}

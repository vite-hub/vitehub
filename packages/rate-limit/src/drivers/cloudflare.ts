import { toResultError } from "@vite-hub/runtime"

import type { RateLimitDriver } from "../types.ts"
import { rateLimitErrorDiagnostics } from "../error-diagnostics.ts"

export { getCloudflareRateLimitBindingName } from "../integrations/cloudflare.ts"

export interface CloudflareRateLimitBinding {
  limit(input: { key: string }): Promise<{ success: boolean }>
}

export interface CloudflareRateLimitDriverOptions {
  binding: CloudflareRateLimitBinding
}

function isBinding(value: unknown): value is CloudflareRateLimitBinding {
  return Boolean(value) && typeof value === "object" && typeof (value as CloudflareRateLimitBinding).limit === "function"
}

/**
 * Counts in a Workers Rate Limiting binding. The binding keeps its counters in each Worker isolate and allows calls past
 * the limit (https://github.com/cloudflare/developer-platform/issues/123), so it reports `process` scope.
 */
export function cloudflareRateLimitDriver(options: CloudflareRateLimitDriverOptions): RateLimitDriver {
  if (!isBinding(options?.binding)) {
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0004({ message: "[vitehub] cloudflareRateLimitDriver() requires a Cloudflare Rate Limit binding." })
  }
  return {
    capabilities: {
      enforcement: "best-effort",
      rejectedAttempts: "unknown",
      scope: "process",
      windows: [10_000, 60_000],
    },
    async consume(input) {
      let result
      try {
        result = await options.binding.limit({ key: input.key })
      }
      catch (cause) {
        return [toResultError(rateLimitErrorDiagnostics.RATE_LIMIT_R0005({ message: "[vitehub] Cloudflare Rate Limit binding failed.", cause })), undefined]
      }
      if (!result || typeof result.success !== "boolean") {
        throw rateLimitErrorDiagnostics.RATE_LIMIT_R0006({ message: "[vitehub] Cloudflare Rate Limit binding returned an invalid result." })
      }
      return [undefined, { allowed: result.success }]
    },
    name: "cloudflare",
  }
}

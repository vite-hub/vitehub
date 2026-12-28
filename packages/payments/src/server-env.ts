import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

import { paymentsErrors } from "./errors.ts"

/** One server variable: Node's `process.env`, the Cloudflare bindings, and the values of `setEnv()` in app tests. */
export function readServerEnv(name: string): string | undefined {
  const env: Record<string, unknown> = { ...(typeof process === "object" && process?.env ? process.env : {}), ...getActiveCloudflareEnv(), ...getViteHubTestMode()?.env }
  const value = env[name]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

export function requiredEnv(variable: string): string {
  const value = readServerEnv(variable)
  if (!value) throw paymentsErrors.PAYMENTS_NOT_CONFIGURED({ variable })
  return value
}

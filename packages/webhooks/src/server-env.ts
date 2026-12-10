import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { getViteHubTestMode } from "@vite-hub/runtime/internal/test-mode"

/** The server variables: Node's `process.env`, the Cloudflare bindings, and the values of `setEnv()` in app tests. */
export function serverEnv(): Record<string, unknown> {
  return { ...(typeof process === "object" && process?.env ? process.env : {}), ...getActiveCloudflareEnv(), ...getViteHubTestMode()?.env }
}

export function readTrimmedString(env: Record<string, unknown>, name: string): string | undefined {
  const value = env[name]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

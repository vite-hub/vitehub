/**
 * Owns runtime environment lookup for Console server routes across Cloudflare Workers, Node, Vercel, and tests.
 * Invariants:
 * - Reads active Cloudflare Worker bindings first when present, then falls back to the host process environment.
 * - Returns string values only; non-string bindings such as D1 or KV namespaces are ignored.
 * Does not cache secrets across requests or log environment values.
 */
import { getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env-lookup"

function cloudflareStringEnv(request?: Pick<Request, "url">): Record<string, string | undefined> {
  const bindings = getCloudflareEnv(request ? { req: request } : undefined)
  if (!bindings) return {}
  const values: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(bindings)) {
    if (typeof value === "string") values[key] = value
  }
  return values
}

/** Reads one runtime environment variable from Cloudflare Worker bindings or the host process environment. */
export function readConsoleRuntimeEnv(name: string, request?: Pick<Request, "url">): string | undefined {
  const cloudflareValue = getCloudflareEnv(request ? { req: request } : undefined)?.[name]
  if (typeof cloudflareValue === "string") return cloudflareValue
  return globalThis.process?.env?.[name]
}

/** Returns a string-valued snapshot of the active runtime environment, with Cloudflare bindings overriding process env. */
export function consoleRuntimeEnv(request?: Pick<Request, "url">): Record<string, string | undefined> {
  return {
    ...globalThis.process?.env,
    ...cloudflareStringEnv(request),
  }
}

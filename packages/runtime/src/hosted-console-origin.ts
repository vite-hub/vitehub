import { getCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env-lookup"

import { runtimeErrorDiagnostics } from "./error-diagnostics.ts"

declare const __VITEHUB_CONSOLE_URL__: string | undefined

/** The origin of the hosted Console. */
export const hostedConsoleOrigin = "https://console.vitehub.dev"

const consoleUrlEnv = "VITEHUB_CONSOLE_URL"
const loopbackConsoleHosts = new Set(["localhost", "127.0.0.1", "[::1]"])

/** The origin of a Console URL, or `undefined` when it is not an `https:` origin or a loopback `http:` origin. */
export function parseConsoleOrigin(value: unknown): string | undefined {
  if (typeof value !== "string" || !URL.canParse(value)) return undefined
  const url = new URL(value)
  const secure = url.protocol === "https:" || (url.protocol === "http:" && loopbackConsoleHosts.has(url.hostname))
  if (!secure || url.username || url.password || url.pathname !== "/" || url.search || url.hash || value.includes("@")) return undefined
  return url.origin
}

function runtimeConsoleOrigin(): string | undefined {
  const cloudflareValue = getCloudflareEnv(undefined)?.[consoleUrlEnv]
  const value = typeof cloudflareValue === "string" ? cloudflareValue : globalThis.process?.env?.[consoleUrlEnv]
  if (value === undefined) return undefined
  const origin = parseConsoleOrigin(value.trim())
  if (!origin) throw runtimeErrorDiagnostics.RUNTIME_CONSOLE_URL_INVALID()
  return origin
}

/**
 * The origin of the ViteHub Console that opens this app: `vitehub({ console: { url } })` of a self-hosted Console, else
 * `VITEHUB_CONSOLE_URL` on the server, else the hosted Console.
 */
export function configuredConsoleOrigin(): string {
  if (typeof __VITEHUB_CONSOLE_URL__ === "string") return __VITEHUB_CONSOLE_URL__
  return runtimeConsoleOrigin() ?? hostedConsoleOrigin
}

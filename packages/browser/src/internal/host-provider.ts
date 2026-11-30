import availability from "#vitehub/browser/availability"
import runtimeConfig from "#vitehub/browser/runtime"

export const browserCdpUrlVariable = "BROWSER_CDP_URL"
export const browserExecutablePathVariable = "BROWSER_EXECUTABLE_PATH"

export type HostBrowserProvider =
  | { kind: "cloudflare" }
  | { kind: "cdp", endpoint: string }
  | { kind: "local", executablePath: string }

function workerEnv(): Record<string, unknown> | undefined {
  // SAFETY: Nitro's Cloudflare entry sets the Worker env on this global for each request; values stay unknown.
  return (globalThis as { __env__?: Record<string, unknown> }).__env__
}

export function isCloudflareBrowserHost(): boolean {
  return runtimeConfig.host === "cloudflare" || globalThis.navigator?.userAgent === "Cloudflare-Workers"
}

function hostVariable(name: string): string | undefined {
  const value = globalThis.process?.env?.[name] ?? workerEnv()?.[name]
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

/**
 * The Browser provider that this server can use now: the Cloudflare Browser binding, then the remote Chromium of
 * `BROWSER_CDP_URL`, then the local Chromium of `BROWSER_EXECUTABLE_PATH`. Workers can use only the binding.
 */
export function selectBrowserProvider(): HostBrowserProvider | undefined {
  if (!availability.available || runtimeConfig.driver !== "cloudflare") return
  const env = workerEnv() ?? runtimeConfig.getWorkerEnv?.()
  if (env && Object.hasOwn(env, runtimeConfig.binding) && env[runtimeConfig.binding]) return { kind: "cloudflare" }
  if (isCloudflareBrowserHost()) return
  const endpoint = hostVariable(browserCdpUrlVariable)
  if (endpoint) return { kind: "cdp", endpoint }
  const executablePath = hostVariable(browserExecutablePathVariable)
  if (executablePath) return { kind: "local", executablePath }
}

/** Says why no provider is set, for `BROWSER_UNAVAILABLE`. */
export function missingProvider(): { host?: string, reason: string, fix: string } {
  const host = runtimeConfig.host
  if (isCloudflareBrowserHost()) {
    return {
      host,
      reason: `This runtime has no Browser Run binding named ${JSON.stringify(runtimeConfig.binding)}.`,
      fix: "Run the built Worker with `wrangler dev` or deploy it, and check that the Wrangler config has the `browser` binding that `vitehub()` writes. `vite dev` on Node.js has no binding.",
    }
  }
  return {
    host,
    reason: `The ${host ? `${host} host` : "server"} has no Browser provider, and neither \`${browserCdpUrlVariable}\` nor \`${browserExecutablePathVariable}\` is set.`,
    fix: `Set \`${browserCdpUrlVariable}\` to the WebSocket URL of a remote Chromium, such as a hosted browser service, or set \`${browserExecutablePathVariable}\` to an installed Chromium on a Node or Docker host. To use Cloudflare Browser Run, build with \`host: "cloudflare"\`.`,
  }
}

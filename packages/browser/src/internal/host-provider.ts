import runtimeConfig from "#vitehub/browser/runtime"

export const browserCdpUrlVariable = "BROWSER_CDP_URL"
export const browserExecutablePathVariable = "BROWSER_EXECUTABLE_PATH"
export const browserCdpEgressVariable = "BROWSER_CDP_EGRESS"

function workerEnv(): Record<string, unknown> | undefined {
  // SAFETY: Nitro's Cloudflare entry sets the Worker env on this global for each request; values stay unknown.
  return (globalThis as { __env__?: Record<string, unknown> }).__env__
}

export function isCloudflareBrowserHost(): boolean {
  return runtimeConfig.host === "cloudflare" || globalThis.navigator?.userAgent === "Cloudflare-Workers"
}

export function hasBrowserRunBinding(): boolean {
  const { binding, getWorkerEnv } = runtimeConfig
  const hasBinding = (env: Record<string, unknown> | undefined) => Boolean(env && Object.hasOwn(env, binding) && env[binding])
  return hasBinding(workerEnv()) || hasBinding(getWorkerEnv?.())
}

/** The driver that runs sessions: `BROWSER_CDP_URL` replaces the local driver with remote CDP. */
export function activeBrowserDriver(): string | undefined {
  const driver = runtimeConfig.driver
  if (driver === "local" && globalThis.process?.env?.[browserCdpUrlVariable]?.trim()) return "cdp"
  return driver
}

/** True when `BROWSER_CDP_EGRESS=vitehub-sidecar` says that the remote Chromium is a ViteHub Browser sidecar. */
export function usesBrowserSidecar(): boolean {
  return globalThis.process?.env?.[browserCdpEgressVariable]?.trim() === "vitehub-sidecar"
}

/** Says why no provider is set, for `BROWSER_UNAVAILABLE`. */
export function missingProvider(): { host?: string, reason: string, fix: string } {
  const host = runtimeConfig.host
  if (runtimeConfig.driver === "cloudflare") {
    return {
      host,
      reason: `This runtime has no Browser Run binding named ${JSON.stringify(runtimeConfig.binding)}.`,
      fix: "Run the built Worker with `wrangler dev` or deploy it, and check that the Wrangler config has the `browser` binding that `vitehub()` writes. `vite dev` on Node.js has no binding.",
    }
  }
  if (runtimeConfig.driver === "cdp") {
    return {
      host,
      reason: `The cdp driver connects to a remote Chromium, and \`${browserCdpUrlVariable}\` is not set.`,
      fix: `Set \`${browserCdpUrlVariable}\` to the WebSocket URL of a remote Chromium, such as a hosted browser service.`,
    }
  }
  return {
    host,
    reason: `The ${host ? `${host} host` : "server"} has no Browser provider, and neither \`${browserCdpUrlVariable}\` nor \`${browserExecutablePathVariable}\` is set.`,
    fix: `Set \`${browserCdpUrlVariable}\` to the WebSocket URL of a remote Chromium, such as a hosted browser service, or set \`${browserExecutablePathVariable}\` to an installed Chromium on a Node or Docker host. To use Cloudflare Browser Run, build with \`host: "cloudflare"\`.`,
  }
}

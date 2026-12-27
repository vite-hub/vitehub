import { isConsoleDevelopmentBuild } from "./development.ts"

import type { ConsoleAccessMode } from "./access.ts"

/**
 * Whether a development Console without sign-in may serve this request. `vite dev` with no sign-in (the `local` or
 * `open` access) trusts anyone who can reach it, so it serves only this machine: a tunnel or a LAN address with a
 * forwarded Host would give the whole app to a stranger. Production builds and other access modes always pass.
 */
export async function isConsoleLoopbackRequest(request: Request, context: { access: ConsoleAccessMode, remoteAddress?: string }): Promise<boolean> {
  if (!isConsoleDevelopmentBuild()) return true
  const devPeer = await loadDevPeer()
  if (!devPeer) return true
  devPeer.readViteHubDevPeerKey()
  if (context.access !== "local" && context.access !== "open") return true
  const hostHeader = request.headers.get("host") ?? new URL(request.url).host
  const forwarded = request.headers.get("x-forwarded-host")
  if (!devPeer.isViteHubLoopbackHost(hostHeader) || (forwarded && !devPeer.isViteHubLoopbackHost(forwarded))) return false
  return devPeer.isViteHubLoopbackPeer(request, context.remoteAddress)
}

function loadDevPeer(): Promise<typeof import("@vite-hub/internal/dev-peer") | undefined> {
  return import.meta.viteHubConsoleDevelopment === false ? Promise.resolve(undefined) : import("@vite-hub/internal/dev-peer")
}

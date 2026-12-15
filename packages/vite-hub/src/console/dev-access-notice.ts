import { consolePublicKeyPrefix, readConsolePublicKeys } from "@vite-hub/internal/console-signature"
import { isViteHubLoopbackAddress, isViteHubLoopbackHost } from "@vite-hub/internal/dev-peer"

import type { ConsoleAccessMode } from "./runtime/server/access.ts"

const guide = "https://vitehub.dev/docs/console/development#share-a-development-server"

function acceptsUnsignedCalls(mode: ConsoleAccessMode, env: Readonly<Record<string, unknown>>): boolean {
  if (mode !== "token") return true
  const keys = readConsolePublicKeys(env)
  return !(keys instanceof Map) && keys.code === "CONSOLE_KEY_NOT_CONFIGURED"
}

export function consoleDevLink(mode: ConsoleAccessMode | undefined, base: string | undefined, env: Readonly<Record<string, unknown>> = process.env): string | undefined {
  if (!mode || !base || !acceptsUnsignedCalls(mode, env)) return
  const url = new URL(base)
  if (!isViteHubLoopbackHost(url.host)) return
  url.pathname = url.pathname.replace(/\/?$/, "/_vitehub/console/")
  return `[vitehub] Console  ${url.href}`
}

/**
 * The startup warning of a development server that takes Console calls without a signature and listens beyond loopback,
 * such as with `--host`: `local` or `open` access, or `console: true` (`token`) while `env` has no
 * `VITEHUB_CONSOLE_KEY_<NAME>`. The Console endpoint refuses other machines, but a tunnel or a proxy on this machine
 * connects from it, so the warning says that sharing the dev server needs signed calls. A server on loopback only, as a
 * plain `vite dev`, gets no line: the Console endpoint answers only this machine there.
 * Returns `undefined` for signed calls, for loopback, and for a server that listens on no TCP address.
 */
export function consoleDevAccessNotice(mode: ConsoleAccessMode | undefined, address: { address: string, port?: number } | string | null | undefined, env: Readonly<Record<string, unknown>> = process.env): string | undefined {
  if (!mode || !address || typeof address === "string" || isViteHubLoopbackAddress(address.address)) return
  if (!acceptsUnsignedCalls(mode, env)) return
  const key = `${consolePublicKeyPrefix}<NAME> variable`
  const fix = mode === "token" ? `Set a ${key}` : mode === "open" ? `Remove console.auth and set a ${key}` : `Set console: true and a ${key}`
  return `[vitehub] The dev server listens on ${address.address}, and the Console endpoint takes calls without a signature. It refuses other machines, but a tunnel or a proxy on this machine can reach it. ${fix} before you share this dev server: ${guide}`
}

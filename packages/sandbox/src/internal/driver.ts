import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { defineDriverCapabilities } from "@vite-hub/runtime/capabilities"

import {
  cloudflareCapabilities,
  containerCapabilities,
  crabboxCapabilities,
  trustedHostCapabilities,
  vercelCapabilities,
} from "../capabilities.ts"
import { sandboxErrors } from "../errors.ts"
import { defaultContainerImage } from "./container.ts"
import { getSandboxDriver } from "./state.ts"

import type { SandboxCapabilities } from "../capabilities.ts"
import type { CloudflareDurableObjectNamespace } from "../cloudflare.ts"
import type { SandboxRuntimeDefinition } from "../index.ts"
import type { SandboxDriver, SandboxDriverName } from "../use-sandbox.ts"

/**
 * The contract of a Sandbox driver: its name, what it can do, and the runtime that opens its sessions.
 * `useSandbox()` reads only this, so each driver behaves the same behind the handle.
 */
export interface SandboxRuntimeDriver {
  readonly name: string
  readonly capabilities: SandboxCapabilities
  /** The runtime that opens sessions. It reads host bindings, such as the Cloudflare namespace, when it runs. */
  runtime: () => SandboxRuntimeDefinition
}

const builtInCapabilities: Readonly<Record<SandboxDriverName, SandboxCapabilities>> = {
  "cloudflare": cloudflareCapabilities,
  "container": containerCapabilities,
  "crabbox": crabboxCapabilities,
  "trusted-host": trustedHostCapabilities,
  "vercel": vercelCapabilities,
}

function undeclaredCapabilities(name: string): SandboxCapabilities {
  const missing = `The custom driver "${name}" does not declare it.`
  return defineDriverCapabilities(name, {
    execStdin: true,
    spawn: true,
    ports: true,
    rename: true,
    hostCwd: true,
    homeState: true,
    networkPolicy: false,
    credentials: false,
  }, { networkPolicy: missing, credentials: missing })
}

function isNamespace(value: unknown): value is CloudflareDurableObjectNamespace {
  return typeof value === "object" && value !== null && typeof Reflect.get(value, "get") === "function" && typeof Reflect.get(value, "idFromName") === "function"
}

function hostNamespace(): unknown {
  return Reflect.get(Object(getActiveCloudflareEnv()), "SANDBOX")
}

function detectDriver(): SandboxDriver | undefined {
  if (isNamespace(hostNamespace())) return "cloudflare"
  if (typeof process !== "undefined" && process.env.VERCEL) return "vercel"
  return undefined
}

function runtimeOf(driver: SandboxDriver): SandboxRuntimeDefinition {
  if (driver === "container") return { kind: "container", image: defaultContainerImage }
  if (driver !== "cloudflare") return driver
  const namespace = hostNamespace()
  if (!isNamespace(namespace)) throw sandboxErrors.SANDBOX_DRIVER_MISSING()
  return { kind: "cloudflare", namespace }
}

/** The driver of `useSandbox()`: `driver`, else the one of `vitehub({ sandbox: { driver } })`, else the Sandbox of the host. */
export function resolveSandboxDriver(driver: SandboxDriver | undefined): SandboxRuntimeDriver {
  const selected = driver ?? getSandboxDriver() ?? detectDriver()
  if (selected === undefined) throw sandboxErrors.SANDBOX_DRIVER_MISSING()
  if (typeof selected === "object" && !("kind" in selected)) {
    return { name: selected.name, capabilities: selected.capabilities ?? undeclaredCapabilities(selected.name), runtime: () => selected }
  }
  const name = typeof selected === "string" ? selected : selected.kind
  return { name, capabilities: builtInCapabilities[name], runtime: () => runtimeOf(selected) }
}

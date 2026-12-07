import { getActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { defineDriverCapabilities, unsupportedOperation } from "@vite-hub/runtime/capabilities"

import {
  cloudflareCapabilities,
  containerCapabilities,
  crabboxCapabilities,
  trustedHostCapabilities,
  vercelCapabilities,
} from "../capabilities.ts"
import { sandboxErrors } from "../errors.ts"
import { defaultContainerImage } from "./container.ts"
import { sandboxSettingNames } from "./network-policy.ts"
import { getSandboxDriver } from "./state.ts"

import type { SandboxCapabilities } from "../capabilities.ts"
import type { CloudflareDurableObjectNamespace } from "../cloudflare.ts"
import type { SandboxSettings } from "./network-policy.ts"
import type { SandboxRuntime, SandboxRuntimeDefinition } from "../index.ts"
import type { SandboxDriver, SandboxDriverName } from "../use-sandbox.ts"

/**
 * The contract of a Sandbox driver: its name, what it can do, and the runtime that opens its sessions.
 * `useSandbox()` reads only this, so each driver behaves the same behind the handle.
 */
export interface SandboxRuntimeDriver {
  readonly name: string
  readonly capabilities: SandboxCapabilities
  /**
   * The runtime that opens sessions, with the shared `settings` and the `snapshot` id to start from. It reads host
   * bindings, such as the Cloudflare namespace, when it runs.
   */
  runtime: (settings?: SandboxSettings, snapshot?: string) => SandboxRuntimeDefinition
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
    resources: false,
    networkPolicy: false,
    credentials: false,
    fetch: true,
    status: true,
    extend: false,
    networkPolicyUpdate: false,
    pty: false,
    resume: false,
    snapshot: false,
  }, { resources: missing, networkPolicy: missing, credentials: missing, extend: missing, networkPolicyUpdate: missing, pty: missing, resume: missing, snapshot: missing })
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

function runtimeOf(driver: Exclude<SandboxDriver, SandboxRuntime>, settings: SandboxSettings, snapshot: string | undefined): SandboxRuntimeDefinition {
  const source = snapshot === undefined ? {} : { source: { snapshotId: snapshot, type: "snapshot" as const } }
  if (driver === "container") return { kind: "container", image: defaultContainerImage, ...settings }
  if (driver === "vercel") return { kind: "vercel", ...settings, ...source }
  if (driver === "cloudflare") {
    const namespace = hostNamespace()
    if (!isNamespace(namespace)) throw sandboxErrors.SANDBOX_DRIVER_MISSING()
    return { kind: "cloudflare", namespace, ...settings.networkPolicy === undefined ? {} : { networkPolicy: settings.networkPolicy } }
  }
  if (typeof driver === "string") return driver
  if (driver.kind === "vercel") return { ...driver, ...settings, ...source }
  if (driver.kind === "container") return { ...driver, ...settings }
  if (driver.kind === "cloudflare") return { ...driver, ...settings.networkPolicy === undefined ? {} : { networkPolicy: settings.networkPolicy } }
  return driver
}

function customRuntime(runtime: SandboxRuntime, capabilities: SandboxCapabilities, settings: SandboxSettings = {}, snapshot?: string): SandboxRuntime {
  if (snapshot !== undefined) throw unsupportedOperation("SANDBOX", capabilities, "snapshot", `The custom Sandbox runtime "${runtime.name}" takes a snapshot in its own options, not in useSandbox().`)
  const named = sandboxSettingNames.filter(name => settings[name] !== undefined)
  if (named.length) throw unsupportedOperation("SANDBOX", capabilities, named[0] === "cpu" || named[0] === "memory" ? "resources" : named[0], `The custom Sandbox runtime "${runtime.name}" takes ${named.join(", ")} in its own options, not in useSandbox().`)
  return runtime
}

/** The driver of `useSandbox()`: `driver`, else the one of `vitehub({ sandbox: { driver } })`, else the Sandbox of the host. */
export function resolveSandboxDriver(driver: SandboxDriver | undefined): SandboxRuntimeDriver {
  const selected = driver ?? getSandboxDriver() ?? detectDriver()
  if (selected === undefined) throw sandboxErrors.SANDBOX_DRIVER_MISSING()
  if (typeof selected === "object" && !("kind" in selected)) {
    const capabilities = selected.capabilities ?? undeclaredCapabilities(selected.name)
    return { name: selected.name, capabilities, runtime: (settings, snapshot) => customRuntime(selected, capabilities, settings, snapshot) }
  }
  const name = typeof selected === "string" ? selected : selected.kind
  return { name, capabilities: builtInCapabilities[name], runtime: (settings = {}, snapshot) => runtimeOf(selected, settings, snapshot) }
}

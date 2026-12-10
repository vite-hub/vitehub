import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"

import { cloudflareRateLimitCapabilities, durableObjectRateLimitCapabilities, kvRateLimitCapabilities, memoryRateLimitCapabilities } from "../capabilities.ts"
import { cloudflareRateLimitDriver } from "../drivers/cloudflare.ts"
import { durableObjectRateLimitDriver } from "../drivers/durable-object.ts"
import { kvRateLimitDriver } from "../drivers/kv.ts"
import { memoryRateLimitDriver } from "../drivers/memory.ts"
import { createRateLimiter } from "../limiter.ts"
import { usesCloudflareBinding } from "./cloudflare-bindings.ts"

import type { RateLimitCapabilities } from "../capabilities.ts"
import type { RateLimitDeclaration, RateLimitDriverCapabilities } from "../types.ts"

const rateLimitManifestPath = ".vitehub/rate-limit/manifest.json"

export type RateLimitManifestDriver = "cloudflare-binding" | "durable-object" | "kv" | "memory"

export interface RateLimitManifestEntry {
  name: string
  driver: RateLimitManifestDriver
  enforcement: RateLimitDriverCapabilities["enforcement"]
  rejectedAttempts: RateLimitDriverCapabilities["rejectedAttempts"]
  scope: RateLimitDriverCapabilities["scope"]
  windows?: readonly number[]
  capabilities: RateLimitCapabilities
}

interface RateLimitManifest {
  schemaVersion: 4
  rateLimits: RateLimitManifestEntry[]
}

const unusedResult = async (): Promise<[error: undefined, data: undefined]> => [undefined, undefined]

const flagNames = ["cost", "exactCost", "fixed-window", "peek", "refund", "reset", "sliding-window", "token-bucket"] as const

function capabilityFlags(driver: RateLimitManifestDriver): RateLimitCapabilities {
  const capabilities = driver === "cloudflare-binding"
    ? cloudflareRateLimitCapabilities
    : driver === "durable-object"
      ? durableObjectRateLimitCapabilities
      : driver === "kv" ? kvRateLimitCapabilities : memoryRateLimitCapabilities
  return { ...capabilities }
}

function resolveDriverFacts(driver: RateLimitManifestDriver): RateLimitDriverCapabilities {
  const instance = driver === "cloudflare-binding"
    ? cloudflareRateLimitDriver({ binding: { limit: async () => ({ success: true }) } })
    : driver === "durable-object"
      ? durableObjectRateLimitDriver({ binding: { get: id => id, idFromName: () => undefined } })
      : driver === "kv"
        ? kvRateLimitDriver({ storage: { delete: unusedResult, get: unusedResult, increment: async () => [undefined, 0] } })
        : memoryRateLimitDriver()
  const { enforcement, rejectedAttempts, scope, windows } = createRateLimiter({ driver: instance, limit: 1, window: "1m" }).capabilities
  return windows ? { enforcement, rejectedAttempts, scope, windows } : { enforcement, rejectedAttempts, scope }
}

export function createRateLimitManifest(
  declarations: RateLimitDeclaration[],
  driver: RateLimitManifestDriver,
): RateLimitManifest {
  return {
    schemaVersion: 4,
    rateLimits: [...declarations]
      .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
      .map((definition) => {
        const counter = driver === "cloudflare-binding" && !usesCloudflareBinding(definition) ? "durable-object" : driver
        return { name: definition.name, driver: counter, ...resolveDriverFacts(counter), capabilities: capabilityFlags(counter) }
      }),
  }
}

/** The manifest of the last build or dev server, or `undefined` before the first one. */
export function readRateLimitManifest(rootDir: string): RateLimitManifest | undefined {
  try {
    const manifest: unknown = JSON.parse(readFileSync(resolve(rootDir, rateLimitManifestPath), "utf8"))
    return isRateLimitManifest(manifest) ? manifest : undefined
  }
  catch {
    return
  }
}

function isRateLimitManifest(value: unknown): value is RateLimitManifest {
  return typeof value === "object" && value !== null
    && "schemaVersion" in value && value.schemaVersion === 4
    && "rateLimits" in value && Array.isArray(value.rateLimits) && value.rateLimits.every(isRateLimitManifestEntry)
}

function isRateLimitManifestEntry(value: unknown): boolean {
  if (typeof value !== "object" || !value || !("name" in value) || typeof value.name !== "string"
    || !("driver" in value) || (value.driver !== "cloudflare-binding" && value.driver !== "durable-object" && value.driver !== "kv" && value.driver !== "memory")
    || !("capabilities" in value)) return false
  const { capabilities } = value
  return typeof capabilities === "object" && capabilities !== null
    && flagNames.every(name => typeof Reflect.get(capabilities, name) === "boolean")
    && "scope" in value && (value.scope === "global" || value.scope === "location" || value.scope === "process")
    && "enforcement" in value && (value.enforcement === "strict" || value.enforcement === "best-effort")
    && "rejectedAttempts" in value && (value.rejectedAttempts === "counted" || value.rejectedAttempts === "not-counted" || value.rejectedAttempts === "unknown")
    && (!("windows" in value) || (Array.isArray(value.windows) && value.windows.every(window => typeof window === "number")))
}

export async function writeRateLimitManifest(
  rootDir: string,
  declarations: RateLimitDeclaration[],
  driver: RateLimitManifestDriver,
): Promise<void> {
  const manifest = createRateLimitManifest(declarations, driver)
  await writeFileIfChanged(resolve(rootDir, rateLimitManifestPath), `${JSON.stringify(manifest, null, 2)}\n`)
}

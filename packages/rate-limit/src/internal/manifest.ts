import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"

import { cloudflareRateLimitDriver } from "../drivers/cloudflare.ts"
import { durableObjectRateLimitDriver } from "../drivers/durable-object.ts"
import { kvRateLimitDriver } from "../drivers/kv.ts"
import { memoryRateLimitDriver } from "../drivers/memory.ts"
import { createRateLimiter } from "../limiter.ts"
import { usesCloudflareBinding } from "./cloudflare-bindings.ts"

import type { RateLimitDeclaration, RateLimitDriverCapabilities } from "../types.ts"

const rateLimitManifestPath = ".vitehub/rate-limit/manifest.json"

type RateLimitManifestProvider = "cloudflare-binding" | "durable-object" | "kv" | "memory"

export interface RateLimitManifestEntry {
  name: string
  provider: RateLimitManifestProvider
  capabilities: RateLimitDriverCapabilities
}

interface RateLimitManifest {
  schemaVersion: 3
  rateLimits: RateLimitManifestEntry[]
}

const unusedResult = async (): Promise<[error: undefined, data: undefined]> => [undefined, undefined]

function resolveProviderCapabilities(provider: RateLimitManifestProvider): RateLimitDriverCapabilities {
  const driver = provider === "cloudflare-binding"
    ? cloudflareRateLimitDriver({ binding: { limit: async () => ({ success: true }) } })
    : provider === "durable-object"
      ? durableObjectRateLimitDriver({ binding: { get: () => { throw new Error("unused") }, idFromName: () => undefined } })
      : provider === "kv"
        ? kvRateLimitDriver({ storage: { delete: unusedResult, get: unusedResult, increment: async () => [undefined, 0] } })
        : memoryRateLimitDriver()
  return createRateLimiter({ driver, limit: 1, window: "1m" }).capabilities
}

function createRateLimitManifest(
  declarations: RateLimitDeclaration[],
  provider: RateLimitManifestProvider,
): RateLimitManifest {
  return {
    schemaVersion: 3,
    rateLimits: [...declarations]
      .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
      .map((definition) => {
        const counter = provider === "cloudflare-binding" && !usesCloudflareBinding(definition) ? "durable-object" : provider
        return { name: definition.name, provider: counter, capabilities: resolveProviderCapabilities(counter) }
      }),
  }
}

/** The manifest of the last build or dev server, or `undefined` before the first one. */
export function readRateLimitManifest(rootDir: string): RateLimitManifest | undefined {
  let text: string
  try {
    text = readFileSync(resolve(rootDir, rateLimitManifestPath), "utf8")
  }
  catch {
    return
  }
  const manifest: unknown = JSON.parse(text)
  return isRateLimitManifest(manifest) ? manifest : undefined
}

function isRateLimitManifest(value: unknown): value is RateLimitManifest {
  return typeof value === "object" && value !== null
    && "schemaVersion" in value && value.schemaVersion === 3
    && "rateLimits" in value && Array.isArray(value.rateLimits)
}

export async function writeRateLimitManifest(
  rootDir: string,
  declarations: RateLimitDeclaration[],
  provider: RateLimitManifestProvider,
): Promise<void> {
  const manifest = createRateLimitManifest(declarations, provider)
  await writeFileIfChanged(resolve(rootDir, rateLimitManifestPath), `${JSON.stringify(manifest, null, 2)}\n`)
}

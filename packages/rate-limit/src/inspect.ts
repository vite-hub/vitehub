import { relativeDefinitionFile } from "@vite-hub/internal/inspect"

import { discoverRateLimitDeclarations } from "./discovery.ts"
import { createRateLimitManifest, readRateLimitManifest } from "./internal/manifest.ts"

import type { ViteHubConsoleSectionContribution } from "@vite-hub/internal/console"
import type { ViteHubDefinitionSummary } from "@vite-hub/internal/inspect"
import type { RateLimitManifestEntry, RateLimitManifestProvider } from "./internal/manifest.ts"
import type { RateLimitDeclaration } from "./types.ts"

export interface RateLimitInspectionOptions {
  counterDriver?: RateLimitManifestProvider | false
  projectRoot: string
  rootDir: string
  scanDirs?: string[]
}

const counterScopes = new Map<string, string>([
  ["global", "one counter that every instance shares"],
  ["location", "one counter in each location"],
  ["process", "one counter in each server process or Worker isolate"],
])

function counterGuarantee(entry: RateLimitManifestEntry): string {
  if (entry.provider === "cloudflare-binding") return "cloudflare-binding, best-effort, local checks with counts shared asynchronously within each location"
  return `${entry.provider}, ${entry.capabilities.enforcement}, ${counterScopes.get(entry.capabilities.scope) ?? entry.capabilities.scope}`
}

function summarizeRateLimitDeclaration(projectRoot: string, declaration: RateLimitDeclaration, counter: RateLimitManifestEntry | undefined): ViteHubDefinitionSummary {
  return {
    fields: [
      { label: "Limit", value: String(declaration.policy.limit) },
      { label: "Window", value: declaration.policy.window },
      { label: "Enforcement", value: declaration.policy.enforcement === "strict" ? "Strict" : "Best effort" },
      ...(counter ? [{ label: "Counter", value: counterGuarantee(counter) }] : []),
      { label: "Provider failure", value: declaration.policy.failure === "allow" ? "Allow" : "Deny" },
      { label: "Source location", value: `${declaration.source.line}:${declaration.source.column}` },
    ],
    file: relativeDefinitionFile(projectRoot, declaration.source.file),
    name: declaration.name,
    source: declaration.guard.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`),
  }
}

/**
 * Lists `requireRateLimit()` declarations as serializable inspection summaries. After a build or dev server writes the
 * Rate Limit manifest, each summary also shows the counter store and its guarantee.
 */
export function inspectRateLimitDefinitions(options: RateLimitInspectionOptions): ViteHubDefinitionSummary[] {
  const declarations = discoverRateLimitDeclarations({ rootDir: options.rootDir, scanDirs: options.scanDirs })
  const manifest = options.counterDriver
    ? createRateLimitManifest(declarations, options.counterDriver)
    : options.counterDriver === undefined ? readRateLimitManifest(options.rootDir) : undefined
  const counters = new Map(manifest?.rateLimits.map(entry => [entry.name, entry]))
  return declarations
    .map(declaration => summarizeRateLimitDeclaration(options.projectRoot, declaration, counters.get(declaration.name)))
}

/** Console section that lists discovered Rate Limit Definitions. `vitehub inspect definitions` reads the same data. */
export const rateLimitConsoleSection: ViteHubConsoleSectionContribution<RateLimitInspectionOptions> = {
  description: "Inspect discovered Rate Limit policies and their source locations.",
  icon: "i-vitehub-rate-limit",
  id: "rate-limits",
  label: "Rate limits",
  read: inspectRateLimitDefinitions,
  view: {
    kind: "definition-catalog",
    notice: "The page lists the policies. Enter a key to read its live counter or to reset it. Counters depend on the provider: the durable-object counter on Cloudflare is one exact counter that every Worker isolate shares, a cloudflare-binding counter checks a local cached count, shares updates asynchronously within each location, and cannot be read or reset, a memory counter exists only in this server process, and a kv counter is one atomic counter that every process and isolate that uses the KV store shares.",
  },
}

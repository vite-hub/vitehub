import { featureHosts, featureIds, features } from "@vite-hub/internal/features"

import { readSetupArgs, setupExitCodes, table, writeSetupError, writeSetupJson } from "./envelope.ts"

import type { ViteHubCliCommand, ViteHubCliContext } from "@vite-hub/internal/cli"
import type { FeatureDefinition, FeatureHost, HostSupport } from "@vite-hub/internal/features"

export interface SetupCatalog {
  schemaVersion: 1
  hosts: readonly FeatureHost[]
  features: readonly FeatureDefinition[]
}

/** Every feature of `vitehub({...})` and how each host supports it. Needs no project. */
export function setupCatalog(): SetupCatalog {
  return { features: featureIds.map(id => features[id]), hosts: featureHosts, schemaVersion: 1 }
}

function supportLabel(support: HostSupport | { level: "unknown", detail: string }): string {
  if (support.level === "unknown") return "unknown"
  if (support.level === "unsupported") return "-"
  return support.level === "explicit" ? `${support.display} (set ${support.option})` : support.display
}

export const catalogCommand: ViteHubCliCommand = {
  description: "List every ViteHub feature and how each host supports it. Needs no project.",
  name: "catalog",
  run: async (args: string[], context: ViteHubCliContext) => {
    const json = args.includes("--json")
    try {
      const parsed = readSetupArgs(args, catalogCommand.usage)
      if (parsed.help) {
        context.stdout.write(`Usage: ${catalogCommand.usage}\n\n${catalogCommand.description}\n`)
        return setupExitCodes.done
      }
      const catalog = setupCatalog()
      if (parsed.json) {
        writeSetupJson(context, catalog)
        return setupExitCodes.done
      }
      context.stdout.write(`${table([
        ["feature", ...catalog.hosts],
        ...catalog.features.map(feature => [feature.id, ...catalog.hosts.map(host => supportLabel(feature.hosts[host]))]),
      ])}\n\n"-" is unsupported. Run \`vitehub catalog --json\` for packages, docs, and details.\n`)
      return setupExitCodes.done
    }
    catch (error: unknown) {
      return writeSetupError(context, json, error)
    }
  },
  usage: "vitehub catalog [--json]",
}

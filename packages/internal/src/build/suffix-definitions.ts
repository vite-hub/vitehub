/**
 * Suffix Definition sources for JavaScript and TypeScript modules. A suffix such as `.queue.ts` can also end the name
 * of a file that belongs to a framework, like a React Router flat route. Every ViteHub Definition is a default export,
 * so a module that exports names and no default is left to its owner. A module that does not parse, or that exports
 * nothing, stays a Definition, so its package still reports it. This reads the module with Vite's parser, which
 * is why it lives here and not in the Definition catalog.
 */
import {
  daemonSources,
  findDefinitionActivations as findActivations,
  createSuffixDefinitionSource,
  discoverDefinitions,
} from "../definition-catalog.ts"
import { scanSourceFile } from "./scan-module.ts"

import type { DiscoveredDefinition, SuffixDefinitionCatalogSource } from "../definition-catalog.ts"
import type { FeatureDiscovery } from "../features.ts"

function hasNamedExportsOnly(file: string): boolean {
  const module = scanSourceFile(file)
  if (module.errors.length > 0) return false
  let hasNamed = false
  for (const statement of module.staticExports) {
    for (const entry of statement.entries) {
      if (entry.isType) continue
      if (entry.exportName.kind === "Default" || entry.exportName.name === "default") return false
      if (entry.exportName.name !== null) hasNamed = true
    }
  }
  return hasNamed
}

/** A suffix source that skips modules with named exports only. `normalizeName` runs first and can skip a file itself. */
export function createModuleSuffixDefinitionSource<TDefinition extends DiscoveredDefinition>(
  source: string,
  roots: string[],
  pattern: RegExp,
  normalizeName: SuffixDefinitionCatalogSource<TDefinition>["normalizeName"],
  options: Pick<SuffixDefinitionCatalogSource<TDefinition>, "createDefinition" | "includeHidden"> = {},
): SuffixDefinitionCatalogSource<TDefinition> {
  return createSuffixDefinitionSource(source, roots, pattern, (rootDir, file) => {
    const name = normalizeName(rootDir, file)
    return name === undefined || hasNamedExportsOnly(file) ? undefined : name
  }, options)
}

/** Finds Daemon definitions, even when the optional Daemon package is not installed. */
export function discoverDaemons(options: { rootDir: string, serverDirs?: readonly string[] }): DiscoveredDefinition[] {
  return discoverDefinitions("daemon", daemonSources(hasNamedExportsOnly, options))
}

/** Files or folders that enable a feature, even when its optional package is absent. */
export function findDefinitionActivations(discovery: FeatureDiscovery | undefined, rootDir: string, serverDirs: readonly string[]): string[] {
  return findActivations(discovery, rootDir, serverDirs, hasNamedExportsOnly)
}

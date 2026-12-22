/**
 * Suffix Definition sources for JavaScript and TypeScript modules. A suffix such as `.queue.ts` can also end the name
 * of a file that belongs to a framework, like a React Router flat route. Every ViteHub Definition is a default export,
 * so a module that exports names and no default is left to its owner. A module that does not parse, or that exports
 * nothing, stays a Definition, so its package still reports it. This reads the module with Vite's parser, which
 * is why it lives here and not in the Definition catalog.
 */
import { resolve } from "pathe"

import {
  createDirectoryDefinitionSource,
  createSuffixDefinitionSource,
  discoverDefinitions,
  hasDefinitionFiles,
  hasFlatDefinitionFiles,
  hasServerDatabaseDefinitions,
  normalizeSuffixDefinitionName,
  scanDefinitions,
} from "../definition-catalog.ts"
import { exportNames, scanSourceFile } from "./scan-module.ts"

import type { DefinitionCatalogSource, DiscoveredDefinition, SuffixDefinitionCatalogSource } from "../definition-catalog.ts"
import type { FeatureDiscovery } from "../features.ts"

function hasNamedExportsOnly(file: string): boolean {
  const module = scanSourceFile(file)
  if (module.errors.length > 0) return false
  const names = exportNames(module.source, file)
  return names.length > 0 && !names.includes("default")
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

const daemonSuffixPattern = /\.daemon\.(?:c|m)?[jt]s$/i

function daemonSources(options: { rootDir: string, serverDirs?: readonly string[] }): DefinitionCatalogSource<DiscoveredDefinition>[] {
  const serverDirs = [...new Set((options.serverDirs ?? ["server"]).map(dir => resolve(options.rootDir, dir)))]
  return [
    createModuleSuffixDefinitionSource("vite-suffix", [options.rootDir], daemonSuffixPattern, (root, file) => normalizeSuffixDefinitionName(root, file, daemonSuffixPattern, { stripPrefix: "src/" })),
    createDirectoryDefinitionSource("server-daemons", serverDirs, "daemons"),
  ]
}

/** Finds Daemon definitions, even when the optional Daemon package is not installed. */
export function discoverDaemons(options: { rootDir: string, serverDirs?: readonly string[] }): DiscoveredDefinition[] {
  return discoverDefinitions("daemon", daemonSources(options))
}

/** Files or folders that enable a feature, even when its optional package is absent. */
export function findDefinitionActivations(discovery: FeatureDiscovery | undefined, rootDir: string, serverDirs: readonly string[]): string[] {
  if (!discovery) return []
  if (discovery.layout === "daemon") {
    return [...new Set(daemonSources({ rootDir, serverDirs }).flatMap(source => Array.from(scanDefinitions(source), definition => definition.handler)))].sort()
  }
  const has = discovery.layout === "database" ? hasServerDatabaseDefinitions : discovery.layout === "flat" ? hasFlatDefinitionFiles : hasDefinitionFiles
  return serverDirs.flatMap(directory => discovery.entries.map(name => resolve(rootDir, directory, name))).filter(has)
}

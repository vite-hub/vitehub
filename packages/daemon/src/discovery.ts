import {
  createDirectoryDefinitionSource,
  createSuffixDefinitionSource,
  discoverDefinitions,
  normalizeSuffixDefinitionName,
} from "@vite-hub/internal/definition-catalog"
import { resolve } from "node:path"

import type { DiscoveredDefinition } from "@vite-hub/internal/definition-catalog"

const daemonSuffixPattern = /\.daemon\.(?:c|m)?[jt]s$/i

/**
 * The Daemons of an app: each `<serverDir>/daemons/<path>.ts` and each `<path>.daemon.ts` under the scan roots. The path
 * is the name, so `server/daemons/feeds/reader.ts` is `feeds/reader`.
 */
export function discoverDaemons(options: { rootDir: string, serverDirs?: readonly string[] }): DiscoveredDefinition[] {
  const serverDirs = [...new Set((options.serverDirs ?? ["server"]).map(dir => resolve(options.rootDir, dir)))]
  return discoverDefinitions("daemon", [
    createSuffixDefinitionSource("vite-suffix", [options.rootDir], daemonSuffixPattern, (root, file) => normalizeSuffixDefinitionName(root, file, daemonSuffixPattern, { stripPrefix: "src/" })),
    createDirectoryDefinitionSource("server-daemons", serverDirs, "daemons"),
  ])
}

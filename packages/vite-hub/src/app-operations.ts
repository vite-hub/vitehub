import { resolve } from "node:path"

import { flattenPluginOptions } from "@vite-hub/internal/contributions"
import { VITEHUB_SERVER_DIRS, resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { collectOperationContributions } from "@vite-hub/internal/operations"
import { discoverOperationModules } from "@vite-hub/internal/operations-vite"

import { assertUniqueOperationNames } from "./console/build.ts"

import type { OperationContributingPlugin } from "@vite-hub/internal/operations"
import type { Plugin } from "vite"

/**
 * Contributes the operation modules in `server/operations/`, and fails the build when two operations share a name or a
 * CLI command. The Console plugin checks too, but only when the app sets `console`, so this runs for every app.
 */
export function appOperationsPlugin(): Plugin & OperationContributingPlugin {
  let serverDirs: readonly string[] = []
  const readServerDirs = (config: { root?: string }) => {
    // SAFETY: VITEHUB_SERVER_DIRS is ViteHub-owned config state populated with string paths.
    const configured = (config as { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS]
    serverDirs = configured ?? [resolve(resolveViteHubProjectRoot(resolve(config.root ?? process.cwd())), "server")]
  }
  return {
    name: "vite-hub/operations",
    vitehub: { operations: () => discoverOperationModules(serverDirs) },
    config(config) {
      readServerDirs(config)
    },
    async configResolved(config) {
      readServerDirs(config)
      const contributions = await collectOperationContributions(await flattenPluginOptions(config.plugins))
      if (contributions.length) {
        await assertUniqueOperationNames(contributions, { alias: config.resolve.alias, root: config.root, tsconfigPaths: config.resolve.tsconfigPaths })
      }
    },
  }
}

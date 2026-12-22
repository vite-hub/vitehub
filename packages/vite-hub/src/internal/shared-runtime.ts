/*
 * A framework such as TanStack Start or SolidStart runs loaders and server functions in its own Vite server
 * environment, and Nitro serves that environment as a service. Without this plugin that environment evaluates a
 * second copy of the ViteHub runtime, so state that Nitro filled, such as the queue registry, is missing there.
 *
 * The plugin gives every server environment other than `nitro` the module instances of the `nitro` environment:
 * - In a build the import stays external. Nitro bundles the service output and resolves the import one time.
 * - In dev the import resolves to a proxy module that imports the same id in the `nitro` environment. The proxy
 *   uses `__VITE_ENVIRONMENT_RUNNER_IMPORT__`, the convention of `@vitejs/plugin-rsc` that the Nitro dev worker
 *   defines and that Nitro uses for its own `nitro/*` imports.
 *
 * Client subpaths such as `vite-hub/auth/vue` render with the framework and stay in the importing environment.
 * Vitest has no Nitro dev worker, so the plugin does nothing there.
 */
import { viteHubPackagePath } from "../vitest-inline.ts"

import type { Plugin } from "vite"

const proxyPrefix = "\0vite-hub/shared-runtime:"
const exportsPrefix = "virtual:vite-hub/shared-runtime/"
const viteHubImport = /^@?vite-hub\/([^?#]+)$/
const clientSegment = /^(?:vue|client|ui|editor|page|.+\.\w+)$/

/** Whether `id` is a ViteHub import that server environments share, such as `vite-hub/kv` or `@vite-hub/queue`. */
export function isSharedRuntimeImport(id: string): boolean {
  const path = viteHubImport.exec(id)?.[1]
  return path !== undefined && !path.split("/").some(segment => clientSegment.test(segment))
}

export function sharedRuntimePlugin(): Plugin {
  return {
    name: "vite-hub/shared-runtime",
    enforce: "pre",
    applyToEnvironment(environment) {
      const { environments } = environment.getTopLevelConfig()
      return environment.config.consumer === "server" && "nitro" in environments && !("__vitest__" in environments)
    },
    resolveId: {
      order: "pre",
      handler(id, importer) {
        if (this.environment.name === "nitro") return id.startsWith(exportsPrefix) ? `\0${id}` : undefined
        if (!isSharedRuntimeImport(id) || (importer && viteHubPackagePath.test(importer))) return
        return this.environment.mode === "build" ? { id, external: true } : proxyPrefix + id
      },
    },
    load(id) {
      if (id.startsWith(proxyPrefix)) {
        const target = JSON.stringify(exportsPrefix + id.slice(proxyPrefix.length))
        return `const shared = await globalThis.__VITE_ENVIRONMENT_RUNNER_IMPORT__("nitro", ${target})\n__vite_ssr_exportAll__(shared)\nexport default shared.default\n`
      }
      if (id.startsWith(`\0${exportsPrefix}`)) {
        const target = JSON.stringify(id.slice(exportsPrefix.length + 1))
        return `export * from ${target}\nimport * as shared from ${target}\nexport default shared.default\n`
      }
    },
  }
}

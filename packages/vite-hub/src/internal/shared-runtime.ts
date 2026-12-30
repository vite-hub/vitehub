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
 * The other plugins resolve the import first and the plugin drops their answer, so a guard that rejects an import of
 * a disabled feature still stops the build or the request.
 *
 * Client subpaths such as `vite-hub/auth/vue` and `vite-hub/agent/react` render with the framework and stay in the importing environment.
 * A dev environment that runs in the Vite process, such as the one the ViteHub CLI loads project code in, and Vitest
 * have no Nitro dev worker, so their imports stay as they are. The exception is framework mode: for a framework that
 * owns its server, ViteHub runs Nitro in the Vite process with the `self` runner, so the Nitro dev worker and its
 * `__VITE_ENVIRONMENT_RUNNER_IMPORT__` are in that process, and the framework's runnable environment gets the proxy.
 */
import { isRunnableDevEnvironment, type Environment, type Plugin } from "vite"

import { viteHubPackagePath } from "../vitest-inline.ts"

const proxyPrefix = "\0vite-hub/shared-runtime:"
const exportsPrefix = "virtual:vite-hub/shared-runtime/"
const viteHubImport = /^@?vite-hub\/([^?#]+)$/
const clientSegment = /^(?:vue|react|svelte|client|ui|editor|page|.+\.\w+)$/

/** The plugin that framework mode adds. It forces Nitro's `self` dev runner, so Nitro's modules are in the Vite process. */
export const frameworkPluginName = "vite-hub/framework"

function runsNitroInProcess(environment: Environment): boolean {
  return environment.getTopLevelConfig().plugins.some(plugin => plugin.name === frameworkPluginName)
}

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
      filter: { id: [/^virtual:vite-hub\/shared-runtime\//, viteHubImport] },
      async handler(id, importer, options) {
        if (this.environment.name === "nitro") return id.startsWith(exportsPrefix) ? `\0${id}` : undefined
        if (!isSharedRuntimeImport(id) || (importer && viteHubPackagePath.test(importer))) return
        await this.resolve(id, importer, { ...options, skipSelf: true })
        if (this.environment.mode === "build") return { id, external: true }
        return isRunnableDevEnvironment(this.environment) && !runsNitroInProcess(this.environment) ? undefined : proxyPrefix + id
      },
    },
    load: {
      filter: { id: /^\0(?:vite-hub\/shared-runtime:|virtual:vite-hub\/shared-runtime\/)/ },
      handler(id) {
        if (id.startsWith(proxyPrefix)) {
          const target = JSON.stringify(exportsPrefix + id.slice(proxyPrefix.length))
          return `const shared = await globalThis.__VITE_ENVIRONMENT_RUNNER_IMPORT__("nitro", ${target})\n__vite_ssr_exportAll__(shared)\nexport default shared.default\n`
        }
        if (id.startsWith(`\0${exportsPrefix}`)) {
          const target = JSON.stringify(id.slice(exportsPrefix.length + 1))
          return `export * from ${target}\nimport * as shared from ${target}\nexport default shared.default\n`
        }
      },
    },
  }
}

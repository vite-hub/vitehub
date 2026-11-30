import { fileURLToPath } from "node:url"

import { serverEnvStartCheckRegistry } from "@vite-hub/env/vite"

import { generatedNitroPlugin } from "./generated-nitro-plugin.ts"

import type { EnvRuntimeRegistry } from "@vite-hub/env"
import type { Plugin } from "vite"
import type { ViteHubHost } from "./deployment.ts"

const envStartCheckId = "#vitehub/env/start-check"
const resolvedEnvStartCheckId = `\0${envStartCheckId}`
const envStartCheckPluginFile = "env-start-check.mjs"
const envServerRuntimeImport = fileURLToPath(import.meta.resolve("@vite-hub/env/internal/server"))

const startCheckPlugin = [
  `export { default } from ${JSON.stringify(envStartCheckId)}`,
  "",
].join("\n")

/**
 * The Nitro plugin body. Cloudflare gives a Worker its bindings with each request, so there the first request of each
 * isolate checks them. Other hosts check when the server starts. An app with no required env-backed Server Env value
 * gets an empty plugin and does not load the Env runtime at start.
 */
export function renderEnvStartCheck(registry: EnvRuntimeRegistry | undefined, host: ViteHubHost): string {
  const required = registry && serverEnvStartCheckRegistry(registry)
  if (!required || !Object.keys(required).length) return "export default function viteHubEnvStartCheckPlugin() {}\n"
  return [
    `import { warnMissingServerEnv } from ${JSON.stringify(envServerRuntimeImport)}`,
    `const registry = JSON.parse(${JSON.stringify(JSON.stringify(required))})`,
    "",
    "export default function viteHubEnvStartCheckPlugin(nitroApp) {",
    ...host === "cloudflare"
      ? [
          "  let checked = false",
          `  nitroApp.hooks.hook("request", (event) => {`,
          "    if (checked) return",
          "    checked = true",
          "    warnMissingServerEnv(registry, event)",
          "  })",
        ]
      : ["  warnMissingServerEnv(registry)"],
    "}",
    "",
  ].join("\n")
}

/**
 * Logs one `ENV_SERVER_VALUES_MISSING` warning when a built server starts without a required Server Env value. The
 * server still starts. `vite dev` and prerendering do not check.
 */
export function envStartCheckVitePlugin(host: ViteHubHost, registry: () => EnvRuntimeRegistry | undefined): Plugin {
  return {
    ...generatedNitroPlugin("vite-hub/env-start-check", envStartCheckPluginFile, () => startCheckPlugin),
    apply: "build",
    enforce: "pre",
    nitro: {
      name: "vite-hub/env-start-check",
      setup(nitro) {
        nitro.hooks.hook("prerender:config", (config) => {
          config.plugins = config.plugins?.filter(plugin => !plugin.replace(/\\/g, "/").endsWith(`/.vitehub/nitro/${envStartCheckPluginFile}`))
        })
      },
    },
    resolveId(id) {
      if (id === envStartCheckId) return resolvedEnvStartCheckId
    },
    load(id) {
      if (id === resolvedEnvStartCheckId) return renderEnvStartCheck(registry(), host)
    },
  }
}

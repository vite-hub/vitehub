import { fileURLToPath } from "node:url"

import { serverEnvStartCheckRegistry } from "@vite-hub/env/vite"
import { createViteHubEnvImportAliases } from "@vite-hub/internal/build/vite"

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

function collectRequiredEnvGroups(registry: Record<string, unknown>, groups: string[][] = []): string[][] {
  for (const entry of Object.values(registry)) {
    if (!entry || typeof entry !== "object") continue
    const source: unknown = "source" in entry ? entry.source : undefined
    if (source && typeof source === "object" && Reflect.get(source, "kind") === "env") {
      const rawNames: unknown = Reflect.get(source, "names")
      const rawName: unknown = Reflect.get(source, "name")
      const names = Array.isArray(rawNames)
        ? rawNames.filter((name): name is string => typeof name === "string")
        : typeof rawName === "string"
          ? [rawName]
          : []
      if (names.length) groups.push(names)
    }
    else {
      // SAFETY: Entries without an env `source` in `serverEnvStartCheckRegistry` output are nested namespace records.
      collectRequiredEnvGroups(entry as Record<string, unknown>, groups)
    }
  }
  return groups
}

/**
 * The Nitro plugin body. Cloudflare gives a Worker its bindings with each request, so there the first request of each
 * isolate checks them. Other hosts check when the server starts. An app with no required env-backed Server Env value
 * gets an empty plugin and does not load the Env runtime at start. When required values are present, the plugin checks
 * them with plain JS and avoids importing `@vite-hub/env/internal/server` unless a required variable is missing.
 */
export function renderEnvStartCheck(registry: EnvRuntimeRegistry | undefined, host: ViteHubHost): string {
  const required = registry && serverEnvStartCheckRegistry(registry)
  if (!required || !Object.keys(required).length) return "export default function viteHubEnvStartCheckPlugin() {}\n"
  const groups = collectRequiredEnvGroups(required)
  const runtimeImport = JSON.stringify(envServerRuntimeImport)
  return [
    `const registry = JSON.parse(${JSON.stringify(JSON.stringify(required))})`,
    `const requiredGroups = JSON.parse(${JSON.stringify(JSON.stringify(groups))})`,
    `const testModeKey = Symbol.for("vitehub.test")`,
    `const envStorageKey = Symbol.for("vitehub.cloudflare.env-storage")`,
    `const workerEnvKey = Symbol.for("vitehub.cloudflare.worker-env")`,
    "",
    "function hasMissingEnv(event) {",
    "  const testEnv = globalThis[testModeKey]?.env",
    "  const cfEnv = event?.context?.cloudflare?.env ?? event?.context?._platform?.cloudflare?.env ?? event?.req?.runtime?.cloudflare?.env ?? event?.runtime?.cloudflare?.env ?? globalThis[envStorageKey]?.getStore?.()?.env ?? globalThis.__env__ ?? globalThis[workerEnvKey]",
    "  const procEnv = globalThis.process?.env",
    "  for (const names of requiredGroups) {",
    "    let found = false",
    "    for (const name of names) {",
    "      const value = testEnv && Object.hasOwn(testEnv, name) ? testEnv[name] : cfEnv && Object.hasOwn(cfEnv, name) ? cfEnv[name] : procEnv && Object.hasOwn(procEnv, name) ? procEnv[name] : undefined",
    "      if (value !== undefined && value !== \"\") { found = true; break }",
    "    }",
    "    if (!found) return true",
    "  }",
    "  return false",
    "}",
    "",
    "export default function viteHubEnvStartCheckPlugin(nitroApp) {",
    ...host === "cloudflare"
      ? [
          "  let checked = false",
          `  nitroApp.hooks.hook("request", (event) => {`,
          "    if (checked) return",
          "    checked = true",
          `    if (hasMissingEnv(event)) return import(${runtimeImport}).then(({ warnMissingServerEnv }) => warnMissingServerEnv(registry, event))`,
          "  })",
        ]
      : [`  if (hasMissingEnv()) return import(${runtimeImport}).then(({ warnMissingServerEnv }) => warnMissingServerEnv(registry))`],
    "}",
    "",
  ].join("\n")
}

/**
 * Logs one `ENV_SERVER_VALUES_MISSING` warning when a built server starts without a required Server Env value. The
 * server still starts. `vite dev` and prerendering do not check. The prerender build runs outside Vite, so it bundles
 * Env with the generated registry, and `useServerEnv()` works in a prerendered route.
 */
export function envStartCheckVitePlugin(host: ViteHubHost, registry: () => EnvRuntimeRegistry | undefined, resolveProjectRoot: (viteRoot: string) => string): Plugin {
  let projectRoot: string
  return {
    ...generatedNitroPlugin("vite-hub/env-start-check", envStartCheckPluginFile, () => startCheckPlugin),
    name: "vite-hub/env-start-check",
    apply: "build",
    enforce: "pre",
    configResolved(config) {
      projectRoot = resolveProjectRoot(config.root)
    },
    nitro: {
      name: "vite-hub/env-start-check",
      setup(nitro) {
        nitro.hooks.hook("prerender:config", (config) => {
          config.plugins = config.plugins?.filter(plugin => !plugin.replace(/\\/g, "/").endsWith(`/.vitehub/nitro/${envStartCheckPluginFile}`))
          config.alias = { ...createViteHubEnvImportAliases(projectRoot), ...config.alias }
          if (config.noExternals !== true) config.noExternals = [...(config.noExternals || []), "vite-hub", "@vite-hub/env"]
        })
      },
    },
    resolveId: {
      filter: { id: /^#vitehub\/env\/start-check$/ },
      handler(id) {
        if (id === envStartCheckId) return resolvedEnvStartCheckId
      },
    },
    load: {
      filter: { id: /^\0#vitehub\/env\/start-check$/ },
      handler(id) {
        if (id === resolvedEnvStartCheckId) return renderEnvStartCheck(registry(), host)
      },
    },
  }
}

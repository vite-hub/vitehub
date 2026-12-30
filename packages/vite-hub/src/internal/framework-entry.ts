/*
 * Nitro serves the server environment of a framework as its `ssr` service, and a service entry exports `{ fetch }`.
 * Some frameworks export something else from their server build and leave the server to an adapter. React Router
 * exports a build object and `react-router-serve` turns it into a server.
 *
 * This plugin is that adapter. It finds the framework by the name of its Vite plugin and gives Nitro a generated
 * entry for it. To add a framework, add its plugin name and entry source to `frameworkEntries`.
 *
 * The app keeps control: an `ssr` input in the Vite config or an `ssr` service in the Nitro config wins. The React
 * Router entry passes only the request, as `react-router-serve` does, so middleware gets an empty context and
 * loaders get no `loadContext`. An app that needs `getLoadContext` sets its own `ssr` input.
 *
 * React Router also reads route modules in a second Vite server, in dev and in every build. That server gets copies
 * of the plugins of the app without the `react-router` plugin, and its command is `serve`. ViteHub plugins write
 * generated files for the command of their config, so there they would replace the files of a build with dev files.
 * `isFrameworkChildCompiler` finds that server and `vitehub()` keeps its plugins out of it.
 */
import { flattenPluginOptions } from "@vite-hub/internal/contributions"

import { applyWhen } from "./cms-store-features.ts"

import type { InlineConfig, Plugin } from "vite"

const entryId = "virtual:vite-hub/framework-entry"

const frameworkEntries = new Map([
  ["react-router", [
    'import { createRequestHandler } from "react-router"',
    'import * as build from "virtual:react-router/server-build"',
    "",
    "const handler = createRequestHandler(build, import.meta.env.MODE)",
    "",
    "export default { fetch: request => handler(request) }",
    "",
  ].join("\n")],
])

/** Whether `config` is of the second Vite server in which a framework reads route modules. */
export function isFrameworkChildCompiler(config: InlineConfig): boolean {
  const names = (config.plugins ?? []).map(plugin => plugin && "name" in plugin ? plugin.name : "")
  return config.configFile === false && !names.includes("react-router") && names.some(name => name.startsWith("react-router:"))
}

export function guardFrameworkPlugins(plugins: Plugin[]): void {
  for (const plugin of plugins) applyWhen(plugin, config => !isFrameworkChildCompiler(config))
}

export function frameworkEntryPlugin(): Plugin {
  let source: string | undefined
  return {
    name: "vite-hub/framework-entry",
    enforce: "pre",
    async config(config) {
      const build = config.environments?.ssr?.build
      if (build?.rolldownOptions?.input ?? build?.rollupOptions?.input) return
      const plugins = await flattenPluginOptions(config.plugins)
      const name = plugins.map(plugin => "name" in plugin ? plugin.name : undefined).find(name => typeof name === "string" && frameworkEntries.has(name))
      source = typeof name === "string" ? frameworkEntries.get(name) : undefined
    },
    resolveId(id) {
      if (id === entryId) return `\0${id}`
    },
    load(id) {
      if (id === `\0${entryId}`) return source
    },
    nitro: {
      name: "vite-hub/framework-entry",
      setup(nitro) {
        if (source) nitro.options.services.ssr ??= { entry: entryId }
      },
    },
  }
}

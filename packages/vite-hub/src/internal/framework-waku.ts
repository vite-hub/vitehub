/*
 * The Waku adapter of the framework host: `vite: { plugins: [vitehub({ kv: true })] }` in `waku.config.ts`.
 *
 * - Waku picks its server adapter from the `waku/adapters/default` import of its server entry. This module answers
 *   that import with `waku/adapters/edge`, which exports a fetch handler and starts no server, so the app sets no
 *   `unstable_adapter`. Nitro serves the client files and listens.
 * - Waku builds and prerenders in its own `buildApp` hooks. This module starts phase two of the host from a
 *   `buildApp` hook with `order: "post"`, with a `{ fetch }` entry that it writes to
 *   `.vitehub/framework/waku-entry.js`. The entry calls `INTERNAL_runFetch` of Waku's built `rsc` entry, as the
 *   server file of each Waku adapter does.
 * - Waku starts Vite without a config file and nests the `vite.plugins` list of the app in its own plugin list. The
 *   app's own plugins are the entries of the list that holds the return value of `vitehub()`. Waku adds
 *   `@vitejs/plugin-react` to that list, and a plugin named `vite:react…` stays out of phase two.
 * - Waku sets the Vite `base` from its `basePath` in a `config` hook that runs after the app's plugins, so the base is
 *   not in the config yet when the host's dev plugin reads it. `basePathOfWaku` asks that hook. A build reads Waku's
 *   route define separately from the asset URL.
 *
 * `waku dev` needs no more: the host's dev plugin runs Waku's own dev middleware inside Nitro's request.
 * The module has no public entry yet.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

import { viteHubNitroBase } from "@vite-hub/internal/build/page-tools"

import type { Plugin, PluginOption, UserConfig } from "vite"

import type { ViteHubOptions } from "../index.ts"
import { frameworkHost } from "./framework-host.ts"
import { flattenPlugins } from "./vite-config-file.ts"

function listThatHolds(target: PluginOption, list: PluginOption[]): PluginOption[] | undefined {
  if (list.includes(target)) return list
  for (const entry of list) {
    const found = Array.isArray(entry) && listThatHolds(target, entry)
    if (found) return found
  }
}

const routeKey = "import.meta.env.WAKU_CONFIG_BASE_PATH"

function routeBase(config: Pick<UserConfig, "base" | "define" | "nitro">) {
  const value = config.define?.[routeKey]
  const path: unknown = typeof value === "string" && value.startsWith('"') ? JSON.parse(value) : undefined
  const base = typeof path === "string" ? path : config.base
  return `${viteHubNitroBase({ base, nitro: config.nitro })}/`
}

async function basePathOfWaku(config: UserConfig): Promise<string | undefined> {
  if (config.nitro?.baseURL || process.env.NITRO_APP_BASE_URL) return `${viteHubNitroBase(config)}/`
  const environments = (await flattenPlugins(config.plugins ?? [])).find(plugin => plugin.name === "waku:vite-plugins:environments")
  const hook = environments?.config
  // SAFETY: the config hook of Waku's environments plugin reads only its two arguments and uses no plugin context.
  const answer = await (typeof hook === "function" ? hook : hook?.handler)?.call({} as never, {}, { command: "serve", mode: "development" })
  return routeBase(answer ?? config)
}

export function vitehub(options: ViteHubOptions = {}): PluginOption {
  const host = frameworkHost(options)
  let written: PluginOption[] = []
  const waku: Plugin = {
    name: "vite-hub/waku",
    enforce: "pre",
    config: {
      order: "post",
      handler(config, env) {
        written = listThatHolds(own, config.plugins ?? []) ?? []
        const base = routeBase(config)
        const route = config.define?.[routeKey]
        const separateAssets = env.command === "build" && config.base !== undefined
          && (route !== undefined ? route !== JSON.stringify(config.base) : /^(?:https?:)?\/\//i.test(config.base))
        return {
          ...separateAssets ? {} : { base },
          ...config.define?.[routeKey] !== undefined ? { define: { [routeKey]: JSON.stringify(base) } } : {},
        }
      },
    },
    resolveId: {
      filter: { id: /^waku\/adapters\/default$/ },
      handler(_id, _importer, options) {
        return this.resolve("waku/adapters/edge", undefined, { ...options, skipSelf: true })
      },
    },
    buildApp: {
      order: "post",
      async handler(builder) {
        const out = (name: string) => resolve(host.root(), builder.environments[name]!.config.build.outDir)
        const entry = resolve(host.root(), ".vitehub/framework/waku-entry.js")
        mkdirSync(dirname(entry), { recursive: true })
        writeFileSync(entry, [
          `import { INTERNAL_runFetch } from ${JSON.stringify(resolve(out("rsc"), "index.js"))}`,
          ``,
          `export default { fetch: request => INTERNAL_runFetch(process.env, request) }`,
          ``,
        ].join("\n"))
        const beside = await Promise.all(written.filter(option => option !== own).map(option => flattenPlugins([option])))
        const plugins = beside.filter(group => !group.some(plugin => plugin.name.startsWith("vite:react"))).flat()
        await host.buildServer({ base: routeBase(builder.config), entry, publicDir: out("client"), plugins })
      },
    },
  }
  const own: PluginOption = [host.plugins({ base: basePathOfWaku }), waku]
  return own
}

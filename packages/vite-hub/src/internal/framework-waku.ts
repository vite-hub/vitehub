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
 *
 * `waku dev` needs no more: the host's dev plugin runs Waku's own dev middleware inside Nitro's request.
 * The module has no public entry yet.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

import type { Plugin, PluginOption } from "vite"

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

export function vitehub(options: ViteHubOptions = {}): PluginOption {
  const host = frameworkHost(options)
  let written: PluginOption[] = []
  const waku: Plugin = {
    name: "vite-hub/waku",
    enforce: "pre",
    config: {
      order: "post",
      handler(config) {
        written = listThatHolds(own, config.plugins ?? []) ?? []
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
        await host.buildServer({ entry, publicDir: out("client"), plugins })
      },
    },
  }
  const own: PluginOption = [host.plugins(), waku]
  return own
}

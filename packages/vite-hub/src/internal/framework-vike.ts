/*
 * The Vike adapter of the framework host: `plugins: [vike(), vitehub({ kv: true })]`.
 *
 * - Vike has no adapter hook. Vike's own plugin runs its build and its prerender before the `buildApp` hooks with
 *   `order: "post"` of the plugins after it. This module starts phase two of the host from such a hook, with a
 *   `{ fetch }` entry that it writes to `.vitehub/framework/vike-entry.js`.
 * - The entry imports Vike's built server entry, which registers the pages, and exports the fetch handler of
 *   `vike/__internal/fetch`. Vike's dev server answers with the same handler, so a `+middleware` runs in both.
 * - After full prerendering Vike can remove the server directory. Nitro serves the pages and server routes,
 *   and the fetch handler returns 404 for unmatched requests.
 * - A top-level entry of the Vite `plugins` option that holds a plugin named `vike:…` is Vike's own. Every other one
 *   next to ViteHub's is the app's own and goes to phase two.
 *
 * `vite dev` needs nothing of Vike here: the host's dev plugin runs Vike's own dev middleware inside Nitro's request.
 * The module has no public entry yet.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"

import type { Plugin, PluginOption } from "vite"

import type { ViteHubOptions } from "../index.ts"
import { frameworkHost, writeBothPageFiles, type FrameworkHost } from "./framework-host.ts"
import { flattenPlugins } from "./vite-config-file.ts"

export function vitehub(options: ViteHubOptions = {}, host: FrameworkHost = frameworkHost(options)): PluginOption {
  const build: Plugin = {
    name: "vite-hub/vike",
    apply: "build",
    buildApp: {
      order: "post",
      async handler(builder) {
        const out = (name: string) => resolve(host.root(), builder.environments[name]!.config.build.outDir)
        const entry = resolve(host.root(), ".vitehub/framework/vike-entry.js")
        mkdirSync(dirname(entry), { recursive: true })
        const server = out("ssr")
        const hasServer = existsSync(server)
        writeBothPageFiles(out("client"), builder.config.publicDir)
        const source = hasServer
          ? `import ${JSON.stringify(resolve(server, "entry.mjs"))}\n\nexport { default } from "vike/__internal/fetch"\n`
          : `export default { fetch: () => new Response(null, { status: 404 }) }\n`
        writeFileSync(entry, source)
        const beside = await Promise.all(host.pluginsBeside().map(option => flattenPlugins([option])))
        const plugins = beside.filter(group => !group.some(plugin => plugin.name.startsWith("vike:"))).flat()
        await host.buildServer({ base: builder.config.base.startsWith("/") ? builder.config.base : undefined, entry, publicDir: out("client"), plugins })
      },
    },
  }
  return [host.plugins(), build]
}

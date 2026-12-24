/*
 * The SvelteKit adapter of the framework host: `sveltekit({ adapter: vitehub({ kv: true }) })`.
 *
 * - The adapter brings the ViteHub Vite plugins through `adapter.vite.plugins.post`, so the app does not list them.
 * - `adapt()` writes SvelteKit's client, prerendered pages and server into `.vitehub/framework/sveltekit`, writes a
 *   `{ fetch }` entry next to them, and starts phase two of the host. SvelteKit brings ViteHub through its own
 *   plugin, so every other top-level entry of the Vite `plugins` option is the app's own and goes to phase two.
 * - The types of SvelteKit that this module names are the members it calls. The package does not depend on
 *   `@sveltejs/kit`.
 *
 * `vite dev` needs only the base path of SvelteKit here: the host's dev plugin runs SvelteKit's own dev middleware inside
 * Nitro's request. The module has no public entry yet.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import type { PluginOption, UserConfig } from "vite"

import type { ViteHubOptions } from "../index.ts"
import { frameworkHost } from "./framework-host.ts"
import { flattenPlugins } from "./vite-config-file.ts"

interface SvelteKitBuilder {
  config: { paths: { base: string } }
  writeClient: (dest: string) => unknown
  writePrerendered: (dest: string) => unknown
  writeServer: (dest: string) => unknown
  generateServerInstance: (dest: string, options: { serverDirectory: string }) => unknown
}

export interface SvelteKitAdapter {
  name: string
  vite: { plugins: { post: PluginOption[] } }
  adapt: (builder: SvelteKitBuilder) => Promise<void>
}

async function pathsBaseOfSvelteKitPlugin(config: UserConfig): Promise<string | undefined> {
  const setup = (await flattenPlugins(config.plugins ?? [])).find(plugin => plugin.name === "vite-plugin-sveltekit-setup")
  // SAFETY: SvelteKit puts its resolved config in `api.options` of the plugin named above.
  return (setup?.api as { options?: { kit?: { paths?: { base?: string } } } } | undefined)?.options?.kit?.paths?.base
}

const entry = [
  `import { server } from "./server.js"`,
  ``,
  `const ready = server.init({ env: globalThis.process?.env ?? {} })`,
  ``,
  `export default {`,
  `  async fetch(request) {`,
  `    await ready`,
  `    return server.respond(request, { getClientAddress: () => request.ip ?? "" })`,
  `  },`,
  `}`,
  ``,
].join("\n")

export function vitehub(options: ViteHubOptions = {}): SvelteKitAdapter {
  const host = frameworkHost(options)
  return {
    name: "vitehub",
    vite: { plugins: { post: [host.plugins({ base: pathsBaseOfSvelteKitPlugin })] } },
    async adapt(builder) {
      const out = resolve(host.root(), ".vitehub/framework/sveltekit")
      const client = `${out}/client${builder.config.paths.base}`
      rmSync(out, { force: true, recursive: true })
      builder.writeClient(client)
      const prerenderDir = `${out}/prerendered`
      mkdirSync(prerenderDir, { recursive: true })
      builder.writePrerendered(prerenderDir)
      builder.writeServer(`${out}/server`)
      builder.generateServerInstance(`${out}/server.js`, { serverDirectory: `${out}/server` })
      writeFileSync(`${out}/entry.js`, entry)
      await host.buildServer({ base: builder.config.paths.base, entry: `${out}/entry.js`, publicDir: client, prerenderDir, plugins: host.pluginsBeside() })
    },
  }
}

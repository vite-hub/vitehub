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
 * The module holds the build half only. `host` is the seam for a caller that adds a dev server part. It has no
 * public entry yet.
 */
import { rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

import type { PluginOption } from "vite"

import type { ViteHubOptions } from "../index.ts"
import { frameworkBuild, type FrameworkBuild } from "./framework-host.ts"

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

export function vitehub(options: ViteHubOptions = {}, host: FrameworkBuild = frameworkBuild(options)): SvelteKitAdapter {
  return {
    name: "vitehub",
    vite: { plugins: { post: [host.plugins()] } },
    async adapt(builder) {
      const out = resolve(host.root(), ".vitehub/framework/sveltekit")
      const client = `${out}/client${builder.config.paths.base}`
      rmSync(out, { force: true, recursive: true })
      builder.writeClient(client)
      builder.writePrerendered(client)
      builder.writeServer(`${out}/server`)
      builder.generateServerInstance(`${out}/server.js`, { serverDirectory: `${out}/server` })
      writeFileSync(`${out}/entry.js`, entry)
      await host.buildServer({ entry: `${out}/entry.js`, publicDir: `${out}/client`, plugins: host.pluginsBeside() })
    },
  }
}

/** SvelteKit part: the adapter is ViteHub. It brings the ViteHub Vite plugins and hands Nitro a `{ fetch }` entry. */
import { rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { frameworkHost } from "./host.ts"
import type { Adapter } from "@sveltejs/kit"

export function vitehub(options: Parameters<typeof frameworkHost>[0] = {}): Adapter {
  const host = frameworkHost(options)
  return {
    name: "vitehub",
    vite: { plugins: { post: [host.plugins()] } },
    async adapt(builder) {
      const out = resolve(host.root(), ".vitehub/framework/sveltekit")
      rmSync(out, { force: true, recursive: true })
      builder.writeClient(`${out}/client${builder.config.paths.base}`)
      builder.writePrerendered(`${out}/client${builder.config.paths.base}`)
      builder.writeServer(`${out}/server`)
      builder.generateServerInstance(`${out}/server.js`, { serverDirectory: `${out}/server` })
      writeFileSync(`${out}/entry.js`, [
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
      ].join("\n"))
      // SvelteKit brings ViteHub through its own plugin, so every other entry of `plugins` is the app's own.
      await host.buildServer({ entry: `${out}/entry.js`, publicDir: `${out}/client`, plugins: host.pluginsBeside() })
    },
  }
}

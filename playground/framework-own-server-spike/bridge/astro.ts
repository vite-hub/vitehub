/**
 * Astro part. The adapter is in the `vite-hub` package (`src/internal/framework-astro.ts`) and has no public entry
 * yet, so this file loads the built module by path. It adds the dev half to it: `host.ts` and the plugin below. An app
 * that only builds can import the package file itself.
 */
import { frameworkHost } from "./host.ts"
import type { Plugin } from "vite"
import type * as Adapter from "../../../packages/vite-hub/src/internal/framework-astro.ts"

const { vitehub: adapter }: typeof Adapter = await import(new URL("../node_modules/vite-hub/dist/internal/framework-astro.js", import.meta.url).href)

/**
 * Astro's `astro:vite-plugin-file-url` resolves every `file://` id again as a plain path. Nitro's dev environment
 * marks its Node dependencies external with a `file://` id, so that plugin turns them back into modules to transform
 * and the runner fails with `ERR_LOAD_URL`. This keeps the plugin out of the `nitro` environment.
 */
function keepNitroExternals(): Plugin {
  return {
    name: "vite-hub/astro-nitro-externals",
    // Astro's own SSR dev handler is off, because Nitro owns the `ssr` environment. Astro core has no dev environment
    // for prerendered pages: an adapter that runs SSR elsewhere adds a runnable `prerender` environment and sets this
    // key, and Astro then adds its dev handler for prerendered pages. The ViteHub continuation reaches that handler.
    config: (_config, env) => env.command === "serve" ? { environments: { prerender: {} } } : undefined,
    configureServer(server) {
      Reflect.set(server, Symbol.for("astro.devPrerenderMiddleware"), true)
    },
    configResolved(config) {
      const plugin = config.plugins.find(plugin => plugin.name === "astro:vite-plugin-file-url")
      if (plugin) plugin.applyToEnvironment = environment => environment.name !== "nitro"
    },
  }
}

export function vitehub(options: Parameters<typeof frameworkHost>[0] = {}) {
  const host = frameworkHost(options)
  // `service: true`: Nitro serves Astro's `ssr` entry in dev, as it does in production.
  return adapter(options, { ...host, plugins: input => [host.plugins({ ...input, service: true }), keepNitroExternals()] })
}

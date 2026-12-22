/** Astro part: the adapter is ViteHub. It brings the ViteHub Vite plugins and hands Nitro a `{ fetch }` entry. */
import { fileURLToPath } from "node:url"
import { frameworkHost } from "./host.ts"
import type { AstroIntegration } from "astro"
import type { Plugin, PluginOption } from "vite"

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

export function vitehub(options: Parameters<typeof frameworkHost>[0] = {}): AstroIntegration {
  const host = frameworkHost(options)
  let entry = ""
  let publicDir = ""
  let appPlugins: PluginOption[] = []
  return {
    name: "vitehub",
    hooks: {
      "astro:config:setup": ({ command, config, updateConfig }) => {
        // `vite.plugins` of the Astro config, before ViteHub adds its own. Astro's core plugins are not in this list.
        appPlugins = config.vite.plugins ?? []
        // `astro build` starts a short Vite dev server to sync types. Nitro's dev server must not start in it.
        updateConfig({ vite: { plugins: [host.plugins({ dev: command === "dev", service: true }), keepNitroExternals()] } })
      },
      "astro:config:done": ({ config, setAdapter }) => {
        entry = fileURLToPath(new URL("entry.mjs", config.build.server))
        publicDir = fileURLToPath(config.build.client)
        setAdapter({
          name: "vitehub",
          entrypointResolution: "auto",
          serverEntrypoint: fileURLToPath(new URL("./astro-entry.ts", import.meta.url)),
          adapterFeatures: { buildOutput: "server", middlewareMode: "classic" },
          supportedAstroFeatures: { hybridOutput: "stable", staticOutput: "stable", serverOutput: "stable", sharpImageService: "stable" },
        })
      },
      "astro:build:done": () => host.buildServer({ entry, publicDir, plugins: appPlugins }),
    },
  }
}

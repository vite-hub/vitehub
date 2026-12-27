/*
 * The Astro adapter of the framework host: `adapter: vitehub({ kv: true })`.
 *
 * - The integration brings the ViteHub Vite plugins in `astro:config:setup`, so the app does not list them. They are
 *   on only in `astro dev`: `astro build` starts a short Vite dev server to sync types, and Nitro must not start there.
 * - Astro builds its server with the entry that this module writes to `.vitehub/framework/astro-entry.ts`. After
 *   Astro's build, `astro:build:done` starts phase two of the host with that built entry and Astro's client folder.
 * - Phase two gets `vite.plugins` of the Astro config as the app's own plugins. This list also has the plugins that
 *   an earlier integration added.
 * - Phase two also gets Astro's `astro:vite-plugin-env`. Astro gives server code every variable of the `.env` files
 *   through `import.meta.env`, and `PUBLIC_` ones to the client. With that plugin `server/` reads them in a build as
 *   it does in `astro dev`.
 * - The types of Astro that this module names are the members it calls. The package does not depend on `astro`.
 *
 * - In `astro dev` Nitro serves Astro's `ssr` environment as a service, as in a build. Nitro owns that environment, so
 *   Astro does not add its own dev handler. For prerendered pages the adapter adds a runnable `prerender` environment
 *   and sets `astro.devPrerenderMiddleware` on the dev server, as Astro's Cloudflare adapter does. Astro then adds its
 *   dev handler for those pages, and the host's continuation reaches it.
 * - Astro's `astro:vite-plugin-file-url` resolves each `file://` id again as a path. Nitro's dev environment marks its
 *   Node dependencies external with such an id, so the adapter keeps that plugin out of the `nitro` environment.
 *
 * The module has no public entry yet.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import type { Plugin, PluginOption } from "vite"

import type { ViteHubOptions } from "../index.ts"
import { frameworkHost, type FrameworkHost } from "./framework-host.ts"

interface AstroConfig {
  base: string
  root: URL
  build: { client: URL, server: URL, serverEntry: string }
  vite: { plugins?: PluginOption[] }
}

interface AstroAdapter {
  name: string
  entrypointResolution: "auto"
  serverEntrypoint: string
  adapterFeatures: { buildOutput: "server", middlewareMode: "classic" }
  supportedAstroFeatures: Record<"hybridOutput" | "serverOutput" | "sharpImageService" | "staticOutput", "stable">
}

export interface AstroIntegration {
  name: string
  hooks: {
    "astro:config:setup": (input: { command: string, config: AstroConfig, updateConfig: (config: { vite: { plugins: PluginOption[] } }) => unknown }) => void
    "astro:config:done": (input: { config: AstroConfig, setAdapter: (adapter: AstroAdapter) => void }) => void
    "astro:build:done": () => Promise<void>
  }
}

const entry = [
  `import { createApp } from "astro/app/entrypoint"`,
  ``,
  `const app = createApp()`,
  ``,
  `export default { fetch: request => app.render(request, { addCookieHeader: true, clientAddress: request.ip }) }`,
  ``,
].join("\n")

export function vitehub(options: ViteHubOptions = {}, host: FrameworkHost = frameworkHost(options)): AstroIntegration {
  let built = ""
  let base = "/"
  let publicDir = ""
  let appPlugins: PluginOption[] = []
  let envPlugin: Plugin | undefined
  const astro = (dev: boolean): Plugin => ({
    name: "vite-hub/astro",
    config: () => dev ? { environments: { prerender: {} } } : undefined,
    configResolved(config) {
      envPlugin = config.plugins.find(plugin => plugin.name === "astro:vite-plugin-env")
      const fileUrl = config.plugins.find(plugin => plugin.name === "astro:vite-plugin-file-url")
      if (fileUrl) {
        const { applyToEnvironment } = fileUrl
        fileUrl.applyToEnvironment = environment => environment.name !== "nitro" && (applyToEnvironment?.(environment) ?? true)
      }
    },
    configureServer(server) {
      if (dev) Reflect.set(server, Symbol.for("astro.devPrerenderMiddleware"), true)
    },
  })
  return {
    name: "vitehub",
    hooks: {
      "astro:config:setup": ({ command, config, updateConfig }) => {
        appPlugins = config.vite.plugins ?? []
        const dev = command === "dev"
        updateConfig({ vite: { plugins: [host.plugins({ dev, service: true }), astro(dev)] } })
      },
      "astro:config:done": ({ config, setAdapter }) => {
        const serverEntrypoint = resolve(fileURLToPath(config.root), ".vitehub/framework/astro-entry.ts")
        mkdirSync(dirname(serverEntrypoint), { recursive: true })
        writeFileSync(serverEntrypoint, entry)
        built = fileURLToPath(new URL(config.build.serverEntry, config.build.server))
        publicDir = fileURLToPath(config.build.client)
        base = config.base
        setAdapter({
          name: "vitehub",
          entrypointResolution: "auto",
          serverEntrypoint,
          adapterFeatures: { buildOutput: "server", middlewareMode: "classic" },
          supportedAstroFeatures: { hybridOutput: "stable", serverOutput: "stable", sharpImageService: "stable", staticOutput: "stable" },
        })
      },
      "astro:build:done": () => host.buildServer({ base, entry: built, publicDir, plugins: [...appPlugins, envPlugin] }),
    },
  }
}

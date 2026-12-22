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
 * The module holds the build half only. `host` is the seam for a caller that adds a dev server part. It has no
 * public entry yet.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import type { Plugin, PluginOption } from "vite"

import type { ViteHubOptions } from "../index.ts"
import { frameworkBuild, type FrameworkBuild } from "./framework-host.ts"

interface AstroConfig {
  root: URL
  build: { client: URL, server: URL }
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

export function vitehub(options: ViteHubOptions = {}, host: FrameworkBuild = frameworkBuild(options)): AstroIntegration {
  let built = ""
  let publicDir = ""
  let appPlugins: PluginOption[] = []
  let envPlugin: Plugin | undefined
  const findEnvPlugin: Plugin = {
    name: "vite-hub/astro-env",
    configResolved(config) {
      envPlugin = config.plugins.find(plugin => plugin.name === "astro:vite-plugin-env")
    },
  }
  return {
    name: "vitehub",
    hooks: {
      "astro:config:setup": ({ command, config, updateConfig }) => {
        appPlugins = config.vite.plugins ?? []
        updateConfig({ vite: { plugins: [host.plugins({ dev: command === "dev" }), findEnvPlugin] } })
      },
      "astro:config:done": ({ config, setAdapter }) => {
        const serverEntrypoint = resolve(fileURLToPath(config.root), ".vitehub/framework/astro-entry.ts")
        mkdirSync(dirname(serverEntrypoint), { recursive: true })
        writeFileSync(serverEntrypoint, entry)
        built = fileURLToPath(new URL("entry.mjs", config.build.server))
        publicDir = fileURLToPath(config.build.client)
        setAdapter({
          name: "vitehub",
          entrypointResolution: "auto",
          serverEntrypoint,
          adapterFeatures: { buildOutput: "server", middlewareMode: "classic" },
          supportedAstroFeatures: { hybridOutput: "stable", serverOutput: "stable", sharpImageService: "stable", staticOutput: "stable" },
        })
      },
      "astro:build:done": () => host.buildServer({ entry: built, publicDir, plugins: [...appPlugins, envPlugin] }),
    },
  }
}

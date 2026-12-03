import { resolveNuxtServerDirs, resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"

import { hasConfig, resolveNuxtKit } from "./cli-config.ts"

import type { Plugin } from "vite"

/**
 * A Nuxt app can use `vitehub()` in a config file that Nuxt does not load, such as `vitest.config.ts`. The Nuxt module
 * is not there to give the server directories of the app and its layers, so this plugin reads them from the Nuxt
 * config. It loads the config files only, not Nuxt or its modules, which takes about 0.2 s.
 */
export function nuxtLayersPlugin(): Plugin {
  return {
    name: "vite-hub/nuxt-layers",
    enforce: "pre",
    config: {
      order: "pre",
      async handler(config) {
        if (Reflect.get(config, VITEHUB_PROJECT_ROOT) || Reflect.get(config, VITEHUB_SERVER_DIRS)) return
        const root = resolveViteHubProjectRoot(config.root ?? process.cwd())
        if (!hasConfig(root, "nuxt")) return
        const { loadNuxtConfig } = await resolveNuxtKit(root)
        const serverDirs = resolveNuxtServerDirs(await loadNuxtConfig({ cwd: root, dotenv: false }))
        if (serverDirs) Reflect.set(config, VITEHUB_SERVER_DIRS, serverDirs)
      },
    },
  }
}

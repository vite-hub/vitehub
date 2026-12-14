/*
 * Starts with the ViteHub plugins Nuxt installs for Nitro. Adds other Console
 * contributors only after Vite selects them. A plugin shared by Nitro, client,
 * and server contributes once. The caller owns the Console catalog.
 */
import type { Plugin } from "vite"

export function nuxtConsolePluginDiscovery(builtIns: readonly Plugin[], refresh: () => Promise<void> | undefined) {
  const plugins = new Set(builtIns.filter(plugin => "vitehub" in plugin))
  const plugin: Plugin = {
    name: "vite-hub/nuxt-console-plugins",
    configResolved: {
      order: "pre",
      async handler(config) {
        const previousSize = plugins.size
        for (const candidate of config.plugins) {
          if ("vitehub" in candidate) plugins.add(candidate)
        }
        if (plugins.size !== previousSize) await refresh()
      },
    },
  }
  return { plugin, get plugins() { return plugins.size ? [...plugins] : undefined } }
}

/*
 * Collects Console contributors after Vite selects the plugins for each Nuxt build.
 * A plugin shared by the client and server contributes once. The caller owns the
 * Console catalog and refreshes it before Vite starts the build or dev server.
 */
import type { Plugin } from "vite"

export function nuxtConsolePluginDiscovery(refresh: () => Promise<void> | undefined) {
  const plugins = new Set<Plugin>()
  const plugin: Plugin = {
    name: "vite-hub/nuxt-console-plugins",
    configResolved: {
      order: "pre",
      sequential: true,
      async handler(config) {
        const previousSize = plugins.size
        for (const candidate of config.plugins) {
          if ("vitehub" in candidate) plugins.add(candidate)
        }
        if (plugins.size !== previousSize) await refresh()
      },
    },
  }
  return { plugin, get plugins() { return [...plugins] } }
}

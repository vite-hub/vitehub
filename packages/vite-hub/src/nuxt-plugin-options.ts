/*
 * Reads nested Vite plugin options for Nuxt's synchronous setup. Promised
 * plugins stay in the options for Vite to resolve.
 */
import type { Plugin, PluginOption } from "vite"

export function flattenPlugins(options: readonly PluginOption[]): Plugin[] {
  const plugins: Plugin[] = []
  for (const option of options) {
    if (Array.isArray(option)) plugins.push(...flattenPlugins(option))
    else if (option && typeof option === "object" && "name" in option) plugins.push(option)
  }
  return plugins
}

export function filterPluginOptions(
  options: readonly PluginOption[],
  keep: (plugin: Plugin) => boolean,
): PluginOption[] {
  return options.flatMap((option) => {
    if (Array.isArray(option)) {
      const nested = filterPluginOptions(option, keep)
      return nested.length > 0 ? [nested] : []
    }
    const plugin = flattenPlugins([option])[0]
    if (plugin && !keep(plugin)) return []
    return [option]
  })
}

export function pluginOptionHasName(option: PluginOption, name: string): boolean {
  if (Array.isArray(option)) return option.some(candidate => pluginOptionHasName(candidate, name))
  return Boolean(option && Reflect.get(Object(option), "name") === name)
}

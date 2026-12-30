/*
 * Vite selects plugins before it runs config hooks. When the Nitro config can select the host, these plugins run
 * the selected ViteHub plugins' config hooks before Nitro and install the selected plugins for subsequent phases.
 * Projects without a Nitro config, or with a fixed host, keep their original ViteHub plugin list.
 */
import { mergeConfig } from "vite"

import { withPrintedDiagnostics } from "./hook-errors.ts"
import { isolatePluginConfig } from "./internal/cms-store-features.ts"
import { guardFrameworkPlugins } from "./internal/framework-entry.ts"
import { hasCliHost, hasNitroConfigFile, nitroConfigRoot, withNitroConfigHost } from "./nitro-config-host.ts"
import { isNitroOrderPlugin, nitroOrderPlugins } from "./nitro-order.ts"
import { assertViteHubOptions } from "./option-checks.ts"
import { viteHubPlugins } from "./plugins.ts"

import type { ConfigEnv, Plugin, PluginOption, UserConfig } from "vite"
import type { ViteHubOptions } from "./plugins.ts"

const name = "vite-hub/nitro-host"
const orders = ["pre", undefined, "post"] as const
type Order = typeof orders[number]

function applies(plugin: Plugin, config: UserConfig, env: ConfigEnv) {
  const apply = plugin.apply
  return typeof apply === "function" ? apply({ ...config, mode: env.mode }, env) : apply === undefined || apply === env.command
}

function guarded(options: PluginOption[], skip: (config: UserConfig, env: ConfigEnv) => boolean): PluginOption[] {
  return options.map((option): PluginOption => {
    if (!option) return option
    if (Array.isArray(option)) return guarded(option, skip)
    if (option instanceof Promise) return option.then(resolved => guarded([resolved], skip))
    const plugin: Plugin = option
    if (isNitroOrderPlugin(plugin)) return plugin
    const apply = plugin.apply
    plugin.apply = (config, env) => !skip(config, env)
      && (typeof apply === "function" ? apply(config, env) : apply === undefined || apply === env.command)
    return option
  })
}

async function flatten(options: PluginOption[]): Promise<Plugin[]> {
  return (await Promise.all(options.map(async (option) => {
    const resolved = await option
    return Array.isArray(resolved) ? flatten(resolved) : resolved ? [resolved] : []
  }))).flat()
}

function hookOrder(hook: Plugin["config"] | Plugin["configEnvironment"] | Plugin["configResolved"]): Order {
  return typeof hook === "object" ? hook.order ?? undefined : undefined
}

export function withNitroHostPlugins(options: ViteHubOptions): PluginOption[] {
  assertViteHubOptions(options, "`vitehub()`")
  if (hasCliHost()) return viteHubPlugins(options, false)
  if (options.host !== undefined) {
    return [withPrintedDiagnostics({
      name,
      apply: config => hasNitroConfigFile(nitroConfigRoot(config)),
      config: {
        order: "pre",
        async handler(config, env) { await withNitroConfigHost(options, nitroConfigRoot(config), env) },
      },
    } satisfies Plugin), ...viteHubPlugins(options, false)]
  }

  const selections = new WeakMap<ConfigEnv, boolean>()
  const deferred = hasNitroConfigFile(process.cwd())
  const fallback = deferred ? nitroOrderPlugins() : viteHubPlugins(options, false)
  const select = (config: UserConfig, env: ConfigEnv) => {
    const prior = selections.get(env)
    if (prior !== undefined) return prior
    const selected = deferred || hasNitroConfigFile(nitroConfigRoot(config))
    selections.set(env, selected)
    return selected
  }
  let plugins: Plugin[] = []
  const bridges = orders.map((order): Plugin => {
    const bridge: Plugin = {
      name: `${name}/${order ?? "normal"}`,
      enforce: order,
      apply: select,
      config: {
        order,
        async handler(config, env) {
          if (order === "pre") {
            const resolved = await withNitroConfigHost(options, nitroConfigRoot(config), env)
            plugins = (await flatten(viteHubPlugins(resolved, false))).filter(plugin => !isNitroOrderPlugin(plugin) && applies(plugin, config, env))
            plugins = orders.flatMap(enforce => plugins.filter(plugin => plugin.enforce === enforce))
            guardFrameworkPlugins(plugins)
            config.plugins = [...config.plugins ?? [], ...plugins]
          }
          for (const plugin of plugins) {
            const hook = plugin.config
            if (!hook || hookOrder(hook) !== order) continue
            const handler = typeof hook === "object" ? hook.handler : hook
            const result = await handler.call(this, config, env)
            if (result && result !== config) Object.assign(config, mergeConfig(config, result))
          }
        },
      },
      configEnvironment: {
        order,
        async handler(environment, config, env) {
          for (const plugin of plugins) {
            const hook = plugin.configEnvironment
            if (!hook || hookOrder(hook) !== order) continue
            const handler = typeof hook === "object" ? hook.handler : hook
            const result = await handler.call(this, environment, config, env)
            if (result && result !== config) Object.assign(config, mergeConfig(config, result))
          }
        },
      },
      configResolved: {
        order,
        async handler(config) {
          if (order === "pre") {
            // SAFETY: Vite builds this array for the current config and uses the same array to select environment plugins.
            const resolvedPlugins = config.plugins as Plugin[]
            for (const slot of bridges) {
              const index = resolvedPlugins.indexOf(slot)
              if (index !== -1) resolvedPlugins.splice(index, 1, ...plugins.filter(plugin => plugin.enforce === slot.enforce))
            }
          }
          await Promise.all(plugins.map((plugin) => {
            const hook = plugin.configResolved
            if (!hook || hookOrder(hook) !== order) return
            const handler = typeof hook === "object" ? hook.handler : hook
            return handler.call(this, config)
          }))
        },
      },
    }
    return withPrintedDiagnostics(bridge)
  })
  return [isolatePluginConfig(name, select), ...bridges, ...guarded(fallback, select)]
}

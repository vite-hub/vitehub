import { resolve } from "node:path"

import { findViteHubConfigFile, getDeploymentHost } from "@vite-hub/internal/build/vite"
import { resolveBuildHost } from "@vite-hub/internal/deployment"
import { isRecord } from "@vite-hub/internal/object"
import { mergeConfig } from "vite"

import { configFilePlugin, layerViteHubOptions, loadVitehubConfig, withDefaultHost } from "../config-file.ts"
import { withShortInspect } from "../hook-errors.ts"
import { nitroConfigRoot, withNitroConfigHost } from "../nitro-config-host.ts"
import { isNitroOrderPlugin, nitroOrderPlugins } from "../nitro-order.ts"
import { assertViteHubOptions } from "../option-checks.ts"
import { viteHubPlugins } from "../plugins.ts"
import { isolatePluginConfig } from "./cms-store-features.ts"
import { guardFrameworkPlugins } from "./framework-entry.ts"

import type { ConfigEnv, Plugin, PluginOption, UserConfig } from "vite"
import type { ViteHubOptions } from "../plugins.ts"

function applies(plugin: Plugin, config: UserConfig, env: ConfigEnv): boolean {
  return typeof plugin.apply === "function" ? plugin.apply(config, env) : !plugin.apply || plugin.apply === env.command
}

export async function flattenPlugins(options: PluginOption[]): Promise<Plugin[]> {
  return (await Promise.all(options.map(async (option) => {
    const plugin = await option
    return Array.isArray(plugin) ? flattenPlugins(plugin) : plugin ? [plugin] : []
  }))).flat()
}

function ordered<T>(items: readonly T[], order: (item: T) => "pre" | "post" | undefined): T[] {
  return [...items.filter(item => order(item) === "pre"), ...items.filter(item => !order(item)), ...items.filter(item => order(item) === "post")]
}

function hookOrder(hook: unknown): "pre" | "post" | undefined {
  const order: unknown = isRecord(hook) ? hook.order : undefined
  return order === "pre" || order === "post" ? order : undefined
}

function withHook(plugins: readonly Plugin[], key: "config" | "configEnvironment" | "configResolved"): Plugin[] {
  return ordered(plugins.filter(plugin => plugin[key]), plugin => hookOrder(plugin[key]))
}

function configureWithoutFile(option: PluginOption, hasFile: (config: UserConfig, env: ConfigEnv) => boolean): PluginOption {
  if (Array.isArray(option)) return option.map(item => configureWithoutFile(item, hasFile))
  if (!option) return option
  if (!("name" in option)) return option.then(item => configureWithoutFile(item, hasFile))
  const plugin: Plugin = option
  if (isNitroOrderPlugin(plugin)) return plugin
  const apply = plugin.apply
  plugin.apply = (config, env) => !hasFile(config, env) && (typeof apply === "function" ? apply(config, env) : !apply || apply === env.command)
  return plugin
}

export async function resolveApplicationOptions(options: ViteHubOptions, config: UserConfig & { root: string }, env: ConfigEnv) {
  const file = loadVitehubConfig(config.root)
  const layered = layerViteHubOptions(file.file, [["file", file.options], ["inline", options]])
  const resolved = await withNitroConfigHost(layered.options, nitroConfigRoot(config), env)
  return { layered, resolved }
}

/** Use Vite's normal pipeline when no file exists; otherwise configure the feature set once Vite supplies the root. */
export function viteConfigFilePlugins(options: ViteHubOptions, defaults: PluginOption[] | (() => PluginOption[])): PluginOption[] {
  assertViteHubOptions(options, "`vitehub()`")
  const deferred = findViteHubConfigFile(process.cwd()) !== undefined
  const defaultPlugins = deferred ? nitroOrderPlugins() : typeof defaults === "function" ? defaults() : defaults
  function projectRoot(config: UserConfig & { vitehubCliRoot?: string }): string {
    return resolve(config.vitehubCliRoot ?? process.cwd(), config.root ?? ".")
  }
  const roots = new WeakMap<ConfigEnv, string | undefined>()
  const useLoader = (config: UserConfig, env: ConfigEnv) => {
    if (deferred) return true
    if (!roots.has(env)) roots.set(env, findViteHubConfigFile(projectRoot(config)))
    return roots.get(env) !== undefined
  }
  const defaultInspection = layerViteHubOptions(undefined, [["inline", options]])
  const metadata = configFilePlugin(withDefaultHost(defaultInspection, resolveBuildHost(options.host)), false)
  metadata.configResolved = (config) => {
    const host = getDeploymentHost(config)
    if (host) metadata.vitehub.inspect.config = withDefaultHost(defaultInspection, host)
  }
  let selected: Plugin[] = []
  const loader: Plugin = {
    name: "vite-hub/config-file-loader",
    enforce: "pre",
    apply: useLoader,
    config: {
      order: "pre",
      async handler(config, env) {
        try {
          config.root = projectRoot(config)
          const { layered, resolved } = await resolveApplicationOptions(options, { ...config, root: config.root }, env)
          const plugins = await flattenPlugins(viteHubPlugins(resolved, false))
          selected = ordered(plugins.filter(plugin => !isNitroOrderPlugin(plugin) && applies(plugin, config, env)), plugin => plugin.enforce)
          selected.push(configFilePlugin(withDefaultHost(layered, resolveBuildHost(resolved.host)), Boolean(layered.file)))
          guardFrameworkPlugins(selected)
          config.plugins = [...config.plugins ?? [], ...selected]
          for (const { config: hook } of withHook(selected, "config")) {
            if (!hook) continue
            const result = await (typeof hook === "function" ? hook : hook.handler).call(this, config, env)
            if (result && result !== config) Object.assign(config, mergeConfig(config, result))
          }
        }
        catch (error) {
          throw withShortInspect(error)
        }
      },
    },
    async configEnvironment(name, config, env) {
      for (const { configEnvironment: hook } of withHook(selected, "configEnvironment")) {
        if (!hook) continue
        const result = await (typeof hook === "function" ? hook : hook.handler).call(this, name, config, env)
        if (result && result !== config) Object.assign(config, mergeConfig(config, result))
      }
    },
    configResolved: {
      order: "pre",
      async handler(config) {
        // SAFETY: Vite keeps the resolved plugins in a plain array and sorts each later hook from it when the hook first runs.
        const plugins = config.plugins as Plugin[]
        const index = plugins.indexOf(loader)
        if (index >= 0) plugins.splice(index, 1, ...selected)
        await Promise.all(withHook(selected, "configResolved").map(({ configResolved: hook }) => hook && (typeof hook === "function" ? hook : hook.handler).call(this, config)))
      },
    },
  }
  return [...defaultPlugins.map(plugin => configureWithoutFile(plugin, useLoader)), configureWithoutFile(metadata, useLoader), isolatePluginConfig(loader.name, useLoader), loader]
}

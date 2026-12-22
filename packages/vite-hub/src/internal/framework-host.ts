/*
 * The build half of the host for a framework that owns its server and its build, such as SvelteKit or Astro. Nitro
 * stays the outer server, and the framework builds one time.
 *
 * - Phase one is the framework's own build. The ViteHub plugins are switched off in place for it, so a guard that
 *   compares plugin objects still works. A ViteHub server import stays external, so the framework output holds no
 *   copy of the ViteHub runtime: Nitro bundles it one time in phase two.
 * - Phase two is `buildServer()`: one Vite build with `vitehub()`, where Nitro bundles the framework's `{ fetch }`
 *   entry as its `ssr` service. It does not load the config file again, because that runs the framework's plugin and
 *   builds the framework a second time. It takes the root, mode, env settings, alias, `define` and `nitro` key from
 *   the config that phase one resolved.
 * - Phase two has only the Vite plugins that the caller passes as the app's own. They build `server/` as they do in
 *   dev. They stay out of the `ssr` environment, because phase one already ran them on the framework's code.
 * - Phase two keeps each prerendered page as `about.html` and as `about/index.html`. Nitro's Node server serves
 *   `/about` only from the second. Cloudflare serves it from the first and redirects to `/about/` without it.
 *
 * The module has no framework name, no dev server part and no public entry. Its callers own those.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs"
import { dirname, resolve } from "node:path"

import { createBuilder, mergeConfig, type ConfigEnv, type Plugin, type PluginOption, type InlineConfig, type ResolvedConfig } from "vite"

import { vitehub, type ViteHubOptions } from "../index.ts"
import { isSharedRuntimeImport } from "./shared-runtime.ts"
import { flattenPlugins } from "./vite-config-file.ts"

async function gated(option: PluginOption, wanted: (env: ConfigEnv) => boolean): Promise<Plugin[]> {
  const plugins = await flattenPlugins([option])
  for (const plugin of plugins) {
    const { apply } = plugin
    plugin.apply = (config, env) => wanted(env) && (typeof apply === "function" ? apply(config, env) : apply === undefined || apply === env.command)
  }
  return plugins
}

function writeBothPageFiles(dir: string): void {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".html")) continue
    if (entry.name === "index.html" && entry.parentPath === dir) continue
    const file = resolve(entry.parentPath, entry.name)
    const twin = entry.name === "index.html" ? `${entry.parentPath}.html` : resolve(file.slice(0, -".html".length), "index.html")
    if (existsSync(twin)) continue
    mkdirSync(dirname(twin), { recursive: true })
    copyFileSync(file, twin)
  }
}

export interface FrameworkBuild {
  /**
   * The ViteHub plugins for the framework's Vite config. They run in dev and are off in the framework's build.
   * `dev: false` also turns them off in a dev server that the framework starts inside a build.
   */
  plugins: (input?: { dev?: boolean }) => PluginOption
  /** The root of the app, known when Vite resolved the config. */
  root: () => string
  /**
   * The top-level entries of the Vite `plugins` option other than the one that holds the ViteHub plugins. When the
   * framework's plugin brings ViteHub, as an adapter does, these are the app's own plugins.
   */
  pluginsBeside: () => PluginOption[]
  /**
   * Phase two. `entry` is a file that exports `{ fetch }`. `plugins` are the app's own Vite plugins, never the
   * framework's: a framework plugin builds the framework again.
   */
  buildServer: (input: { entry: string, publicDir: string, plugins?: PluginOption[] }) => Promise<void>
}

export function frameworkBuild(options: ViteHubOptions = {}): FrameworkBuild {
  let resolved: ResolvedConfig | undefined
  let beside: PluginOption[] = []

  const phaseOne: Plugin = {
    name: "vite-hub/framework-build",
    enforce: "pre",
    async config(config) {
      const entries = config.plugins ?? []
      const groups = await Promise.all(entries.map(entry => flattenPlugins([entry])))
      beside = entries.filter((_, index) => !groups[index]!.includes(phaseOne))
    },
    configResolved(config) {
      resolved = config
    },
    resolveId: {
      order: "pre",
      handler(id) {
        if (this.environment.mode === "build" && this.environment.config.consumer === "server" && isSharedRuntimeImport(id)) return { id, external: true }
      },
    },
  }

  return {
    plugins: ({ dev = true } = {}) => [phaseOne, gated(vitehub(options), env => env.command === "serve" && dev)],
    root: () => resolved?.root ?? process.cwd(),
    pluginsBeside: () => beside,
    async buildServer(input) {
      if (!resolved) throw new Error("[vite-hub] The framework build did not resolve a Vite config before it called the ViteHub adapter.")
      writeBothPageFiles(input.publicDir)
      const own = await flattenPlugins(input.plugins ?? [])
      for (const plugin of own) {
        const { applyToEnvironment } = plugin
        plugin.applyToEnvironment = environment => environment.name !== "ssr" && (applyToEnvironment?.(environment) ?? true)
      }
      const config: InlineConfig = {
        root: resolved.root,
        configFile: false,
        mode: resolved.mode,
        envDir: resolved.envDir,
        envPrefix: resolved.envPrefix,
        resolve: { alias: resolved.resolve.alias },
        define: resolved.define,
        plugins: [own, vitehub(options)],
        nitro: mergeConfig(resolved.nitro ?? {}, {
          services: { ssr: { entry: input.entry } },
          publicAssets: [{ dir: input.publicDir, baseURL: "/" }],
        }),
      }
      const builder = await createBuilder(config)
      await builder.buildApp()
    },
  }
}

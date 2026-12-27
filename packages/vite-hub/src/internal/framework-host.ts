/*
 * The host for a framework that owns its server and its build, such as SvelteKit or Astro. Nitro stays the outer
 * server, and the framework builds one time. This module holds the build; `framework-dev.ts` holds `vite dev`.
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
 * - The framework prerenders in phase one, in plain Node, where the external ViteHub runtime has no generated config.
 *   Phase one sets `VITEHUB_PRERENDER=1` in `process.env`, and the variables of each plugin's
 *   `vitehub.frameworkPrerenderEnv()`, which carry the options that the plugin resolved. A runtime that reads them
 *   resolves its store as Nitro's prerender does. They reach a prerender in a child process. Phase two, or a failed
 *   bundle of phase one, takes them back. A second build that starts before then stops with
 *   `VITE_HUB_FRAMEWORK_BUILD_CONCURRENT`: the variables are global to the process.
 * - Phase one bundles its own copy of the app's `server/` modules that a framework route imports. It runs the Agent
 *   plugin's transform on them, so an Agent Definition has the same discovered name in both copies, and keeps the
 *   Agent runtime file of that transform external.
 * - A client entry such as `vite-hub/auth/vue` is bundled in phase one. With the plugins off, Vite resolves its
 *   `#vitehub` imports to the fallback of the package, such as an empty set of Auth rules. So phase one asks the plugins
 *   of the Nuxt replay whose hook filter matches the id, after their `configResolved` with the config of phase one.
 * - Phase two keeps each prerendered page as `about.html` and as `about/index.html`. Nitro's Node server serves
 *   `/about` only from the second. Cloudflare serves it from the first and redirects to `/about/` without it.
 *
 * The module has no framework name and no public entry. Its callers own those.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync } from "node:fs"
import { dirname, relative, resolve } from "node:path"

import { createBuilder, mergeConfig, type ConfigEnv, type Environment, type Plugin, type PluginOption, type InlineConfig, type ResolvedConfig } from "vite"

import { viteHubErrorDiagnostics } from "../error-diagnostics.ts"
import { vitehub, type ViteHubOptions } from "../index.ts"
import { resolveProjectFeatures } from "./cms-store-features.ts"
import { frameworkDevPlugin, type FrameworkBase } from "./framework-dev.ts"
import { nitroRuntimeResolverNames, type AgentDefinitionTransform } from "./nitro-replay.ts"
import { isSharedRuntimeImport } from "./shared-runtime.ts"
import { viteHubPlugins } from "../plugins.ts"
import { flattenPlugins, resolveApplicationOptions } from "./vite-config-file.ts"

type ContributingPlugin = Plugin & {
  vitehub?: {
    agent?: { transformAgentDefinition?: AgentDefinitionTransform, workflowModules?: { serverInternal?: string } }
    frameworkPrerenderEnv?: () => Record<string, string>
  }
}

let claim: { owner: string, names: string[] } | undefined

function claimPrerenderEnv(owner: string, env: Record<string, string>): void {
  if (claim && claim.owner !== owner && process.env.VITEHUB_PRERENDER) throw viteHubErrorDiagnostics.VITE_HUB_FRAMEWORK_BUILD_CONCURRENT()
  Object.assign(process.env, env)
  claim = { owner, names: Object.keys(env) }
}

function releasePrerenderEnv(owner: string): void {
  if (claim?.owner !== owner) return
  for (const name of claim.names) delete process.env[name]
  claim = undefined
}

function filterMatches(hook: { filter?: { id?: unknown } }, id: string): boolean {
  return [hook.filter?.id].flat().some(pattern => pattern instanceof RegExp && pattern.test(id))
}

async function gated(option: PluginOption, wanted: (env: ConfigEnv) => boolean): Promise<Plugin[]> {
  const plugins = await flattenPlugins([option])
  for (const plugin of plugins) {
    const { apply } = plugin
    plugin.apply = (config, env) => wanted(env) && (typeof apply === "function" ? apply(config, env) : apply === undefined || apply === env.command)
  }
  return plugins
}

export function writeBothPageFiles(dir: string, publicDir?: string): void {
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".html")) continue
    if (entry.name === "index.html" && entry.parentPath === dir) continue
    const file = resolve(entry.parentPath, entry.name)
    if (publicDir && existsSync(resolve(publicDir, relative(dir, file)))) continue
    const twin = entry.name === "index.html" ? `${entry.parentPath}.html` : resolve(file.slice(0, -".html".length), "index.html")
    if (existsSync(twin)) continue
    mkdirSync(dirname(twin), { recursive: true })
    copyFileSync(file, twin)
  }
}

export interface FrameworkHost {
  /**
   * The ViteHub plugins for the framework's Vite config. They run in dev and are off in the framework's build.
   * `dev: false` also turns them off in a dev server that the framework starts inside a build. `service: true` is for a
   * framework whose `ssr` environment has a fetch entry that Nitro serves in dev.
   */
  plugins: (input?: { base?: FrameworkBase, dev?: boolean, service?: boolean }) => PluginOption
  /** The root of the app, known when Vite resolved the config. */
  root: () => string
  /**
   * The top-level entries of the Vite `plugins` option other than the one that holds the ViteHub plugins. When the
   * framework's plugin brings ViteHub, as an adapter does, these are the app's own plugins.
   */
  pluginsBeside: () => PluginOption[]
  /**
   * Phase two. `entry` is a file that exports `{ fetch }`. `base` is the framework's base path, such as `/docs`: Nitro
   * serves its routes, `server/api`, Auth and `publicDir` below it. `plugins` are the app's own Vite plugins, never the
   * framework's: a framework plugin builds the framework again.
   */
  buildServer: (input: { base?: string, entry: string, publicDir: string, prerenderDir?: string, plugins?: PluginOption[] }) => Promise<void>
}

export function frameworkHost(options: ViteHubOptions = {}): FrameworkHost {
  let resolved: ResolvedConfig | undefined
  let building = false
  let beside: PluginOption[] = []
  let hub: Promise<ContributingPlugin[]> = Promise.resolve([])
  const answering = new Map<Plugin, Promise<void>>()
  const configured = (plugin: Plugin, config: ResolvedConfig) => {
    const hook = typeof plugin.configResolved === "function" ? plugin.configResolved : plugin.configResolved?.handler
    // SAFETY: the plugin is off in this build, so Vite gives it no context; a ViteHub `configResolved` reads only the config.
    if (!answering.has(plugin)) answering.set(plugin, Promise.resolve(hook?.call({} as never, config)))
    return answering.get(plugin)
  }
  const builds = (environment: Environment) => environment.mode === "build" && environment.config.consumer === "server"

  const phaseOne: Plugin = {
    name: "vite-hub/framework-build",
    enforce: "pre",
    async config(config, env) {
      building = env.command === "build"
      if (building) {
        const project = { ...config, root: resolve(config.root ?? ".") }
        const { resolved: application } = await resolveApplicationOptions(options, project, env)
        hub = flattenPlugins(viteHubPlugins(resolveProjectFeatures(application, project, env), false))
        answering.clear()
      }
      const entries = config.plugins ?? []
      const groups = await Promise.all(entries.map(entry => flattenPlugins([entry])))
      beside = entries.filter((_, index) => !groups[index]!.includes(phaseOne))
    },
    configResolved(config) {
      resolved = config
    },
    async buildStart() {
      if (building && resolved) claimPrerenderEnv(resolved.root, Object.assign({ VITEHUB_PRERENDER: "1" }, ...(await hub).map(plugin => plugin.vitehub?.frameworkPrerenderEnv?.())))
    },
    buildEnd(error) {
      if (error && resolved) releasePrerenderEnv(resolved.root)
    },
    resolveId: {
      order: "pre",
      async handler(id, importer, options) {
        if (this.environment.mode !== "build" || !resolved) return
        if (id.startsWith("#vitehub")) {
          for (const plugin of await hub) {
            const hook = plugin.resolveId
            if (!nitroRuntimeResolverNames.has(plugin.name) || typeof hook !== "object" || !filterMatches(hook, id)) continue
            await configured(plugin, resolved)
            const answer = await hook.handler.call(this, id, importer, options)
            if (answer) return answer
          }
        }
        if (!builds(this.environment)) return
        if (isSharedRuntimeImport(id)) return { id, external: true }
        if ((await hub).some(plugin => plugin.vitehub?.agent?.workflowModules?.serverInternal === id)) return { id, external: true }
      },
    },
    load: {
      filter: { id: /^\0/ },
      async handler(id, options) {
        for (const plugin of answering.keys()) {
          const hook = plugin.load
          const answer = typeof hook === "object" && filterMatches(hook, id) && await hook.handler.call(this, id, options)
          if (answer) return answer
        }
      },
    },
    transform: {
      filter: { id: /\.[cm]?[jt]s(?:[?#]|$)/i },
      async handler(code, id) {
        if (!builds(this.environment) || !resolved) return
        const transform = (await hub).find(plugin => plugin.vitehub?.agent?.transformAgentDefinition)?.vitehub?.agent?.transformAgentDefinition
        return await transform?.(code, id, {
          root: resolved.root,
          resolve: async (specifier, importer) => (await this.resolve(specifier, importer, { skipSelf: true }))?.id,
        })
      },
    },
  }

  return {
    plugins: ({ base, dev = true, service = false }: NonNullable<Parameters<FrameworkHost["plugins"]>[0]> = {}) => [dev && frameworkDevPlugin({ base, service }), phaseOne, hub = gated(vitehub(options), env => env.command === "serve" && dev)],
    root: () => resolved?.root ?? process.cwd(),
    pluginsBeside: () => beside,
    async buildServer(input) {
      if (!resolved) throw viteHubErrorDiagnostics.VITE_HUB_FRAMEWORK_BUILD_NO_CONFIG()
      releasePrerenderEnv(resolved.root)
      if (input.prerenderDir) {
        writeBothPageFiles(input.prerenderDir)
        cpSync(input.prerenderDir, input.publicDir, { recursive: true })
      }
      const own = (await flattenPlugins(input.plugins ?? [])).map(plugin => ({ ...plugin }))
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
          ...input.base && !resolved.nitro?.baseURL ? { baseURL: input.base } : {},
          services: { ssr: { entry: input.entry } },
          publicAssets: [{ dir: input.publicDir, baseURL: "/" }],
        }),
      }
      const builder = await createBuilder(config)
      await builder.buildApp()
    },
  }
}

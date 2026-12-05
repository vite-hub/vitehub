import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, resolve, sep } from "node:path"

import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { resolveViteHubProjectRoot, viteHubGeneratedCodeRoot, viteHubGeneratedOwner, VITEHUB_PROJECT_ROOT } from "@vite-hub/internal/build/vite"

import type { Nitro } from "nitro/types"
import type { ConfigEnv, Plugin, UserConfig } from "vite"

async function writeIfChanged(file: string, contents: string): Promise<void> {
  if (await readFile(file, "utf8").catch(() => undefined) === contents) return
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, contents, "utf8")
}

type ViteHubUserConfig = UserConfig & { [VITEHUB_PROJECT_ROOT]?: string, nitro?: Record<string, unknown> }

/** What a generated Nitro module can depend on: the Vite command, the user config, and the project root. */
export interface GeneratedNitroContext {
  env: ConfigEnv
  config: ViteHubUserConfig
  projectRoot: string
}

type RenderGenerated = (context: GeneratedNitroContext) => string

interface GeneratedNitroPluginOptions {
  position?: "start" | "end"
  types?: (config: UserConfig) => string
  configure?: (nitro: Record<string, unknown>, env: ConfigEnv) => void
  errorHandler?: RenderGenerated
  when?: (projectRoot: string) => boolean
}

function projectRootOf(config: ViteHubUserConfig): string {
  return typeof config[VITEHUB_PROJECT_ROOT] === "string"
    ? resolve(config[VITEHUB_PROJECT_ROOT])
    : resolveViteHubProjectRoot(config.root || process.cwd())
}

function generatedNitroDirectory(config: ViteHubUserConfig): string {
  return resolve(viteHubGeneratedCodeRoot(projectRootOf(config), viteHubGeneratedOwner(config)), "nitro")
}

function registerErrorHandler(config: Record<string, unknown>, file: string, position: "first" | "dev-before-default"): void {
  const handler = sep === "\\" ? file.replaceAll("\\", "/") : file
  const modules = Array.isArray(config.modules) ? config.modules : []
  config.modules = [...modules, (nitro: Nitro) => {
    nitro.hooks.hook("build:before", () => {
      if (position === "dev-before-default" && !nitro.options.dev) return
      const handlers = [nitro.options.errorHandler].flat().filter(entry => entry !== handler)
      if (position === "first") handlers.unshift(handler)
      else handlers.splice(-1, 0, handler)
      nitro.options.errorHandler = handlers
    })
  }]
}

/** Write a Nitro plugin under the `nitro` folder of the generated code root that the process owns, and register it with Nitro. */
export function generatedNitroPlugin(name: string, file: string, render: RenderGenerated, options: GeneratedNitroPluginOptions = {}): Plugin {
  return {
    name,
    async config(config, env) {
      // SAFETY: ViteHub and Nitro extend Vite's user config with these documented top-level keys.
      const viteConfig = config as ViteHubUserConfig
      const projectRoot = projectRootOf(viteConfig)
      if (options.when && !options.when(projectRoot)) return
      const plugin = resolve(generatedNitroDirectory(viteConfig), file)
      const context = { env, config: viteConfig, projectRoot }
      await writeIfChanged(plugin, render(context))
      if (options.types) {
        const declaration = resolve(viteHubGeneratedCodeRoot(projectRoot), "nitro", file.replace(/\.mjs$/, "-types.d.ts"))
        await writeIfChanged(declaration, options.types(config))
      }
      const kit = createNitroServerKit(viteConfig.nitro)
      kit.addPlugin(plugin, options.position)
      if (options.errorHandler) {
        const handler = plugin.replace(/\.mjs$/, "-handler.mjs")
        await writeIfChanged(handler, options.errorHandler(context))
        registerErrorHandler(kit.config, handler, "dev-before-default")
      }
      options.configure?.(kit.config, env)
      viteConfig.nitro = kit.config
    },
  }
}

export function generatedNitroErrorHandler(name: string, file: string, render: RenderGenerated): Plugin {
  return {
    name,
    async config(config, env) {
      // SAFETY: ViteHub and Nitro extend Vite's user config with these documented top-level keys.
      const viteConfig = config as ViteHubUserConfig
      const handler = resolve(generatedNitroDirectory(viteConfig), file)
      await writeIfChanged(handler, render({ env, config: viteConfig, projectRoot: projectRootOf(viteConfig) }))
      const kit = createNitroServerKit(viteConfig.nitro)
      registerErrorHandler(kit.config, handler, "first")
      viteConfig.nitro = kit.config
    },
  }
}

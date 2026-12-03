import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { createCliDiscoveryNitroCloser, createNuxtConfigImport, rethrowCliViteImportError, viteCliProjectConfig } from "@vite-hub/internal/cli"
import { loadAllEnv } from "@vite-hub/internal/vite-stage"

import type { NuxtServerDirOptions } from "@vite-hub/internal/build/vite"
import type { ConfigEnv, InlineConfig, ResolvedConfig } from "vite"

const configExtensions = ["js", "mjs", "cjs", "ts", "mts", "cts"]

export function hasConfig(rootDir: string, name: string): boolean {
  return configExtensions.some(extension => existsSync(join(rootDir, `${name}.config.${extension}`)))
}

type ResolveViteConfig = (
  inlineConfig: InlineConfig,
  command: ConfigEnv["command"],
  mode: string,
) => Promise<Pick<ResolvedConfig, "plugins" | "root"> & Partial<Pick<ResolvedConfig, "configFileDependencies">>>

type LoadNuxt = (options: {
  cwd: string
  dev: boolean
  dotenv?: false
  envName?: string
  import?: (id: string) => Promise<unknown>
  overrides: { dev?: boolean, devtools: { enabled: false }, vite?: { mode: string }, vitehubCliDiscovery: true, vitehubNodeTest?: true }
  ready: true
}) => Promise<{
  close?: () => Promise<void> | void
  options: {
    _layers?: readonly { config: { rootDir?: string } }[]
    rootDir?: string
    vite?: InlineConfig
  }
}>

type LoadNuxtConfig = (
  options: Pick<Parameters<LoadNuxt>[0], "cwd" | "dotenv" | "envName" | "import"> & Partial<Pick<Parameters<LoadNuxt>[0], "dev" | "overrides">>,
) => Promise<Awaited<ReturnType<LoadNuxt>>["options"] & NuxtServerDirOptions>

type NuxtKit = {
  loadNuxt: LoadNuxt
  loadNuxtConfig: LoadNuxtConfig
  writeTypes: (nuxt: Awaited<ReturnType<LoadNuxt>>) => Promise<void>
}

function resolveNuxtKitPath(rootDir: string): string {
  return createRequire(join(rootDir, "package.json")).resolve("nuxt/kit")
}

export function resolveNuxtKitUrl(rootDir: string): string {
  return pathToFileURL(resolveNuxtKitPath(rootDir)).href
}

export async function resolveNuxtKit(rootDir: string): Promise<NuxtKit> {
  // SAFETY: nuxt/kit owns these public config loaders and require.resolve selects that installed module.
  return await import(resolveNuxtKitUrl(rootDir)) as NuxtKit
}

async function defaultResolveViteConfig(
  inlineConfig: InlineConfig,
  command: ConfigEnv["command"],
  mode: string,
): Promise<Pick<ResolvedConfig, "configFileDependencies" | "plugins" | "root">> {
  const { resolveConfig } = await import("vite").catch((error: unknown) => rethrowCliViteImportError(error, import.meta.filename))
  const nitro = createCliDiscoveryNitroCloser()
  try {
    const { root, ...rest } = inlineConfig
    const project = root && inlineConfig.configFile === undefined ? viteCliProjectConfig(root) : undefined
    const config: InlineConfig = project ? { ...rest, ...project, plugins: [...rest.plugins ?? [], ...project.plugins] } : inlineConfig
    return await resolveConfig({ ...config, plugins: [...config.plugins ?? [], nitro.plugin] }, command, mode)
  }
  finally {
    await nitro.close()
  }
}

export async function loadViteHubCliConfig(
  rootDir: string,
  command: ConfigEnv["command"] = "serve",
  mode?: string,
  dependencies: {
    loadNuxt?: LoadNuxt
    loadNuxtConfig?: LoadNuxtConfig
    resolveViteConfig?: ResolveViteConfig
    prepareNuxtTypes?: boolean
    nodeTest?: boolean
  } = {},
): Promise<Pick<ResolvedConfig, "plugins" | "root"> & { inputs: string[], vitehubConfigResolved: true }> {
  const resolvedMode = mode ?? (command === "build" ? "production" : "development")
  const markers = dependencies.nodeTest ? { vitehubCliDiscovery: true, vitehubNodeTest: true } as const : { vitehubCliDiscovery: true } as const
  const resolveViteConfig = dependencies.resolveViteConfig ?? defaultResolveViteConfig
  if (!hasConfig(rootDir, "nuxt")) {
    // SAFETY: vitehubCliDiscovery is an internal marker consumed by ViteHub's plugin before Vite reads the config.
    const config = await resolveViteConfig({ root: rootDir, ...markers } as InlineConfig, command, resolvedMode)
    return { ...config, inputs: config.configFileDependencies ?? [], vitehubConfigResolved: true }
  }

  const loadNuxt = dependencies.loadNuxt ?? (await resolveNuxtKit(rootDir)).loadNuxt
  const importConfig = dependencies.loadNuxt ? undefined : await createNuxtConfigImport(rootDir, resolveNuxtKitPath(rootDir))
  const options: Parameters<LoadNuxt>[0] = {
    cwd: rootDir,
    dev: command === "serve",
    ...(importConfig ? { import: importConfig.import } : {}),
    // Nuxt reads `$development` and `$production` from NODE_ENV, which `nuxt dev` and `nuxt build` set and a CLI command
    // does not. Without it, discovery would resolve another config than the dev server and rewrite its generated files.
    envName: resolvedMode,
    overrides: { devtools: { enabled: false }, ...(mode ? { vite: { mode } } : {}), ...markers },
    ready: true,
  }
  if (mode) {
    // Resolve directories without loading the project .env or installing modules first.
    const loadNuxtConfig = dependencies.loadNuxtConfig ?? (await resolveNuxtKit(rootDir)).loadNuxtConfig
    const config = await loadNuxtConfig({ ...options, dotenv: false, overrides: { ...options.overrides, dev: options.dev } })
    const nuxtRoot = config.rootDir || rootDir
    const viteRoot = resolve(nuxtRoot, config.vite?.root || nuxtRoot)
    const envDir = config.vite?.envDir === false ? false : resolve(viteRoot, config.vite?.envDir || ".")
    const { loadEnv } = await import("vite")
    Object.assign(process.env, loadAllEnv(loadEnv, mode, envDir))
    options.dotenv = false
  }
  const nuxt = await loadNuxt(options)
  try {
    if (dependencies.prepareNuxtTypes) await (await resolveNuxtKit(rootDir)).writeTypes(nuxt)
    const nuxtRoot = nuxt.options.rootDir || rootDir
    const viteRoot = resolve(nuxtRoot, typeof nuxt.options.vite?.root === "string" ? nuxt.options.vite.root : nuxtRoot)
    // SAFETY: vitehubCliDiscovery is an internal marker consumed by ViteHub's plugin before Vite reads the config.
    const config = await resolveViteConfig({
      ...nuxt.options.vite,
      configFile: false,
      root: viteRoot,
      ...markers,
    } as InlineConfig, command, resolvedMode)
    const layers = (nuxt.options._layers ?? []).flatMap(layer => layer.config.rootDir ? [layer.config.rootDir] : [])
    return { ...config, inputs: [...layers, ...config.configFileDependencies ?? [], ...importConfig?.files ?? []], vitehubConfigResolved: true }
  }
  finally {
    await nuxt.close?.()
  }
}

import { randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { resolve } from "node:path"

import { createNoExternalAddition, isServerEnvironment, resolveViteHubProjectRoot, viteHubNitroCodeDir, VITEHUB_GENERATED_ROOT } from "@vite-hub/internal/build/vite"
import { writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { isRecord } from "@vite-hub/internal/object"
import { isLinguiTemplateTransform, linguiTemplateTransform } from "@lingui/vue/compiler"
import MagicString from "magic-string"

import { compileMessages } from "./catalogs.ts"
import { i18nErrorDiagnostics } from "./errors.ts"
import { createLinguiConfig, recordsRoot } from "./lingui.ts"
import { localeHeader, resolveI18nLocaleConfig } from "./locales.ts"
import { transformMacros } from "./macros.ts"
import { addMessage, allMessages, extractFileMessages, manifestFile, mayContainMessages, mergeMessages, scanMessages } from "./manifest.ts"
import { readRecords } from "./records.ts"

import type { LinguiConfigNormalized } from "@lingui/conf"
import type { ViteHubCliPluginMetadata } from "@vite-hub/internal/cli"
import type { ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { Plugin, ResolvedConfig, UserConfig } from "vite"
import type { I18nLocaleConfig, I18nOptions } from "./locales.ts"
import type { I18nManifest, SourceMessages } from "./manifest.ts"
import type { TranslationRecords } from "./records.ts"

const packageName = "@vite-hub/i18n"
const pluginName = "@vite-hub/i18n/vite"
const clientModule = "virtual:vite-hub/i18n/client"
const resolvedClientModule = `\0${clientModule}`
const catalogModule = "virtual:vite-hub/i18n/catalog/"
const resolvedCatalogModule = `\0${catalogModule}`
const catalogMarker = (locale: string) => `__VITEHUB_I18N_CATALOG_${locale}__`
const catalogMarkerRe = /"__VITEHUB_I18N_CATALOG_([\w-]+)__"/g
const buildMessagesModule = "virtual:vite-hub/i18n/build-messages"
const resolvedBuildMessagesModule = `\0${buildMessagesModule}`
const clientIdsMarker = "__VITEHUB_I18N_CLIENT_IDS__"
const sourcesMarker = "__VITEHUB_I18N_SOURCES__"
const generatedPlugin = "nitro/i18n/plugin.mjs"
const generatedRoute = "nitro/i18n/catalog.mjs"
const liveRoute = "/_vitehub/i18n"
const generatedMessages = "i18n/messages.mjs"
const mergeNoExternal = createNoExternalAddition(packageName)

const sourceRe = /\.(?:vue|[cm]?[jt]sx?)(?:\?.*)?$/
const recordRe = /[\\/]locales[\\/][^\\/]+[\\/]segments[\\/][\da-f]{2}[\\/][\da-f]{16}\.json$/
const nodeModulesRe = /[\\/]node_modules[\\/]/
const otherFormQueryRe = /[?&](?:raw|url|inline|worker|sharedworker)(?:&|=|$)|[?&]type=style(?:&|$)/

export interface I18nVitePluginOptions extends Partial<I18nOptions> {
  /** Folder that holds `locales/`. Defaults to the ViteHub project root. */
  projectRoot?: string
}

interface InternalOptions extends I18nVitePluginOptions {
  importBase?: string
}

export type I18nVitePlugin = Plugin & { vitehub: ViteHubCliPluginMetadata & ViteHubInspectionPluginMetadata }

type ViteHubConfig = (UserConfig | ResolvedConfig) & { i18n?: I18nOptions, nitro?: unknown, [VITEHUB_GENERATED_ROOT]?: string }

interface VueBuildInventory {
  clientIds: string[]
  sources: SourceMessages
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(entry => typeof entry === "string")
}

function isVueBuildInventory(value: unknown): value is VueBuildInventory {
  return isRecord(value)
    && isStringArray(value.clientIds)
    && isRecord(value.sources)
    && Object.values(value.sources).every(source => isRecord(source)
      && typeof source.message === "string"
      && typeof source.hash === "string"
      && isStringArray(source.origins)
      && (source.context === undefined || typeof source.context === "string")
      && (source.comments === undefined || isStringArray(source.comments)))
}

function withLocaleHeader(varies: unknown): string[] {
  const names = Array.isArray(varies) ? varies.filter((name): name is string => typeof name === "string") : []
  return names.some(name => name.toLowerCase() === localeHeader) ? names : [...names, localeHeader]
}

function i18nCacheNitroModule(nitro: {
  options: { builder?: string | false, cache?: unknown, routeRules?: unknown }
  hooks: { hook: (name: "build:before" | "build:config" | "build:reload", callback: () => void) => void }
}): void {
  const cache = isRecord(nitro.options.cache) ? nitro.options.cache : nitro.options.cache = {}
  const defaults = isRecord(cache.defaults) ? cache.defaults : cache.defaults = {}
  defaults.varies = withLocaleHeader(defaults.varies)
  const varyRouteRules = () => {
    const rules = isRecord(nitro.options.routeRules) ? Object.values(nitro.options.routeRules) : []
    for (const rule of rules) {
      if (isRecord(rule) && isRecord(rule.cache) && rule.cache.varies !== undefined) rule.cache.varies = withLocaleHeader(rule.cache.varies)
    }
  }
  varyRouteRules()
  nitro.hooks.hook(nitro.options.builder === false ? "build:before" : "build:config", varyRouteRules)
  nitro.hooks.hook("build:reload", varyRouteRules)
}

function renderNitroPlugin(importBase: string, messagesFile: string, workspace: string | undefined): string {
  const workspaceImport = importBase.replace(/i18n$/, "workspace")
  return [
    `import { definePlugin } from "nitro"`,
    `import { useRequest } from "nitro/context"`,
    `import { installI18nServer } from ${JSON.stringify(`${importBase}/server`)}`,
    `import { config, messages } from ${JSON.stringify(messagesFile)}`,
    ...(workspace
      ? [
          `import { clientIds, sources } from ${JSON.stringify(buildMessagesModule)}`,
          `import { useWorkspace } from ${JSON.stringify(workspaceImport)}`,
        ]
      : []),
    "",
    "export default definePlugin((nitroApp) => {",
    "  installI18nServer(nitroApp, {",
    "    config,",
    "    messages,",
    "    current: () => {",
    "      try { return useRequest() }",
    "      catch { return undefined }",
    "    },",
    ...(workspace
      ? [`    workspace: { name: ${JSON.stringify(workspace)}, open: mode => useWorkspace(${JSON.stringify(workspace)}, { mode }), clientIds, sources },`]
      : []),
    "  })",
    "})",
    "",
  ].join("\n")
}

function renderCatalogRoute(importBase: string): string {
  return [
    `import { i18nCatalogResponse } from ${JSON.stringify(`${importBase}/server`)}`,
    "",
    "export default event => i18nCatalogResponse(event.req)",
    "",
  ].join("\n")
}

function renderClientModule(importBase: string, locale: I18nLocaleConfig, live: boolean): string {
  const loaders = locale.locales.map(entry => `    ${JSON.stringify(entry)}: () => import(${JSON.stringify(`${catalogModule}${entry}`)}),`)
  return [
    `import { configureI18n } from ${JSON.stringify(`${importBase}/runtime`)}`,
    "",
    "configureI18n({",
    `  locales: ${JSON.stringify(locale.locales)},`,
    `  sourceLocale: ${JSON.stringify(locale.sourceLocale)},`,
    `  cookie: ${JSON.stringify(locale.cookie)},`,
    ...(live ? [`  live: ${JSON.stringify(liveRoute)},`] : []),
    "  catalogs: {",
    ...loaders,
    "  },",
    "})",
    "",
  ].join("\n")
}

function assertWorkspaceDefined(workspace: string, plugins: readonly Plugin[]): void {
  const api: { getWorkspaces?: () => Array<{ name: string }> } | undefined = plugins.find(entry => entry.name === "@vite-hub/workspace/vite")?.api
  const workspaces = api?.getWorkspaces?.().map(entry => entry.name)
  if (workspaces?.includes(workspace)) return
  throw i18nErrorDiagnostics.I18N_UNKNOWN_WORKSPACE({ workspace, workspaces })
}

function replaceChunk(code: string, pattern: RegExp, replacement: (match: RegExpExecArray) => string): { code: string, map: ReturnType<MagicString["generateMap"]> } {
  const output = new MagicString(code)
  for (const match of code.matchAll(pattern)) {
    output.overwrite(match.index, match.index + match[0].length, replacement(match))
  }
  return { code: output.toString(), map: output.generateMap({ hires: "boundary" }) }
}

/** Vite plugin of ViteHub i18n. `vitehub({ i18n })` and `vite-hub/nuxt` add it for you. */
export function hubI18n(options: I18nVitePluginOptions = {}): I18nVitePlugin {
  const importBase = (options as InternalOptions).importBase ?? packageName
  let configured: I18nVitePluginOptions = options
  let projectRoot: string | undefined
  let codeDir = ".vitehub"
  let vueInventoryFile: string | undefined
  let locale: I18nLocaleConfig | undefined
  let lingui: LinguiConfigNormalized | undefined
  let isProduction = false
  let isBuild = false
  let plugins: readonly Plugin[] = []
  const manifest: I18nManifest = { environments: {} }
  const moduleMessages = new Map<string, Map<string, SourceMessages>>()
  const nitroMessages = new Map<string, SourceMessages>()
  const extractedFiles = new Map<string, { source: string, promise: Promise<SourceMessages> }>()
  const vueSourceReads = new Map<string, Promise<string | undefined>>()
  const scriptSourceReads = new Map<string, { code: string, promise: Promise<string | undefined> }>()
  let manifestWrite = Promise.resolve()
  let serverWrite = Promise.resolve()
  let buildRecords: Promise<Record<string, TranslationRecords>> | undefined
  let buildRecordsFromConfig = false
  const browserEnvironments = new Set<string>()
  const builtClientIds = (): string[] => [...new Set([...browserEnvironments].flatMap(name => Object.keys(manifest.environments[name] ?? {})))].sort()
  const buildInventory = (): VueBuildInventory => ({ clientIds: builtClientIds(), sources: allMessages(manifest) })
  const readVueInventory = async (): Promise<VueBuildInventory> => {
    if (!vueInventoryFile) return buildInventory()
    try {
      const inventory: unknown = JSON.parse(await readFile(vueInventoryFile, "utf8"))
      if (!isVueBuildInventory(inventory)) throw i18nErrorDiagnostics.I18N_INVALID_BUILD_INVENTORY({ file: vueInventoryFile })
      return inventory
    }
    catch (error) {
      if (error instanceof SyntaxError) throw i18nErrorDiagnostics.I18N_INVALID_BUILD_INVENTORY({ file: vueInventoryFile, cause: error })
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      return buildInventory()
    }
  }

  const setup = (config: ViteHubConfig): void => {
    codeDir = viteHubNitroCodeDir(config)
    configured = { ...options, ...config.i18n }
    projectRoot = resolveViteHubProjectRoot(config.root || process.cwd(), { projectRoot: configured.projectRoot })
    const generatedRoot = config[VITEHUB_GENERATED_ROOT]
    vueInventoryFile = configured.workspace && generatedRoot ? resolve(generatedRoot, "i18n/vue-messages.json") : undefined
    locale = resolveI18nLocaleConfig({ locales: configured.locales ?? [], cookie: configured.cookie })
    lingui = createLinguiConfig({ rootDir: projectRoot, locale, importBase })
  }

  const readAllRecords = async (): Promise<Record<string, TranslationRecords>> => {
    if (!projectRoot || !locale) return {}
    const root = recordsRoot(projectRoot)
    const entries = await Promise.all(locale.locales.map(async entry =>
      [entry, entry === locale!.sourceLocale ? {} : (await readRecords(root, entry)).records] as const))
    return Object.fromEntries(entries)
  }

  const getBuildRecords = (): Promise<Record<string, TranslationRecords>> => buildRecords ??= readAllRecords()

  const readVueSource = (file: string): Promise<string | undefined> => {
    if (!isBuild) return readFile(file, "utf8").catch(() => undefined)
    let pending = vueSourceReads.get(file)
    if (!pending) {
      pending = readFile(file, "utf8").catch(() => undefined)
      vueSourceReads.set(file, pending)
    }
    return pending
  }

  const readScriptSource = (file: string, code: string): Promise<string | undefined> => {
    if (!isBuild) return readFile(file, "utf8").catch(() => undefined)
    const cached = scriptSourceReads.get(file)
    if (cached?.code === code) return cached.promise
    const promise = readFile(file, "utf8").catch(() => undefined)
    scriptSourceReads.set(file, { code, promise })
    return promise
  }

  const writeServerFiles = (): Promise<void> => {
    serverWrite = serverWrite.catch(() => {}).then(async () => {
      if (!projectRoot || !locale || !lingui) return
      const messagesFile = resolve(projectRoot, codeDir, generatedMessages)
      const records = isBuild ? await getBuildRecords() : await readAllRecords()
      const messages = Object.fromEntries(locale.locales.map(entry => [entry, compileMessages(records[entry] ?? {})]))
      await writeFileIfChanged(messagesFile, [
        `export const config = ${JSON.stringify({ ...locale, catalogs: {} })}`,
        `export const messages = ${JSON.stringify(messages)}`,
        "",
      ].join("\n"))
      await writeFileIfChanged(resolve(projectRoot, codeDir, generatedPlugin), renderNitroPlugin(importBase, messagesFile, configured.workspace))
      if (configured.workspace) await writeFileIfChanged(resolve(projectRoot, codeDir, generatedRoute), renderCatalogRoute(importBase))
    })
    return serverWrite
  }

  const resolveLingui = (rootDir: string): LinguiConfigNormalized => lingui ?? createLinguiConfig({
    rootDir: resolveViteHubProjectRoot(rootDir, { projectRoot: configured.projectRoot }),
    locale: resolveI18nLocaleConfig({ locales: configured.locales ?? [], cookie: configured.cookie }),
    importBase,
  })

  const extractCachedMessages = (file: string, source: string, config: LinguiConfigNormalized): Promise<SourceMessages> | undefined => {
    if (!mayContainMessages(file, source, config)) {
      extractedFiles.delete(file)
      return undefined
    }
    const cached = extractedFiles.get(file)
    if (cached?.source === source) return cached.promise
    const promise = extractFileMessages(file, source, config).then((extracted) => {
      const messages: SourceMessages = {}
      for (const message of extracted) addMessage(messages, message, config.rootDir)
      return messages
    })
    const entry = { source, promise }
    extractedFiles.set(file, entry)
    promise.catch(() => {
      if (extractedFiles.get(file) === entry) extractedFiles.delete(file)
    })
    return promise
  }

  const inspectionRoot = (): string => projectRoot ?? resolveViteHubProjectRoot(process.cwd(), { projectRoot: configured.projectRoot })

  return {
    name: pluginName,
    enforce: "post",
    sharedDuringBuild: true,
    vitehub: {
      cli: async () => {
        const { createI18nCliContributor } = await import("./cli.ts")
        return createI18nCliContributor(resolveLingui, () => configured.workspace)
      },
      inspect: () => ({
        definitions: [{
          kind: "i18n",
          label: "Locales",
          list: async () => {
            const { inspectI18n } = await import("./inspect.ts")
            const status = await inspectI18n(resolveLingui(inspectionRoot()))
            return status.locales.map(entry => ({
              fields: [
                { label: "Messages", value: String(entry.messages) },
                { label: "Translated", value: String(entry.translated) },
                { label: "Missing", value: String(entry.missing) },
                { label: "Unused", value: String(entry.unused) },
              ],
              file: entry.folder || manifestFile,
              name: entry.source ? `${entry.locale} (source)` : entry.locale,
              source: "locales",
            }))
          },
        }],
        providerOutput: [
          {
            description: "Compiled translations that the server loads",
            owner: "i18n",
            path: resolve(inspectionRoot(), codeDir, generatedMessages),
          },
          {
            description: "Source messages of the last build, by environment",
            owner: "i18n",
            path: resolve(inspectionRoot(), manifestFile),
          },
        ],
      }),
    },
    config: {
      order: "pre",
      async handler(config, env) {
        const viteHubConfig = config as ViteHubConfig
        isBuild = env?.command === "build"
        buildRecords = undefined
        buildRecordsFromConfig = isBuild
        vueSourceReads.clear()
        scriptSourceReads.clear()
        setup(viteHubConfig)
        await writeServerFiles()
        const kit = createNitroServerKit(viteHubConfig.nitro)
        kit.addPlugin(resolve(projectRoot!, codeDir, generatedPlugin), "start")
        if (configured.workspace) kit.addHandler({ route: `${liveRoute}/:file`, method: "GET", handler: resolve(projectRoot!, codeDir, generatedRoute) })
        const nitro = kit.config as Record<string, unknown> & { experimental?: Record<string, unknown> }
        nitro.experimental = { ...nitro.experimental, asyncContext: true }
        const modules = Array.isArray(nitro.modules) ? nitro.modules : []
        if (!modules.includes(i18nCacheNitroModule)) nitro.modules = [...modules, i18nCacheNitroModule]
        viteHubConfig.nitro = nitro
        return {
          optimizeDeps: { exclude: [packageName, "vite-hub/i18n"], include: [`${packageName} > @lingui/core`] },
        }
      },
    },
    configResolved(config) {
      isProduction = config.isProduction
      plugins = config.plugins
      const vue = config.plugins.find(plugin => plugin.name === "vite:vue") as (Plugin & { api?: { options?: VueOptions } }) | undefined
      if (vue?.api?.options) installTemplateTransform(vue.api.options, isProduction)
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return { resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) } }
    },
    buildStart() {
      vueSourceReads.clear()
      scriptSourceReads.clear()
      if (buildRecordsFromConfig) buildRecordsFromConfig = false
      else buildRecords = undefined
      if (configured.workspace) assertWorkspaceDefined(configured.workspace, plugins)
    },
    resolveId(id) {
      if (id === clientModule) return resolvedClientModule
      if (id === buildMessagesModule) return resolvedBuildMessagesModule
      if (id.startsWith(catalogModule)) return `\0${id}`
    },
    async load(id) {
      if (!projectRoot || !locale) return
      if (id === resolvedClientModule) return renderClientModule(importBase, locale, Boolean(configured.workspace))
      if (id === resolvedBuildMessagesModule) {
        if (isBuild && !this.environment && !vueInventoryFile) {
          const { clientIds, sources } = buildInventory()
          return `export const clientIds = ${JSON.stringify(clientIds)}\nexport const sources = ${JSON.stringify(sources)}\n`
        }
        if (isBuild) return `export const clientIds = ${JSON.stringify(clientIdsMarker)}\nexport const sources = ${JSON.stringify(sourcesMarker)}\n`
        return `export const clientIds = null\nexport const sources = ${JSON.stringify(lingui ? await scanMessages(lingui) : {})}\n`
      }
      if (!id.startsWith(resolvedCatalogModule)) return
      const entry = locale.locales.find(candidate => candidate === id.slice(resolvedCatalogModule.length))
      if (!entry) return
      if (isBuild) return `export const messages = ${JSON.stringify(catalogMarker(entry))}\n`
      const records = entry === locale.sourceLocale ? {} : (await readRecords(recordsRoot(projectRoot), entry)).records
      return `export const messages = ${JSON.stringify(compileMessages(records))}\n`
    },
    transform: {
      filter: { id: { include: [sourceRe], exclude: [nodeModulesRe, otherFormQueryRe] } },
      async handler(code, id, options) {
        if (!lingui || nodeModulesRe.test(id) || otherFormQueryRe.test(id) || !sourceRe.test(id)) return
        if (!this.environment) {
          if (!options?.ssr) return
          const transformed = await transformMacros(code, id, lingui, importBase, "all", { macroImportsOnly: true })
          if (isBuild && vueInventoryFile && transformed) {
            const file = id.split("?")[0]!
            const source = file.endsWith(".vue")
              ? (await readVueSource(file)) ?? code
              : /\.[cm]?tsx?$/.test(file)
                ? (await readScriptSource(file, code)) ?? code
                : code
            const messages = await extractCachedMessages(file, source, lingui)
            if (messages && Object.keys(messages).length > 0) nitroMessages.set(id, messages)
            else nitroMessages.delete(id)
          }
          return transformed
        }
        const server = this.environment.config.consumer === "server"
        if (isBuild) {
          const file = id.split("?")[0]!
          if (!server) browserEnvironments.add(this.environment.name)
          let messages: SourceMessages | undefined
          if (file.endsWith(".vue")) {
            const source = await readVueSource(file)
            messages = source ? await extractCachedMessages(file, source, lingui) : undefined
          }
          else if (mayContainMessages(file, code, lingui)) {
            const source = /\.[cm]?tsx?$|\.jsx$/.test(file) ? (await readScriptSource(file, code)) ?? code : code
            messages = await extractCachedMessages(file, source, lingui)
          }
          else {
            extractedFiles.delete(file)
          }
          let modules = moduleMessages.get(this.environment.name)
          if (messages && Object.keys(messages).length > 0) {
            if (!modules) moduleMessages.set(this.environment.name, modules = new Map())
            modules.set(id, messages)
          }
          else {
            modules?.delete(id)
          }
        }
        return transformMacros(code, id, lingui, importBase, isProduction && !server ? "id-only" : "all")
      },
    },
    renderStart() {
      const modules = moduleMessages.get(this.environment.name)
      const active = new Set(this.getModuleIds())
      const sources: SourceMessages[] = []
      for (const [id, messages] of modules ?? []) {
        if (!active.has(id)) {
          modules!.delete(id)
          continue
        }
        sources.push(messages)
      }
      manifest.environments[this.environment.name] = mergeMessages(sources)
    },
    async renderChunk(code) {
      if (code.includes(clientIdsMarker) || code.includes(sourcesMarker)) {
        const inventory = this.environment ? buildInventory() : await readVueInventory()
        if (!this.environment) {
          const active = new Set(this.getModuleIds())
          inventory.sources = mergeMessages([inventory.sources, ...[...nitroMessages].filter(([id]) => active.has(id)).map(([, messages]) => messages)])
        }
        const clientIds = JSON.stringify(inventory.clientIds)
        const sources = JSON.stringify(inventory.sources)
        return replaceChunk(code, new RegExp(`(["'])(${clientIdsMarker}|${sourcesMarker})\\1`, "g"), match => match[2] === clientIdsMarker ? clientIds : sources)
      }
      if (!this.environment || !code.includes("__VITEHUB_I18N_CATALOG_")) return
      const sources = manifest.environments[this.environment.name] ?? {}
      const records = await getBuildRecords()
      return replaceChunk(code, catalogMarkerRe, match => JSON.stringify(compileMessages(records[match[1]!] ?? {}, sources)))
    },
    async writeBundle() {
      if (!projectRoot) return
      const file = resolve(projectRoot, manifestFile)
      manifestWrite = manifestWrite.catch(() => {}).then(async () => {
        if (vueInventoryFile) await writeFileIfChanged(vueInventoryFile, `${JSON.stringify(buildInventory())}\n`)
        const temporary = `${file}.${randomUUID()}.tmp`
        try {
          await mkdir(resolve(file, ".."), { recursive: true })
          await writeFile(temporary, `${JSON.stringify(sortManifest(manifest), null, 2)}\n`, "utf8")
          await rename(temporary, file)
        }
        finally {
          await rm(temporary, { force: true })
        }
      })
      await manifestWrite
    },
    configureServer(server) {
      if (!projectRoot) return
      server.watcher.add(recordsRoot(projectRoot))
      server.watcher.on("all", async (_event, file) => {
        if (!recordRe.test(file)) return
        await writeServerFiles()
        const messagesFile = resolve(projectRoot!, codeDir, generatedMessages)
        for (const environment of Object.values(server.environments)) {
          const graph = environment.moduleGraph
          const modules = [
            ...(locale?.locales.map(entry => graph.getModuleById(`${resolvedCatalogModule}${entry}`)) ?? []),
            ...(graph.getModulesByFile(messagesFile) ?? []),
          ]
          for (const module of modules) if (module) graph.invalidateModule(module)
          environment.hot.send({ type: "full-reload" })
        }
      })
    },
  }
}

function sortManifest(manifest: I18nManifest): I18nManifest {
  const environments: Record<string, SourceMessages> = {}
  for (const name of Object.keys(manifest.environments).sort()) {
    const messages = manifest.environments[name]!
    environments[name] = Object.fromEntries(Object.keys(messages).sort().map(id => [id, messages[id]!]))
  }
  return { environments }
}

interface VueOptions {
  template?: { compilerOptions?: { nodeTransforms?: unknown[] } }
}

const templateTransformKey = Symbol.for("vite-hub.i18n.template-transform")

type NodeTransform = (node: unknown, context: { ssr?: boolean, inSSR?: boolean }) => unknown

function installTemplateTransform(vueOptions: VueOptions, isProduction: boolean): void {
  const template = vueOptions.template ??= {}
  const compilerOptions = template.compilerOptions ??= {}
  const nodeTransforms = compilerOptions.nodeTransforms ??= []
  if (nodeTransforms.some(transform => isLinguiTemplateTransform(transform) || (transform as { [templateTransformKey]?: true })[templateTransformKey])) return
  const browser = linguiTemplateTransform({ descriptorFields: isProduction ? "id-only" : "all" }) as NodeTransform
  const server = linguiTemplateTransform({ descriptorFields: "all" }) as NodeTransform
  const transform: NodeTransform = (node, context) => (context.ssr || context.inSSR ? server : browser)(node, context)
  nodeTransforms.push(Object.assign(transform, { [templateTransformKey]: true }))
}

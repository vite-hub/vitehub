import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { dirname, join, normalize, relative, resolve } from "node:path"

import { unwrapExpression, walk } from "@vite-hub/internal/build/ast-walk"
import { defaultCloudflareCompatibilityDate } from "@vite-hub/internal/build/cloudflare"
import {
  contributeProviderDeploymentOutput,
  createDefaultCloudflareOutputRoot,
  createProviderDeploymentOutputGenerationState,
  finalizeProviderDeploymentOutputs,
  useProviderOutputCatalog,
} from "@vite-hub/internal/build/deployment-output"
import { typeModuleSpecifier, writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { ownModule } from "@vite-hub/internal/build/paths"
import { summarizeDefinitions } from "@vite-hub/internal/inspect"
import { cloneRecord } from "@vite-hub/internal/object"
import {
  createNoExternalAddition,
  getDeploymentHost,
  isProductionBuild,
  isServerEnvironment,
  resolveViteHubProjectRoot,
  viteHubGeneratedOwner,
  shouldSkipViteProviderBuild,
  VITEHUB_SERVER_DIRS,
} from "@vite-hub/internal/build/vite"
import { resolveHost } from "@vite-hub/internal/hosting"
import { mergeNitroExternal } from "@vite-hub/internal/nitro-kit"

import { discoverBrowserDefinitions } from "./discovery.ts"
export { discoverBrowserDefinitions } from "./discovery.ts"

import type { ViteHubDefinitionSummary, ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { Plugin, ResolvedConfig } from "vite"
import type { BrowserHostDriver } from "./types.ts"
import { browserErrorDiagnostics } from "./error-diagnostics.ts"

export interface BrowserOptions {
  /** The Cloudflare Browser Run binding. */
  binding?: string
  /** Use the Cloudflare Browser Run binding in dev, not a local Chromium. */
  remote?: boolean
}

export type BrowserVitePlugin = Plugin & {
  api: {
    getConfig(): Required<BrowserOptions>
    /** The driver that this build gives Browser Definitions. */
    getDriver(): BrowserHostDriver
  }
  vitehub: ViteHubInspectionPluginMetadata
  nitro: { name: string, setup(nitro: { options: BrowserNitroOptions }): void }
}

interface BrowserNitroOptions {
  preset?: string
  dev?: boolean
  devServer?: { runner?: string }
  cloudflare?: unknown
  rollupConfig?: unknown
}

export interface BrowserInspectionOptions {
  projectRoot: string
  rootDir: string
  serverDirs?: string[]
}

/** Lists Browser Definitions as serializable inspection summaries. */
export function inspectBrowserDefinitions(options: BrowserInspectionOptions): ViteHubDefinitionSummary[] {
  return summarizeDefinitions(options.projectRoot, discoverBrowserDefinitions({
    rootDir: options.rootDir,
    serverDirs: options.serverDirs,
    serverRootDir: options.projectRoot,
  }), "browser")
}

const browserRegistryId = "#vitehub/browser/registry"
const browserRuntimeId = "#vitehub/browser/runtime"
const browserAvailabilityId = "#vitehub/browser/availability"
const resolvedBrowserAvailabilityId = `\0${browserAvailabilityId}`
const resolvedBrowserRegistryId = `\0${browserRegistryId}`
const resolvedBrowserRuntimeId = `\0${browserRuntimeId}`
const mergeNoExternal = createNoExternalAddition("@vite-hub/browser")
const browserWranglerConfigOwnership = {
  keys: ["browser"],
  arrays: {
    compatibility_flags: {
      preserveOnCleanup: true,
      values: ["nodejs_compat"],
    },
  },
}

function resolveOptions(options: BrowserOptions | false | undefined): Required<BrowserOptions> {
  const binding = options && options.binding || "BROWSER"
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(binding)) {
    throw browserErrorDiagnostics.BROWSER_B0001({ message: "[vitehub:browser] Browser binding must be a valid Cloudflare binding name." })
  }
  if (options && Object.hasOwn(options, "engine")) {
    throw browserErrorDiagnostics.BROWSER_B0002({ message: "[vitehub:browser] `browser: { engine }` was removed. Browser Run picks the engine for each session." })
  }
  return { binding, remote: Boolean(options && options.remote) }
}

/**
 * Browser Run on a Cloudflare build, and in Cloudflare dev with `remote: true`. A remote Chromium at `BROWSER_CDP_URL`
 * on an AWS Lambda, Vercel, Deno, or Netlify build, where a function cannot start Chromium. A local Chromium in every other case.
 */
export function selectBrowserDriver(host: string | undefined, build: boolean, remote: boolean): BrowserHostDriver {
  if (host === "cloudflare") return build || remote ? "cloudflare" : "local"
  if (build && (host === "aws-lambda" || host === "vercel" || host === "deno" || host === "netlify")) return "cdp"
  return "local"
}

const hostDriverModule = ownModule(import.meta.url, "internal/host-driver")

type ObjectProperties = Extract<ReturnType<typeof unwrapExpression>, { type: "ObjectExpression" }>["properties"]

function hasDirectKey(property: ObjectProperties[number], name: string) {
  return property.type === "Property" && !property.computed
    && (property.key.type === "Identifier" ? property.key.name : property.key.type === "Literal" && property.key.value) === name
}

function knownProperty(properties: ObjectProperties, name: string): ReturnType<typeof unwrapExpression> | "absent" | undefined {
  for (const property of properties.toReversed()) {
    if (property.type !== "Property" || property.computed) return
    if (hasDirectKey(property, name)) return unwrapExpression(property.value)
  }
  return "absent"
}

function isLiteral(value: ReturnType<typeof knownProperty>, literal: string) {
  return typeof value === "object" && value.type === "Literal" && value.value === literal
}

function definitionOptions(node: Parameters<Parameters<typeof walk>[1]>[0]) {
  if (node.type !== "CallExpression" || node.callee.type !== "Identifier" || node.callee.name !== "defineBrowser") return
  const argument = node.arguments[0]
  if (!argument || argument.type === "SpreadElement") return
  const options = unwrapExpression(argument)
  return options.type === "ObjectExpression" ? options : undefined
}

async function checkDefinitionsForDriver(
  config: Pick<ResolvedConfig, "logger" | "root">,
  definitions: ReturnType<typeof discoverBrowserDefinitions>,
  driver: BrowserHostDriver,
) {
  const { parseSync } = await import("vite")
  for (const definition of definitions) {
    const source = await readFile(definition.handler, "utf8")
    const { program } = parseSync(definition.handler, source, { preserveParens: false, sourceType: "module" })
    let hasExtensions = false
    walk(program, (node) => {
      const options = definitionOptions(node)
      if (options) hasExtensions ||= options.properties.some(property => hasDirectKey(property, "extensions"))
    })
    const exported = program.body.find(statement => statement.type === "ExportDefaultDeclaration")
    const options = exported && exported.declaration.type === "CallExpression" ? definitionOptions(exported.declaration) : undefined
    const network = options ? knownProperty(options.properties, "network") : undefined
    const enforce = typeof network === "object" && network.type === "ObjectExpression" ? knownProperty(network.properties, "enforce") : undefined
    const file = relative(config.root, definition.handler)
    if (isLiteral(network, "public") || enforce === "absent" || isLiteral(enforce, "connections")) throw browserErrorDiagnostics.BROWSER_NETWORK_ENFORCE_UNAVAILABLE({ definition: definition.name, driver, file })
    if (!hasExtensions) continue
    config.logger.warn(`[vitehub:browser] Browser Definition "${definition.name}" (${file}) sets \`extensions\`, but the "${driver}" driver of this build cannot load Chromium extensions. \`browser.open()\` returns BROWSER_OPERATION_UNSUPPORTED, or opens without them when \`extensions.required\` is \`false\`.`)
  }
}

function browserBinding(options: Required<BrowserOptions>) {
  return {
    binding: options.binding,
    ...(options.remote ? { remote: true } : {}),
  }
}

function configureNitroBrowser(value: unknown, options: Required<BrowserOptions>, enabled: boolean): Record<string, unknown> {
  const nitro = cloneRecord(value)
  const cloudflare = cloneRecord(nitro.cloudflare)
  const wrangler = cloneRecord(cloudflare.wrangler)
  const rollupConfig = cloneRecord(nitro.rollupConfig)
  if (!enabled) {
    delete wrangler.browser
    return { ...nitro, cloudflare: { ...cloudflare, wrangler } }
  }
  return {
    ...nitro,
    cloudflare: {
      ...cloudflare,
      nodeCompat: true,
      wrangler: {
        ...wrangler,
        browser: browserBinding(options),
      },
    },
    rollupConfig: { ...rollupConfig, external: mergeNitroExternal(rollupConfig.external, "cloudflare:workers") },
  }
}

function hasPackage(root: string, name: string): boolean {
  let directory = resolve(root)
  while (true) {
    if (existsSync(join(directory, "node_modules", name, "package.json"))) return true
    const parent = dirname(directory)
    if (parent === directory) return false
    directory = parent
  }
}

function isBrowserDefinitionUpdate(file: string, projectRoot: string, serverDirs: string[] | undefined): boolean {
  const normalized = normalize(file).replace(/\\/g, "/")
  if (/\.browser\.(?:c|m)?[jt]s$/i.test(normalized)) return true
  return (serverDirs ?? [resolve(projectRoot, "server")]).some((directory) => {
    const browserDirectory = `${resolve(directory, "browsers").replace(/\\/g, "/")}/`
    return normalized.startsWith(browserDirectory) && /\.(?:c|m)?[jt]sx?$/i.test(normalized.slice(browserDirectory.length))
  })
}

function renderBrowserRegistryTypes(typesFile: string, definitions: ReturnType<typeof discoverBrowserDefinitions>) {
  return [
    "declare global {",
    "  interface ViteHubBrowserDefinitionModules {",
    ...definitions.map(definition =>
      `    ${JSON.stringify(definition.name)}: typeof import(${JSON.stringify(typeModuleSpecifier(typesFile, definition.handler))})`
    ),
    "  }",
    "}",
    "",
    "export {}",
    "",
  ].join("\n")
}

export function hubBrowser(options?: BrowserOptions | false): BrowserVitePlugin {
  let enabled = options !== false
  let resolvedOptions = resolveOptions(options)
  let building = false
  let resolved: ResolvedConfig | undefined
  let providerOutput: ReturnType<typeof useProviderOutputCatalog> | undefined
  const providerOutputGenerations = createProviderDeploymentOutputGenerationState()
  let projectRoot = process.cwd()
  let serverDirs: string[] | undefined
  let host: string | undefined
  let driver: BrowserHostDriver = "local"
  let hasResolvedNitro = false

  function discoverDefinitions(root: string) {
    return discoverBrowserDefinitions({
      rootDir: root,
      serverDirs,
      serverRootDir: projectRoot,
    })
  }

  function registryContents(root: string) {
    const definitions = enabled ? discoverDefinitions(root) : []
    return [
      "const registry = {",
      ...definitions.map(definition =>
        `  [${JSON.stringify(definition.name)}]: async () => import(${JSON.stringify(definition.handler)}),`
      ),
      "}",
      "",
      "export default registry",
      "",
    ].join("\n")
  }

  function runtimeContents() {
    const config = enabled ? {
      binding: resolvedOptions.binding,
      driver,
      ...(host ? { host } : {}),
    } : {}
    const cloudflare = enabled && driver === "cloudflare"
    const workerBuild = cloudflare && building
    return [
      ...(workerBuild ? ['import { env } from "cloudflare:workers"'] : []),
      cloudflare && hasPackage(projectRoot, "@cloudflare/playwright")
        ? "export const loadCloudflarePlaywright = () => import(\"@cloudflare/playwright\")"
        : "export const loadCloudflarePlaywright = undefined",
      enabled && !cloudflare
        ? `export const loadHostDriver = async () => (await import(${JSON.stringify(hostDriverModule)})).hostBrowserDriver`
        : "export const loadHostDriver = undefined",
      workerBuild
        ? `export default { ...${JSON.stringify(config, null, 2)}, getWorkerEnv: () => env }`
        : `export default ${JSON.stringify(config, null, 2)}`,
      "",
    ].join("\n")
  }

  function availabilityContents() {
    const availability = enabled
      ? { available: true }
      : { available: false, reason: "This build disables Browser.", fix: "Remove `browser: false` from the Vite config." }
    return `export default ${JSON.stringify(availability)}\n`
  }

  async function refreshRegistryTypes(root: string) {
    if (resolved && viteHubGeneratedOwner(resolved) === "vitest") return
    const definitions = enabled ? discoverDefinitions(root) : []
    const typesFile = resolve(projectRoot, ".vitehub", "types", "browser.d.ts")
    await writeFileIfChanged(typesFile, renderBrowserRegistryTypes(typesFile, definitions))
  }

  const applyConfig = (config: { nitro?: unknown, root?: string }, command: string | undefined) => {
    enabled = options !== false
    resolvedOptions = resolveOptions(options)
    if (!hasResolvedNitro) {
      host = resolveHost({ hosting: getDeploymentHost(config), nitro: config.nitro })
      driver = selectBrowserDriver(host, isProductionBuild(config, command ? { command } : undefined), resolvedOptions.remote)
      config.nitro = configureNitroBrowser(config.nitro, resolvedOptions, enabled && host === "cloudflare")
    }
    projectRoot = resolveViteHubProjectRoot(config.root || process.cwd())
    // SAFETY: ViteHub decorates resolved config with this symbol and only stores server-directory strings.
    serverDirs = (config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS] ?? serverDirs
  }

  return {
    name: "@vite-hub/browser/vite",
    enforce: "pre",
    nitro: {
      name: "@vite-hub/browser/vite",
      setup({ options: nitro }) {
        if (nitro.preset === "nitro-prerender") return
        hasResolvedNitro = true
        const workerd = nitro.dev && (nitro.devServer?.runner || process.env.NITRO_DEV_RUNNER) === "miniflare"
        host = workerd ? "cloudflare" : nitro.preset === "nitro-dev" ? host : resolveHost({ nitro, env: {} })
        if (enabled && workerd && !resolvedOptions.remote) {
          throw browserErrorDiagnostics.BROWSER_MINIFLARE_REQUIRES_REMOTE()
        }
        driver = selectBrowserDriver(host, !nitro.dev, resolvedOptions.remote)
        if (enabled && driver === "cloudflare") {
          Object.assign(nitro, configureNitroBrowser(nitro, resolvedOptions, true))
        }
      },
    },
    api: { getConfig: () => resolvedOptions, getDriver: () => driver },
    vitehub: {
      inspect: () => {
        if (!enabled) return
        return {
          definitions: [{
            kind: "browser",
            label: "Browsers",
            list: () => inspectBrowserDefinitions({ projectRoot, rootDir: resolved?.root ?? projectRoot, serverDirs }),
          }],
          providerOutput: driver === "cloudflare"
            ? [{
                description: "Generated Cloudflare Browser worker config",
                owner: "browser",
                path: resolve(createDefaultCloudflareOutputRoot(resolved?.root ?? projectRoot), "wrangler.json"),
              }]
            : [],
        }
      },
    },
    config(config, environment) {
      building = environment?.command === "build"
      applyConfig(config, environment?.command)
    },
    async configResolved(config) {
      building = config.command === "build"
      resolved = config
      providerOutput = useProviderOutputCatalog(config)
      applyConfig(config, config.command)
      await refreshRegistryTypes(config.root)
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return {
        resolve: { noExternal: mergeNoExternal(config.resolve?.noExternal) },
      }
    },
    async handleHotUpdate(context) {
      if (!isBrowserDefinitionUpdate(context.file, projectRoot, serverDirs)) return
      await refreshRegistryTypes(context.server.config.root)
      const registryModule = context.server.moduleGraph.getModuleById(resolvedBrowserRegistryId)
      if (registryModule) context.server.moduleGraph.invalidateModule(registryModule)
    },
    resolveId: {
      filter: { id: /^#vitehub\/browser\/(?:registry|runtime|availability)$/ },
      handler(id) {
        if (id === browserRegistryId) return resolvedBrowserRegistryId
        if (id === browserRuntimeId) return resolvedBrowserRuntimeId
        if (id === browserAvailabilityId) return resolvedBrowserAvailabilityId
      },
    },
    load: {
      filter: { id: /^\0#vitehub\/browser\/(?:registry|runtime|availability)$/ },
      handler(id) {
        if (id === resolvedBrowserRegistryId) return registryContents(resolved?.root || process.cwd())
        if (id === resolvedBrowserRuntimeId) return runtimeContents()
        if (id === resolvedBrowserAvailabilityId) return availabilityContents()
      },
    },
    buildStart() {
      providerOutputGenerations.capture(this, providerOutput)
    },
    async buildEnd(error) {
      if (error) {
        await providerOutputGenerations.reset(this, providerOutput, error)
        return
      }
      if (!resolved || shouldSkipViteProviderBuild(resolved.command)) return
      if (enabled && driver !== "local") await checkDefinitionsForDriver(resolved, discoverDefinitions(resolved.root), driver)
      const rootDir = resolved.root
      const clientOutDir = resolved.build.outDir
      const cloudflare = enabled && driver === "cloudflare"
        ? {
            wranglerConfig: {
              browser: browserBinding(resolvedOptions),
              compatibility_flags: ["nodejs_compat"],
            },
            wranglerConfigDefaults: {
              compatibility_date: defaultCloudflareCompatibilityDate,
            },
            wranglerConfigOwnership: browserWranglerConfigOwnership,
          }
        : undefined
      contributeProviderDeploymentOutput(providerOutput, {
        owner: "browser",
        rootDir,
        write: async ({ write }) => await write({
          clientOutDir,
          rootDir,
          cloudflare,
          cleanup: {
            cloudflare: {
              wranglerConfigOwnership: browserWranglerConfigOwnership,
            },
          },
        }),
      }, providerOutputGenerations.get(this))
    },
    async renderError(error) {
      await providerOutputGenerations.reset(this, providerOutput, error)
    },
    closeBundle: {
      order: "post",
      sequential: true,
      async handler() {
        if (!resolved || shouldSkipViteProviderBuild(resolved.command)) return
        await finalizeProviderDeploymentOutputs(providerOutput)
      },
    },
  }
}

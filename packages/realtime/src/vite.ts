import { readFileSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { basename, dirname, relative, resolve } from "node:path"

import { createRuntimeRegistryContents, writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { durabilityModuleFile } from "@vite-hub/internal/durability"
import { VITEHUB_APP_BASE_URL, VITEHUB_SERVER_DIRS, contributeServerEnv, isProductionBuild, resolveViteHubProjectRoot, viteHubGeneratedCodeRoot, viteHubGeneratedOwner, findDatabasePlugin, type DatabaseVitePlugin } from "@vite-hub/internal/build/vite"
import { addViteHubRouteBaseModule, viteHubNitroBase, viteHubPageToolsBase, viteHubPageToolsServedBase } from "@vite-hub/internal/build/page-tools"
import { createNitroServerKit, ownAccessRouteMeta } from "@vite-hub/internal/nitro-kit"
import { getHostingProvider, resolveHost } from "@vite-hub/internal/hosting"
import { isWebContainer } from "@vite-hub/web-container/env"
import { cloneRecord as record } from "@vite-hub/internal/object"
import { flattenPluginOptions } from "@vite-hub/internal/contributions"

import { realtimeDeploymentEnv } from "./deployment-env.ts"
import { realtimeServerEnv } from "./server-env.ts"
import { discoverRealtimeDefinitions } from "./discovery.ts"
import { contributeInlineWorkspaces, declaresInlineWorkspace } from "./inline-workspace.ts"
import { writeRealtimeTypes } from "./registry-types.ts"
export { discoverRealtimeDefinitions } from "./discovery.ts"
export { findInlineWorkspaceDefinition } from "./inline-workspace.ts"
import { realtimeKeepalivePing, realtimeKeepalivePong } from "./protocol.ts"
import { summarizeRealtimeDefinitions } from "./inspect.ts"

import type { DeploymentEnvContribution } from "@vite-hub/internal/build/deployment-plan-output"
import type { DurabilityPluginMetadata } from "@vite-hub/internal/durability"
import type { ViteHubDefinitionSummary, ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { WorkspaceContributionFactory } from "@vite-hub/workspace/vite"
import type { NitroModule } from "nitro/types"
import type { Plugin } from "vite"
import type { RealtimeInspectionDriver } from "./inspect.ts"
import type { DiscoveredRealtimeDefinition, RealtimeOptions } from "./types.ts"
import { realtimeErrorDiagnostics } from "./error-diagnostics.ts"
import unavailable from "./internal/runtime/unavailable.ts"

/** Where a contributed definition runs. */
export interface RealtimeContributionContext {
  /**
   * Where the rooms of this build live: Durable Objects (`cloudflare`), or the memory of each Node process (`memory`),
   * also when Node instances share rooms through Postgres or Redis. Contributions only run when there is one.
   */
  driver: "cloudflare" | "memory"
  /** `.vitehub/nitro/realtime`, for generated definition files. */
  directory: string
  /** Names in server/realtime that take precedence over generated definitions. */
  applicationDefinitions: readonly string[]
  projectRoot: string
  serverDirs?: string[]
}

/** Definitions and Nitro plugins that another package adds, such as Content live editing. */
export interface RealtimeContribution {
  /** Generated definition files. A file in `server/realtime/` with the same name wins. */
  definitions?: Array<Pick<DiscoveredRealtimeDefinition, "handler" | "name">>
  /** Nitro plugin files to install with the Realtime route. */
  plugins?: string[]
}

export interface RealtimeVitePluginOptions extends RealtimeOptions {
  /** Module that exports the app's `databases`, for the Postgres bus. Defaults to `@vite-hub/database/runtime/registry`. */
  databaseImport?: string
  importBase?: string
  /** Module that exports `createRealtimeHandler` for the generated route. Defaults to `@vite-hub/realtime/internal/server`. */
  handlerImport?: string
  /**
   * Adds definitions owned by another package. It runs only when the build has a room driver (Cloudflare Durable
   * Objects, a Node server, or memory in development). Without one, Realtime leaves the contribution out without an
   * error, so the contributing feature can fall back.
   */
  contribute?: (context: RealtimeContributionContext) => Promise<RealtimeContribution | undefined> | RealtimeContribution | undefined
}

export type RealtimeVitePlugin = Plugin & {
  /** The variables that Realtime reads on the deployed host. See `realtimeDeploymentEnv()`. */
  api: { deploymentEnv: DeploymentEnvContribution }
  vitehub: ViteHubInspectionPluginMetadata & DurabilityPluginMetadata & {
    /** The Workspaces that Realtime Definitions declare inline with `document: { workspace: { ... } }`. */
    workspaces: WorkspaceContributionFactory
  }
}

export interface RealtimeInspectionOptions {
  /** Resolved driver. Defaults to `auto`. */
  driver?: RealtimeInspectionDriver
  projectRoot: string
  serverDirs?: string[]
  /** Definitions other packages contributed to this build, such as Content live editing. */
  contributed?: readonly DiscoveredRealtimeDefinition[]
}

/**
 * Lists Realtime Definitions with their document adapter, editor codec, identity, authorization,
 * persistence, and driver, read statically from each definition file.
 */
export async function inspectRealtimeDefinitions(options: RealtimeInspectionOptions): Promise<ViteHubDefinitionSummary[]> {
  return await summarizeRealtimeDefinitions(
    options.projectRoot,
    [...discoverRealtimeDefinitions(options.projectRoot, options.serverDirs), ...options.contributed ?? []],
    options.driver ?? "auto",
  )
}

interface NitroConfig extends Record<string, unknown> {
  baseURL?: string
  cloudflare?: Record<string, unknown>
  features?: Record<string, unknown>
  handlers?: Array<Record<string, unknown>>
  preset?: string
  rollupConfig?: Record<string, unknown>
}

function configureCloudflareRealtime(nitro: NitroConfig): void {
  nitro.preset = "cloudflare-module"
  const cloudflare = record(nitro.cloudflare)
  const wrangler = record(cloudflare.wrangler)
  const durableObjects = record(wrangler.durable_objects)
  const bindings = Array.isArray(durableObjects.bindings) ? durableObjects.bindings : []
  if (!bindings.some(binding => record(binding).name === "$DurableObject")) {
    durableObjects.bindings = [...bindings, { class_name: "$DurableObject", name: "$DurableObject" }]
  }
  const migrations = Array.isArray(wrangler.migrations) ? wrangler.migrations : []
  if (!migrations.some(migration => record(migration).tag === "vitehub-realtime-v1")) {
    wrangler.migrations = [
      ...migrations,
      { new_sqlite_classes: ["$DurableObject"], tag: "vitehub-realtime-v1" },
    ]
  }
  wrangler.durable_objects = durableObjects
  cloudflare.wrangler = wrangler
  nitro.cloudflare = cloudflare
  nitro.rollupConfig = { ...nitro.rollupConfig, preserveEntrySignatures: "strict" }
}

const realtimeServerYjsPackages = ["yjs", "y-protocols", "lib0", "@tiptap/y-tiptap", /^y-protocols\//, /^lib0\//]

function moduleSpecifier(from: string, to: string): string {
  const value = relative(dirname(from), to).replaceAll("\\", "/")
  return value.startsWith(".") ? value : `./${value}`
}

function applicationBaseURL(base: string | undefined): string {
  return base?.startsWith("/") && !base.startsWith("//") ? base : "/"
}

function hasPostgresBusDatabase(plugin: DatabaseVitePlugin | undefined): boolean {
  const database = plugin?.api?.getConfig?.()?.databases.default
  return database?.dialect === "postgresql" && (database.driver === undefined || database.driver === "postgres-js" || database.driver === "supabase")
}

type RealtimeNodeDriver = "auto" | "postgres" | "redis"

function renderNodeFiles(input: { busPlugin?: string, database?: string, handlerFile: string, handlerImport: string, importBase: string, namespace: string, nodeDriver?: RealtimeNodeDriver, registryFile: string, shared: boolean }): Array<[string, string]> {
  const { busPlugin, database, handlerFile, handlerImport, importBase, namespace, nodeDriver, registryFile, shared } = input
  const sharedOption = shared ? ", shared: true" : ""
  const busOptions = `, { ${database ? `databases: () => import(${JSON.stringify(database)}).then(module => module.databases), ` : ""}namespace: ${JSON.stringify(namespace)}${sharedOption} }`
  const logOptions = `{ ${database ? "database: true, " : ""}namespace: ${JSON.stringify(namespace)}${sharedOption} }`
  const handler = [
    `import registry from ${JSON.stringify(moduleSpecifier(handlerFile, registryFile))}`,
    `import { createRealtimeHandler } from ${JSON.stringify(handlerImport)}`,
    ...nodeDriver
      ? [
          `import { useRealtimeBus } from ${JSON.stringify(`${importBase}/bus`)}`,
          "",
          "// Shares rooms with the other instances of this app. The server picks the bus when it starts.",
          `export default createRealtimeHandler(registry, { bus: () => useRealtimeBus(${JSON.stringify(nodeDriver)}${busOptions}) })`,
        ]
      : ["", "export default createRealtimeHandler(registry)"],
    "",
  ].join("\n")
  if (!busPlugin || !nodeDriver) return [[handlerFile, handler]]
  return [[handlerFile, handler], [busPlugin, [
    `import { closeRealtimeBuses, logRealtimeNodeDriver } from ${JSON.stringify(`${importBase}/bus`)}`,
    "",
    "export default (nitroApp) => {",
    "  // Prints where the rooms of this server live.",
    `  logRealtimeNodeDriver(${JSON.stringify(nodeDriver)}, ${logOptions})`,
    "  // Removes this instance's presence from the other instances, and lets the process exit. A borrowed Database client stays open.",
    "  nitroApp.hooks.hook(\"close\", () => closeRealtimeBuses())",
    "}",
    "",
  ].join("\n")]]
}

function defaultNamespace(root: string): string {
  try {
    const name: unknown = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).name
    if (typeof name === "string" && name.trim()) return name.trim()
  }
  catch {
    // Missing or unreadable package.json falls back to the directory name.
  }
  return basename(root) || "default"
}

const realtimeAvailabilityId = "#vitehub/realtime/availability"
const resolvedRealtimeAvailabilityId = `\0${realtimeAvailabilityId}`

export function hubRealtime(options: RealtimeVitePluginOptions = {}): RealtimeVitePlugin {
  const importBase = options.importBase ?? "@vite-hub/realtime"
  const handlerImport = options.handlerImport ?? "@vite-hub/realtime/internal/server"
  let inspectionRoot: string | undefined
  let inspectionServerDirs: string[] | undefined
  let inspectionDriver: RealtimeInspectionDriver = options.driver ?? "auto"
  let inspectionContributed: DiscoveredRealtimeDefinition[] = []
  let hasRoomDriver = false
  let availableDriver: RealtimeContributionContext["driver"] | undefined
  let routeBase = ""
  const databaseImport = options.databaseImport ?? "@vite-hub/database/runtime/registry"
  let databasePlugin: DatabaseVitePlugin | undefined
  let handlerFiles: (Parameters<typeof renderNodeFiles>[0] & { postgres: boolean }) | undefined

  async function writeHandlerFiles(files: NonNullable<typeof handlerFiles>) {
    const contents = renderNodeFiles({ ...files, database: files.postgres ? databaseImport : undefined })
    await Promise.all(contents.map(([file, source]) => writeFileIfChanged(file, source)))
  }

  async function updateNodeHandler(shared: boolean) {
    if (!handlerFiles?.nodeDriver) return
    const postgres = hasPostgresBusDatabase(databasePlugin)
    if (handlerFiles.postgres === postgres && handlerFiles.shared === shared) return
    handlerFiles.postgres = postgres
    handlerFiles.shared = shared
    await writeHandlerFiles(handlerFiles)
  }

  const configureNitro: NitroModule["setup"] = async ({ options: nitro }) => {
    if (nitro.dev) return
    const shared = resolveHost({ nitro }) === "vercel"
    if (shared) {
      if (options.driver === "memory") throw realtimeErrorDiagnostics.REALTIME_DRIVER_CONFLICT({ driver: "memory", host: "vercel" })
      nitro.vercel = { ...nitro.vercel, entryFormat: "node" }
    }
    await updateNodeHandler(shared)
  }

  return {
    name: "@vite-hub/realtime/vite",
    enforce: "pre",
    api: {
      deploymentEnv: context => handlerFiles ? realtimeDeploymentEnv({ driver: options.driver ?? "auto", postgresDatabase: handlerFiles.postgres }, context) : [],
    },
    vitehub: {
      durability: () => handlerFiles
        ? [{ export: "realtimeDurability", input: { driver: inspectionDriver, postgresDatabase: handlerFiles.postgres }, module: durabilityModuleFile(import.meta.url), primitive: "realtime" }]
        : [],
      workspaces: async context => contributeInlineWorkspaces(
        (await import("@vite-hub/internal/build/scan-module")).hasObjectOption,
        context.projectRoot,
        discoverRealtimeDefinitions(context.projectRoot, context.serverDirs ? [...context.serverDirs] : undefined),
      ),
      inspect: () => ({
        definitions: [{
          kind: "realtime",
          label: "Realtime",
          list: () => inspectRealtimeDefinitions({
            driver: inspectionDriver,
            projectRoot: inspectionRoot ?? resolveViteHubProjectRoot(process.cwd(), options),
            serverDirs: inspectionServerDirs,
            contributed: inspectionContributed,
          }),
        }],
      }),
    },
    configureServer(server) {
      if (!isWebContainer()) return
      server.httpServer?.prependListener("upgrade", ({ headers }) => {
        if (headers["sec-websocket-protocol"] === "") delete headers["sec-websocket-protocol"]
      })
    },
    configEnvironment(name, config) {
      if (name !== "nitro" || !handlerFiles || config.resolve?.noExternal === true) return
      return { resolve: { noExternal: [...realtimeServerYjsPackages] } }
    },
    async config(config, environment) {
      const root = resolveViteHubProjectRoot(resolve(config.root || process.cwd()), options)
      const serverDirs = (config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS]
      inspectionRoot = root
      inspectionServerDirs = serverDirs
      const discovered = discoverRealtimeDefinitions(root, serverDirs)
      const { hasObjectOption } = await import("@vite-hub/internal/build/scan-module")
      const inline = discovered.find(definition => declaresInlineWorkspace(hasObjectOption, definition.handler))
      if (inline && !(await flattenPluginOptions(config.plugins)).some(plugin => Reflect.get(plugin, "name") === "@vite-hub/workspace/vite")) {
        throw realtimeErrorDiagnostics.REALTIME_WORKSPACE_DISABLED({ name: inline.name })
      }
      // SAFETY: Vite's config contract exposes Nitro options through this optional property.
      const nitro = { ...(config as { nitro?: NitroConfig }).nitro }
      const host = resolveHost({ nitro })
      const provider = getHostingProvider(host)
      const driver = options.driver || "auto"
      const directory = resolve(viteHubGeneratedCodeRoot(root, viteHubGeneratedOwner(config)), "nitro", "realtime")
      const build = isProductionBuild(config, environment)
      const shared = host === "vercel"
      const node = !host || host === "node" || shared
      const nodeDriver = !build || !node ? undefined
        : driver === "postgres" || driver === "redis" ? driver
          : driver === "auto" && provider !== "cloudflare" ? "auto" as const : undefined
      const available: RealtimeContributionContext["driver"] | undefined
        = driver === "cloudflare" ? (!host || host === "cloudflare" ? "cloudflare" : undefined)
          : driver === "auto" && provider === "cloudflare" ? "cloudflare"
            : driver !== "auto" ? (node ? "memory" : undefined)
              : !build || nodeDriver ? "memory" : undefined
      hasRoomDriver = Boolean(available)
      availableDriver = available
      const contribution = available && options.contribute
        ? await options.contribute({ applicationDefinitions: discovered.map(entry => entry.name), driver: available, directory, projectRoot: root, serverDirs })
        : undefined
      const definitions = [
        ...discovered,
        ...(contribution?.definitions ?? [])
          .filter(definition => !discovered.some(entry => entry.name === definition.name))
          .map((definition): DiscoveredRealtimeDefinition => ({ ...definition, source: "contributed" })),
      ]
      inspectionContributed = definitions.filter(definition => definition.source === "contributed")
      handlerFiles = undefined
      if (definitions.length === 0) {
        await writeRealtimeTypes(root, definitions, importBase)
        return
      }

      config.resolve = {
        ...config.resolve,
        dedupe: [...new Set([...(config.resolve?.dedupe || []), "yjs"])],
      }
      config.define = {
        __VITEHUB_APP_BASE_URL__: JSON.stringify(applicationBaseURL(config.base)),
        ...config.define,
      }

      const registryFile = resolve(directory, "registry.mjs")
      const handlerFile = resolve(directory, "handler.ts")
      const busPlugin = nodeDriver ? resolve(directory, "bus.mjs") : undefined
      databasePlugin = findDatabasePlugin(config.plugins) ?? databasePlugin
      const postgres = !!nodeDriver && hasPostgresBusDatabase(databasePlugin)
      const namespace = options.namespace?.trim() || defaultNamespace(root)
      handlerFiles = { busPlugin, handlerFile, handlerImport, importBase, namespace, nodeDriver, postgres, registryFile, shared: false }
      contributeServerEnv(config, "realtime", realtimeServerEnv({ driver, postgresDatabase: postgres }, shared ? "vercel" : node ? "node" : String(host)))
      await mkdir(directory, { recursive: true })
      await Promise.all([
        writeFileIfChanged(registryFile, createRuntimeRegistryContents(registryFile, definitions)),
        writeRealtimeTypes(root, definitions, importBase),
        writeHandlerFiles(handlerFiles),
      ])

      if (driver === "cloudflare" && host && host !== "cloudflare") {
        throw realtimeErrorDiagnostics.REALTIME_DRIVER_CONFLICT({ driver: "cloudflare", host })
      }
      let durablePlugin: string | undefined
      if (driver === "cloudflare" || (driver === "auto" && provider === "cloudflare")) {
        inspectionDriver = "cloudflare"
        configureCloudflareRealtime(nitro)
        durablePlugin = resolve(directory, "durable-object.mjs")
        await writeFileIfChanged(durablePlugin, [
          "export default (nitroApp) => {",
          "  nitroApp.hooks.hook(\"cloudflare:durable:init\", (_durable, { state }) => {",
          "    // Answer the clients' keepalive without waking the Durable Object from hibernation.",
          `    if (typeof WebSocketRequestResponsePair === "function") state.setWebSocketAutoResponse(new WebSocketRequestResponsePair(${JSON.stringify(realtimeKeepalivePing)}, ${JSON.stringify(realtimeKeepalivePong)}))`,
          "    const accept = typeof state?.acceptWebSocket === \"function\" ? state.acceptWebSocket : undefined",
          "    if (accept) {",
          "      const tagsKey = Symbol.for(\"vitehub.realtime.durable-socket-tags\")",
          "      try {",
          "        state.acceptWebSocket = (ws, tags) => {",
          "          if (!tags) {",
          "            const pending = globalThis[tagsKey]",
          "            const req = ws?._crosswsPeer?.request ?? ws?._crosswsPeer?._internal?.request",
          "            const roomTags = pending && req ? pending.get(req) : undefined",
          "            if (roomTags) {",
          "              pending.delete(req)",
          "              return accept.call(state, ws, roomTags)",
          "            }",
          "          }",
          "          return accept.call(state, ws, tags)",
          "        }",
          "      }",
          "      catch {}",
          "    }",
          "  })",
          "}",
          "",
        ].join("\n"))
      }
      else if (build && driver === "auto" && !nodeDriver) {
        throw realtimeErrorDiagnostics.REALTIME_MISSING_DRIVER()
      }
      else if (driver !== "auto" && !node && host) {
        throw realtimeErrorDiagnostics.REALTIME_DRIVER_CONFLICT({ driver, host })
      }
      if (nodeDriver) inspectionDriver = nodeDriver === "auto" ? "node" : nodeDriver
      else if (driver === "memory" || driver === "postgres" || driver === "redis" || (driver === "auto" && !build && inspectionDriver !== "cloudflare")) {
        inspectionDriver = "memory"
      }
      nitro.features = { ...nitro.features, websocket: true }
      const kit = createNitroServerKit(nitro)
      const { base, mount } = viteHubPageToolsBase(config)
      routeBase = typeof Reflect.get(config, VITEHUB_APP_BASE_URL) === "string" ? base : `${viteHubNitroBase(config)}${mount}`
      const configureResolvedNitro: NitroModule["setup"] = async (nitro) => {
        routeBase = viteHubPageToolsServedBase(base, nitro.options.baseURL)
        if (build) await configureNitro(nitro)
      }
      kit.config.modules = [...(Array.isArray(kit.config.modules) ? kit.config.modules : []), configureResolvedNitro]
      kit.addHandler({ handler: handlerFile, lazy: !nodeDriver, meta: { ...ownAccessRouteMeta }, route: `${mount}/_vitehub/realtime/**` })
      addViteHubRouteBaseModule(kit, config)
      if (durablePlugin) kit.addPlugin(durablePlugin)
      if (busPlugin) kit.addPlugin(busPlugin)
      for (const plugin of contribution?.plugins ?? []) kit.addPlugin(plugin)
      Object.assign(nitro, kit.config)
      Object.assign(config, { nitro })
    },
    async buildStart() {
      if (handlerFiles) await updateNodeHandler(handlerFiles.shared)
    },
    resolveId: {
      filter: { id: /^#vitehub\/realtime\/availability$/ },
      handler(id) {
        if (id === realtimeAvailabilityId) return resolvedRealtimeAvailabilityId
      },
    },
    load: {
      filter: { id: /^\0#vitehub\/realtime\/availability$/ },
      handler(id) {
        if (id === resolvedRealtimeAvailabilityId) {
          if (this?.environment?.config.consumer === "client" || !hasRoomDriver) return `export default ${JSON.stringify(unavailable)}\n`
          const base = routeBase ? `, routeBase: ${JSON.stringify(routeBase)}` : ""
          if (availableDriver === "cloudflare") {
            return `import { env } from "cloudflare:workers"\nexport default { available: true, driver: "cloudflare", durableObjects: () => env.$DurableObject${base} }\n`
          }
          if (handlerFiles?.nodeDriver) {
            const choice = `{ database: ${handlerFiles.postgres}, shared: ${handlerFiles.shared} }`
            return [
              `import { resolveRealtimeNodeDriver } from ${JSON.stringify(`${importBase}/bus`)}`,
              `const driver = (() => { try { return resolveRealtimeNodeDriver(${JSON.stringify(handlerFiles.nodeDriver)}, ${choice}).driver } catch { return "memory" } })()`,
              `export default { available: true, driver${base} }`,
              "",
            ].join("\n")
          }
          return `export default { available: true, driver: "memory"${base} }\n`
        }
      },
    },
  }
}

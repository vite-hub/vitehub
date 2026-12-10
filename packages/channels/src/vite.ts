import { resolve } from "node:path"

import { createNoExternalAddition, hasNitroConfigContext, hasViteConfigPlugin, isServerEnvironment, resolveViteHubProjectRoot, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { sanitizeDefinitionFilename, typeModuleSpecifier, writeFileIfChanged } from "@vite-hub/internal/definition-catalog"
import { summarizeDefinitions } from "@vite-hub/internal/inspect"

import { createNitroServerKit, ownAccessRouteMeta } from "@vite-hub/internal/nitro-kit"

import { discoverChannelDefinitions, readKnownChannelAdapter } from "./discovery.ts"
import { channelsErrorDiagnostics } from "./error-diagnostics.ts"
import { discoverInboundChannels } from "./inbound-routes.ts"
export { discoverChannelDefinitions, isOutboundChannelSource } from "./discovery.ts"
export { channelWebhookRoute, discoverInboundChannels } from "./inbound-routes.ts"
export type { InboundChannel } from "./inbound-routes.ts"

const agentVitePluginName = "@vite-hub/agent/vite"
const databaseVitePluginName = "@vite-hub/database/vite"
const queueVitePluginName = "@vite-hub/queue/vite"

/** The Queue that runs the `on` handlers of the events that `useChannel(name).receive()` takes. */
export const CHANNELS_QUEUE_NAME = "vitehub-channels"

import type { ViteHubDefinitionSummary, ViteHubInspectionPluginMetadata } from "@vite-hub/internal/inspect"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { DiscoveredChannelDefinition } from "./types.ts"
import type { Plugin, ResolvedConfig } from "vite"

export const CHANNELS_REGISTRY_ID = "#vitehub/channels/registry"
export const CHANNELS_VITE_PLUGIN_NAME = "@vite-hub/channels/vite"

const resolvedChannelsRegistryId = `\0${CHANNELS_REGISTRY_ID}`
const noExternalAddition = createNoExternalAddition("@vite-hub/channels")

export interface ChannelsOptions {
  projectRoot?: string
}

export interface ChannelsViteInput {
  /** The module that exports `useLeases()` and `withIdempotency()` when the app has a Database. `vitehub()` passes `"vite-hub/database"`. Custom modules use in-memory pull cursors. */
  databaseImport?: string
  /** The module that exports `channelOperations`. `vitehub()` passes `"vite-hub/channels/operations"`. */
  operationsImport?: string
  /** The module that exports `defineQueue()` and `useQueue()` when the app has a Queue. `vitehub()` passes `"vite-hub/queue"`. */
  queueImport?: string
  /** The module that exports `runChannelEvent()`. `vitehub()` passes `"vite-hub/channels/server"`. */
  serverImport?: string
}

export interface ChannelsVitePluginAPI {
  getDefinitions: () => DiscoveredChannelDefinition[]
  refresh: () => DiscoveredChannelDefinition[]
}

export type ChannelsVitePlugin = Plugin<ChannelsVitePluginAPI> & {
  api: ChannelsVitePluginAPI
  vitehub: ViteHubInspectionPluginMetadata & {
    databases: { name: string, reason: string }[]
    operations: OperationContributions
    queues: (context: { plugins?: readonly unknown[], projectRoot: string, serverDirs?: readonly string[] }) => Promise<Array<{ name: string, definition: { module: string }, reason: string }>>
  }
}

export interface ChannelInspectionOptions {
  projectRoot: string
  serverDirs?: string[]
}

/** Lists Channel Definitions as serializable inspection summaries. */
export function inspectChannelDefinitions(options: ChannelInspectionOptions): ViteHubDefinitionSummary[] {
  return summarizeDefinitions(options.projectRoot, discoverChannelDefinitions({ rootDir: options.projectRoot, serverDirs: options.serverDirs }), "channel")
}

/** The generated module of the `vitehub-channels` Queue. */
export function renderChannelsQueue(queueImport: string, serverImport: string): string {
  return [
    `import { defineQueue } from ${JSON.stringify(queueImport)}`,
    `import { runChannelEvent } from ${JSON.stringify(serverImport)}`,
    "",
    "// A throw in an `on` handler retries the job.",
    "export default defineQueue({ run: ({ payload }) => runChannelEvent(payload) })",
    "",
  ].join("\n")
}

/** The generated Nitro handler that serves the webhook routes of one Channel when no Agent hosts them. */
export function renderChannelWebhookHandler(name: string, serverImport: string, requireSignature = false): string {
  return [
    `import { handleChannelWebhook } from ${JSON.stringify(serverImport)}`,
    "",
    `export default event => handleChannelWebhook(${JSON.stringify(name)}, event.req${requireSignature ? ", { requireSignature: true }" : ""})`,
    "",
  ].join("\n")
}

function renderRegistry(definitions: DiscoveredChannelDefinition[], agentChannels: boolean, databaseImport: string | undefined, queueImport: string | undefined): string {
  const receiveQueue = queueImport && definitions.length > 0
  const cursorStorageImport = databaseImport === "@vite-hub/database" || databaseImport === "vite-hub/database"
    ? `${databaseImport}/schedule-storage`
    : undefined
  return [
    ...(databaseImport ? [`import { useLeases, withIdempotency } from ${JSON.stringify(databaseImport)}`] : []),
    ...(cursorStorageImport ? [`import { useScheduleStorage } from ${JSON.stringify(cursorStorageImport)}`] : []),
    ...(receiveQueue ? [`import { useQueue } from ${JSON.stringify(queueImport)}`] : []),
    "const registry = Object.create(null)",
    ...definitions.map(definition => `registry[${JSON.stringify(definition.name)}] = () => import(${JSON.stringify(definition.handler)})`),
    "",
    agentChannels
      ? "export async function loadAgentChannel(name) { return await (await import(\"#vitehub/agent/registry\")).loadAgentChannel?.(name) }"
      : "export const loadAgentChannel = undefined",
    `export const adapters = ${JSON.stringify(Object.fromEntries(definitions.flatMap((definition) => {
      const adapter = readKnownChannelAdapter(definition.handler)
      return adapter ? [[definition.name, adapter]] : []
    })))}`,
    databaseImport ? `export const store = { ${cursorStorageImport ? "cursors: useScheduleStorage(), " : ""}useLeases, withIdempotency }` : "export const store = undefined",
    receiveQueue ? `export const enqueue = job => useQueue(${JSON.stringify(CHANNELS_QUEUE_NAME)}).send(job)` : "export const enqueue = undefined",
    "export default registry",
    "",
  ].join("\n")
}

function hasPlugin(plugins: unknown, name: string): boolean {
  if (Array.isArray(plugins)) return plugins.some(plugin => hasPlugin(plugin, name))
  return typeof plugins === "object" && plugins !== null && "name" in plugins && plugins.name === name
}

async function configureNitroChannels(
  config: Record<string, unknown>,
  projectRoot: string,
  definitions: DiscoveredChannelDefinition[],
  agentChannels: boolean,
  databaseImport: string | undefined,
  queueImport: string | undefined,
  serverImport: string,
  serverDirs: string[] | undefined,
): Promise<Record<string, unknown>> {
  const generatedDir = resolve(projectRoot, ".vitehub", "nitro", "channels")
  const registryFile = resolve(generatedDir, "registry.ts")
  await writeFileIfChanged(registryFile, renderRegistry(definitions, agentChannels, databaseImport, queueImport))
  const nitro = config.nitro && typeof config.nitro === "object" ? config.nitro as Record<string, unknown> : {}
  const alias = nitro.alias && typeof nitro.alias === "object" ? nitro.alias as Record<string, unknown> : {}
  const kit = createNitroServerKit(nitro)
  const webhookChannels = agentChannels ? [] : discoverInboundChannels(projectRoot, serverDirs).filter(channel => channel.webhook)
  const owners = new Map<string, string>()
  for (const channel of webhookChannels) {
    if (channel.agentOptions.length) throw channelsErrorDiagnostics.CHANNELS_WEBHOOK_NEEDS_AGENT({ channel: channel.name, options: channel.agentOptions.map(option => `\`${option}\``).join(" and ") })
    const handler = resolve(generatedDir, `webhook-${sanitizeDefinitionFilename(channel.name)}.mjs`)
    await writeFileIfChanged(handler, renderChannelWebhookHandler(channel.name, serverImport, channel.checksSignature))
    for (const route of channel.paths) {
      const owner = owners.get(route)
      if (owner !== undefined && owner !== channel.name) throw channelsErrorDiagnostics.CHANNELS_ROUTE_TAKEN({ route, first: owner, second: channel.name })
      owners.set(route, channel.name)
      kit.addHandler({ handler, lazy: true, meta: channel.checksSignature ? { ...ownAccessRouteMeta } : undefined, route })
    }
  }
  return {
    ...kit.config,
    alias: {
      ...alias,
      [CHANNELS_REGISTRY_ID]: registryFile,
    },
  }
}

function renderRegistryTypes(typesFile: string, definitions: DiscoveredChannelDefinition[]): string {
  return [
    "declare global {",
    "  interface ViteHubChannelDefinitionModules {",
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

function isChannelDefinitionFile(file: string, projectRoot: string, serverDirs: string[] | undefined): boolean {
  const normalized = resolve(file).replace(/\\/g, "/")
  if (/\.channel\.(?:c|m)?[jt]s$/i.test(normalized)) return true
  return (serverDirs ?? [resolve(projectRoot, "server")]).some((directory) => {
    const channelDirectory = `${resolve(directory, "channels").replace(/\\/g, "/")}/`
    return normalized.startsWith(channelDirectory)
      && /\.(?:c|m)?[jt]sx?$/i.test(normalized.slice(channelDirectory.length))
  })
}

export function hubChannels(options: ChannelsOptions = {}, input: ChannelsViteInput = {}): ChannelsVitePlugin {
  let resolved: ResolvedConfig | undefined
  let definitions: DiscoveredChannelDefinition[] = []
  let serverDirs: string[] | undefined
  let projectRoot = process.cwd()
  let nitroRegistryFile: string | undefined
  let agentChannels = false
  let databaseImport: string | undefined
  let queueImport: string | undefined

  function refresh(): DiscoveredChannelDefinition[] {
    const viteRoot = resolve(resolved?.root ?? process.cwd())
    projectRoot = resolveViteHubProjectRoot(viteRoot, { projectRoot: options.projectRoot })
    definitions = discoverChannelDefinitions({ rootDir: projectRoot, serverDirs })
    return definitions
  }

  async function refreshGeneratedFiles(): Promise<void> {
    const typesFile = resolve(projectRoot, ".vitehub", "types", "channels.d.ts")
    await Promise.all([
      writeFileIfChanged(typesFile, renderRegistryTypes(typesFile, definitions)),
      ...(nitroRegistryFile ? [writeFileIfChanged(nitroRegistryFile, renderRegistry(definitions, agentChannels, databaseImport, queueImport))] : []),
    ])
  }

  return {
    name: CHANNELS_VITE_PLUGIN_NAME,
    enforce: "pre",
    api: {
      getDefinitions: () => definitions,
      refresh,
    },
    vitehub: {
      databases: [{ name: "channel-send-keys", reason: "Share Channel send keys and received event IDs across server instances." }],
      operations: () => definitions.length
        ? [{ export: "channelOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).channelOperations, module: input.operationsImport ?? "@vite-hub/channels/operations" }]
        : [],
      async queues(context) {
        if (!hasPlugin(context.plugins, queueVitePluginName)) return []
        const channels = discoverChannelDefinitions({ rootDir: context.projectRoot, serverDirs: serverDirs ?? context.serverDirs?.slice() })
        if (channels.length === 0) return []
        const module = resolve(context.projectRoot, ".vitehub", "nitro", "channels", "queue.mjs")
        await writeFileIfChanged(module, renderChannelsQueue(input.queueImport ?? "@vite-hub/queue", input.serverImport ?? "@vite-hub/channels/server"))
        return [{ name: CHANNELS_QUEUE_NAME, definition: { module }, reason: "Runs the `on` handlers of the events that `useChannel(name).receive()` takes, and retries them." }]
      },
      inspect: () => ({
        definitions: [{
          kind: "channel",
          label: "Channels",
          list: () => inspectChannelDefinitions({ projectRoot, serverDirs }),
        }],
      }),
    },
    async config(config, env) {
      // SAFETY: ViteHub writes this string-array metadata through its shared Vite config contract.
      const configuredServerDirs = Object.hasOwn(config, VITEHUB_SERVER_DIRS)
        ? (config as typeof config & { [VITEHUB_SERVER_DIRS]?: string[] })[VITEHUB_SERVER_DIRS]
        : undefined
      serverDirs = options.projectRoot ? undefined : configuredServerDirs ?? serverDirs
      agentChannels = hasPlugin(config.plugins, agentVitePluginName)
      databaseImport = hasPlugin(config.plugins, databaseVitePluginName) || hasViteConfigPlugin(env, databaseVitePluginName) ? input.databaseImport ?? "@vite-hub/database" : undefined
      queueImport = hasPlugin(config.plugins, queueVitePluginName) || hasViteConfigPlugin(env, queueVitePluginName) ? input.queueImport ?? "@vite-hub/queue" : undefined
      if (hasNitroConfigContext(config)) {
        projectRoot = resolveViteHubProjectRoot(resolve(config.root || process.cwd()), { projectRoot: options.projectRoot })
        definitions = discoverChannelDefinitions({ rootDir: projectRoot, serverDirs })
        // SAFETY: Nitro extends Vite's config with this optional record; configureNitroChannels produces the replacement.
        ;(config as { nitro?: Record<string, unknown> }).nitro = await configureNitroChannels(config as Record<string, unknown>, projectRoot, definitions, agentChannels, databaseImport, queueImport, input.serverImport ?? "@vite-hub/channels/server", serverDirs)
        nitroRegistryFile = resolve(projectRoot, ".vitehub", "nitro", "channels", "registry.ts")
      }
      return { ssr: { noExternal: noExternalAddition(config.ssr?.noExternal) } }
    },
    async configResolved(config) {
      resolved = config
      agentChannels = hasPlugin(config.plugins, agentVitePluginName)
      databaseImport = hasPlugin(config.plugins, databaseVitePluginName) ? input.databaseImport ?? "@vite-hub/database" : undefined
      queueImport = hasPlugin(config.plugins, queueVitePluginName) ? input.queueImport ?? "@vite-hub/queue" : undefined
      refresh()
      await refreshGeneratedFiles()
    },
    configEnvironment(name, config) {
      if (!isServerEnvironment(name, config)) return
      return {
        resolve: { noExternal: noExternalAddition(config.resolve?.noExternal) },
      }
    },
    async handleHotUpdate(context) {
      const changed = context.file.replace(/\\/g, "/")
      if (!isChannelDefinitionFile(changed, projectRoot, serverDirs)) return

      resolved = context.server.config
      refresh()
      await refreshGeneratedFiles()
      const module = context.server.moduleGraph.getModuleById(resolvedChannelsRegistryId)
      if (module) context.server.moduleGraph.invalidateModule(module)
    },
    resolveId: {
      filter: { id: /^#vitehub\/channels\/registry$/ },
      handler(id) {
        if (id === CHANNELS_REGISTRY_ID) return resolvedChannelsRegistryId
      },
    },
    load: {
      filter: { id: /^\0#vitehub\/channels\/registry$/ },
      handler(id) {
        if (id === resolvedChannelsRegistryId) return renderRegistry(definitions, agentChannels, databaseImport, queueImport)
      },
    },
  }
}

import { existsSync, readdirSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { isDefinitionSourceFile, writeFileIfChanged } from "./definition-catalog.ts"
import { addViteHubDevPeerDevHandler } from "./dev-peer.ts"
import { createNitroServerKit, ownAccessRouteMeta } from "./nitro-kit.ts"
import { collectOperationContributions, operationRpcPath, operationsOf } from "./operations.ts"
import { flattenPluginOptions } from "./contributions.ts"
import { readViteHubDevServerFile, removeViteHubDevServerFile, writeViteHubDevServerFile } from "./cli.ts"

import type { CollectedOperationContribution } from "./operations.ts"
import type { AnyOperation, OperationContributionEntry } from "./operation-definition.ts"
import type { AliasOptions } from "vite"

// The first of these plugins hosts the shared RPC. Its operations module also exports the handler factory.
const owners = new Set(["@vite-hub/kv/vite", "@vite-hub/blob/vite", "@vite-hub/email/vite", "@vite-hub/rate-limit/vite", "@vite-hub/forms/vite", "@vite-hub/sync/vite"])
const discoveryInstalled = Symbol.for("vitehub.operations.dev.discovery")

interface OperationDevServer {
  config: { root: string, base: string, server: { https?: unknown, middlewareMode?: unknown } }
  httpServer: {
    address(): string | { address: string, family: string, port: number } | null
    listening: boolean
    once(event: "listening" | "close", listener: () => void): unknown
  } | null
  resolvedUrls: { local: string[] } | null
}

/** Publish only the elected standalone transport; other Console policies retain their own discovery hook. */
export function publishStandaloneOperationServer(server: OperationDevServer): void {
  const http = server.httpServer
  // In middleware mode another server owns the listener and publishes it.
  if (!http || server.config.server.middlewareMode || Reflect.get(server, discoveryInstalled)) return
  const root = resolve(server.config.root)
  const handlers: unknown = Reflect.get(Object(Reflect.get(server.config, "nitro")), "handlers")
  if (!Array.isArray(handlers) || !handlers.some(handler => handler?.handler === resolve(root, ".vitehub/nitro/operations/rpc.mjs"))) return
  Reflect.set(server, discoveryInstalled, true)
  let ownedUrl: string | undefined
  const write = () => {
    const address = http.address()
    if (!address || typeof address === "string") return
    const host = address.address === "::" || address.address === "0.0.0.0" ? "localhost" : address.family === "IPv6" ? `[${address.address}]` : address.address
    const url = server.resolvedUrls?.local[0] ?? `${server.config.server.https ? "https" : "http"}://${host}:${address.port}${server.config.base}`
    try {
      writeViteHubDevServerFile(root, { root, url })
      ownedUrl = url
    }
    catch { /* A read-only root can use VITEHUB_DEV_SERVER_URL. */ }
  }
  if (http.listening) write()
  else http.once("listening", write)
  http.once("close", () => {
    try {
      if (ownedUrl && readViteHubDevServerFile(root)?.url === ownedUrl) removeViteHubDevServerFile(root)
    }
    catch { /* Discovery is advisory. */ }
  })
}

/** Standalone primitives share one local Nitro RPC. The root integration owns its own access policy. */
export async function installStandaloneOperationRpc(config: { root?: string, plugins?: readonly unknown[] }, command: "serve" | "build", module: string): Promise<void> {
  if (command !== "serve") return
  const plugins = await flattenPluginOptions(config.plugins)
  if (plugins.some(plugin => Reflect.get(plugin, "name") === "vite-hub/dependencies" || Reflect.get(plugin, "name") === "vite-hub/console")) return
  const contributions = (await collectOperationContributions(plugins)).filter(source => source.runtime !== false)
  const owner = contributions.find(source => owners.has(source.plugin))
  if (!owner || !contributions.some(source => source.module === module && owners.has(source.plugin))) return
  // Refresh after each owner reads its config: a later plugin may discover more operations, such as Forms.
  const root = resolve(config.root ?? process.cwd())
  const handler = resolve(root, ".vitehub/nitro/operations/rpc.mjs")
  const source = [
    `import { createStandaloneOperationHandler } from ${JSON.stringify(owner.module)}`,
    ...contributions.map((entry, index) => `import * as source${index} from ${JSON.stringify(entry.module)}`),
    `export default createStandaloneOperationHandler([${contributions.map((entry, index) => `{ operations: source${index}[${JSON.stringify(entry.export)}], plugin: ${JSON.stringify(entry.plugin)} }`).join(", ")}], ${JSON.stringify(root)})`,
    "",
  ].join("\n")
  await writeFileIfChanged(handler, source)
  const kit = createNitroServerKit(Reflect.get(config, "nitro"))
  // The route answers only calls that the Vite process signed.
  kit.addHandler({ handler, meta: { ...ownAccessRouteMeta }, route: operationRpcPath })
  // Nitro's dev worker never sees the client's address. The Vite process signs loopback requests for the route.
  const devHandlers: unknown = kit.config.devHandlers
  const signed: Array<{ handler?: unknown, route?: string }> = Array.isArray(devHandlers) ? [...devHandlers] : []
  addViteHubDevPeerDevHandler(signed)
  kit.config.devHandlers = signed
  Reflect.set(config, "nitro", kit.config)
}

/**
 * The operation modules of an app: each file directly in `operations/` of a server directory, such as
 * `server/operations/reports.ts`. Its default export holds one operation or a list. Files in subfolders are helpers.
 */
export function discoverOperationModules(serverDirs: readonly string[]): OperationContributionEntry[] {
  return serverDirs.flatMap((directory) => {
    const folder = resolve(directory, "operations")
    if (!existsSync(folder)) return []
    return readdirSync(folder, { withFileTypes: true })
      .filter(entry => entry.isFile() && !entry.name.startsWith(".") && isDefinitionSourceFile(entry.name))
      .map(entry => entry.name)
      .sort()
      .map(name => ({ export: "default", module: resolve(folder, name) }))
  })
}

/** How Vite resolves the imports of an operation module: from `root`, with the aliases and tsconfig paths of the app. */
export interface OperationModuleResolution {
  alias?: AliasOptions
  onViteDependencies?: (files: readonly string[]) => void
  root: string
  tsconfigPaths?: boolean
}

/**
 * Reads the operations of each contribution. Without `resolution`, Node imports each module. With it, Vite loads
 * TypeScript source with the resolution of the app, so imports without an extension, aliases, and tsconfig paths work.
 * Node imports the other modules, such as CommonJS or a built package, and Vite loads those that Node cannot.
 */
export async function loadOperationContributions(contributions: readonly CollectedOperationContribution[], resolution?: OperationModuleResolution): Promise<PromiseSettledResult<AnyOperation[]>[]> {
  const modules = await importOperationModules([...new Set(contributions.filter(contribution => !contribution.load).map(contribution => contribution.module))], resolution)
  return await Promise.allSettled(contributions.map(async (contribution) => {
    if (contribution.load) return operationsOf(await contribution.load())
    const loaded = modules.get(contribution.module)
    if (loaded?.status === "rejected") throw loaded.reason
    return operationsOf(Reflect.get(Object(loaded?.value), contribution.export))
  }))
}

async function importOperationModules(modules: readonly string[], resolution: OperationModuleResolution | undefined): Promise<Map<string, PromiseSettledResult<unknown>>> {
  const source = resolution ? modules.filter(module => /\.(?:cts|mts|ts|tsx)$/.test(module)) : []
  const loaded = new Map<string, PromiseSettledResult<unknown>>()
  for (const module of modules.filter(module => !source.includes(module))) {
    const [result] = await Promise.allSettled([import(/* @vite-ignore */ isAbsolute(module) ? pathToFileURL(module).href : module)])
    loaded.set(module, result!)
  }
  if (!resolution) return loaded
  const retried = [...source, ...modules.filter(module => loaded.get(module)?.status === "rejected" && !module.endsWith(".cjs"))]
  if (retried.length) for (const [module, result] of await importWithVite(retried, resolution)) loaded.set(module, result)
  return loaded
}

async function importWithVite(modules: readonly string[], resolution: OperationModuleResolution): Promise<Map<string, PromiseSettledResult<unknown>>> {
  const entry = resolve(resolution.root, ".vitehub/operations/modules.mjs")
  const code = `export default await Promise.allSettled([${modules.map(module => `import(${JSON.stringify(module)})`).join(", ")}])`
  const { runnerImport } = await import("vite")
  try {
    const { dependencies, module } = await runnerImport<{ default: PromiseSettledResult<unknown>[] }>(entry, {
      configFile: false,
      logLevel: "silent",
      plugins: [{
        name: "vitehub:operation-modules",
        load: id => id === entry ? code : undefined,
        resolveId: id => id === entry ? entry : undefined,
      }],
      resolve: { alias: resolution.alias, tsconfigPaths: resolution.tsconfigPaths },
      root: resolution.root,
    })
    resolution.onViteDependencies?.(dependencies)
    return new Map(modules.map((name, index) => [name, module.default[index]!]))
  }
  catch (reason) {
    return new Map(modules.map(name => [name, { reason, status: "rejected" }]))
  }
}

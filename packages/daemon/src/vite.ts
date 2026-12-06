import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"

import { findDefaultExportCall, objectProperties, scanModule, staticString } from "@vite-hub/internal/build/scan-module"
import { getDeploymentHost, resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { discoverDaemons } from "@vite-hub/internal/definition-catalog"
import { resolveHost } from "@vite-hub/internal/hosting"
import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { cloneRecord } from "@vite-hub/internal/object"

import { daemonBinding, daemonClassName, daemonMigrationTag } from "./cloudflare.ts"
import { daemonErrors } from "./errors.ts"
import { daemonMemoryBytes, defaultDaemonShutdownTimeout } from "./index.ts"

import type { DiscoveredDefinition } from "@vite-hub/internal/definition-catalog"
import type { ViteHubInspectionContributor } from "@vite-hub/internal/inspect"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { Plugin, Rollup, UserConfig } from "vite"

export { discoverDaemons }

export const DAEMON_VITE_PLUGIN_NAME = "@vite-hub/daemon/vite"

/** The module specifiers that the generated Nitro plugin imports. `vite-hub` passes its own subpaths. */
export interface DaemonImports {
  /** `startDaemons`. */
  runtime: string
  /** `daemonOperations`. */
  operations: string
  /** `createDatabaseDaemonStore`. */
  database: string
  /** The Database registry of the app, with `useDatabase()`. */
  databases: string
  /** `useLeases()`. */
  leases: string
  /** `startCloudflareDaemons` and `createDaemonObjectClass`. */
  cloudflare: string
}

const defaultImports: DaemonImports = {
  runtime: "@vite-hub/daemon/runtime",
  operations: "@vite-hub/daemon/operations",
  database: "@vite-hub/daemon/database",
  databases: "@vite-hub/database/runtime/registry",
  leases: "@vite-hub/database",
  cloudflare: "@vite-hub/daemon/cloudflare",
}

export interface HubDaemonOptions {
  /** The app has a ViteHub Database. Daemons keep their records and Leases in its Default Database. */
  database?: boolean
  imports?: Partial<DaemonImports>
}

/** A discovered Daemon with the options that the build reads from its file. */
export interface DiscoveredDaemon extends DiscoveredDefinition {
  memory?: string
  shutdownTimeout?: string
}

/**
 * The `memory` and `shutdownTimeout` literals of `defineDaemon()`. `memory` must be a string literal such as `"1GB"`,
 * because a host can size the Daemon process from it before the app runs.
 */
export function readDaemonOptions(source: string, file: string): { memory?: string, shutdownTimeout?: string } {
  const options = findDefaultExportCall(scanModule(source, file), ["defineDaemon"])?.options
  if (!options) return {}
  const read: { memory?: string, shutdownTimeout?: string } = {}
  for (const property of objectProperties(options)) {
    if (property.key === "shutdownTimeout") read.shutdownTimeout = staticString(property.value)
    if (property.key !== "memory") continue
    const memory = staticString(property.value)
    if (memory === undefined || daemonMemoryBytes(memory) === undefined) {
      throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The Daemon ${file} sets \`memory\` to a value that the build cannot read. Use a string literal such as "1GB" or "512MB".` })
    }
    read.memory = memory
  }
  return read
}

function readDaemons(projectRoot: string, serverDirs: readonly string[] | undefined): DiscoveredDaemon[] {
  return discoverDaemons({ rootDir: projectRoot, serverDirs }).map(daemon => ({ ...daemon, ...readDaemonOptions(readFileSync(daemon.handler, "utf8"), daemon.handler) }))
}

function daemonEntries(daemons: readonly DiscoveredDefinition[]): string[] {
  return daemons.map((daemon, index) => `import daemon${index} from ${JSON.stringify(daemon.handler)}`)
}

function daemonMap(daemons: readonly DiscoveredDefinition[]): string {
  return `{ ${daemons.map((daemon, index) => `${JSON.stringify(daemon.name)}: daemon${index}`).join(", ")} }`
}

/** The generated Nitro plugin that starts the Daemons on each server. */
export function renderDaemonPlugin(daemons: readonly DiscoveredDefinition[], imports: DaemonImports, database: boolean): string {
  return [
    "import { definePlugin } from \"nitro\"",
    `import { startDaemons } from ${JSON.stringify(imports.runtime)}`,
    ...database
      ? [
          `import { createDatabaseDaemonStore } from ${JSON.stringify(imports.database)}`,
          `import { useDatabase } from ${JSON.stringify(imports.databases)}`,
          `import { useLeases } from ${JSON.stringify(imports.leases)}`,
        ]
      : [],
    ...daemonEntries(daemons),
    "",
    "export default definePlugin((nitroApp) => {",
    "  if (import.meta.prerender) return",
    "  startDaemons(nitroApp, {",
    `    daemons: ${daemonMap(daemons)},`,
    ...database ? ["    database: () => ({ store: createDatabaseDaemonStore(() => useDatabase().db), leases: useLeases() }),"] : [],
    "  })",
    "})",
    "",
  ].join("\n")
}

/**
 * The generated Nitro plugin of the Cloudflare build. The first Worker event of each isolate, a request, a cron, a
 * queue batch, or an email, calls `ensure()` on the Durable Object of each Daemon.
 */
export function renderCloudflareDaemonPlugin(daemons: readonly DiscoveredDefinition[], imports: DaemonImports): string {
  return [
    "import { definePlugin } from \"nitro\"",
    `import { startCloudflareDaemons } from ${JSON.stringify(imports.cloudflare)}`,
    ...daemonEntries(daemons),
    "",
    "export default definePlugin((nitroApp) => {",
    "  if (import.meta.prerender) return",
    `  const ensure = startCloudflareDaemons({ daemons: ${daemonMap(daemons)} })`,
    "  nitroApp.hooks.hook(\"request\", event => ensure(event.req.runtime.cloudflare))",
    "  for (const hook of [\"cloudflare:scheduled\", \"cloudflare:queue\", \"cloudflare:email\"]) nitroApp.hooks.hook(hook, ensure)",
    "})",
    "",
  ].join("\n")
}

/** The module that defines the `ViteHubDaemon` Durable Object class. The Worker entry exports it. */
export function renderDaemonObjectModule(daemons: readonly DiscoveredDefinition[], imports: DaemonImports): string {
  return [
    "import { DurableObject } from \"cloudflare:workers\"",
    `import { createDaemonObjectClass } from ${JSON.stringify(imports.cloudflare)}`,
    ...daemonEntries(daemons),
    "",
    `export const ${daemonClassName} = createDaemonObjectClass(DurableObject, { daemons: ${daemonMap(daemons)} })`,
    "",
  ].join("\n")
}

const objectChunk = "daemon-cloudflare-object.mjs"
const objectPluginName = "vitehub-daemon-cloudflare-object"
const daemonCloudflareModules = new WeakSet<object>()

function daemonObjectExportPlugin(file: string): Rollup.Plugin {
  return {
    name: objectPluginName,
    buildStart() {
      this.emitFile({ type: "chunk", id: file, fileName: objectChunk, preserveSignature: "strict" })
    },
    renderChunk(code, chunk) {
      if (!chunk.isEntry || !/^index\.m?js$/.test(chunk.fileName)) return null
      return { code: `${code}\nexport { ${daemonClassName} } from "./${objectChunk}"\n`, map: null }
    },
  }
}

interface NitroModuleTarget {
  hooks: { hook: (name: "compiled", callback: () => Promise<void>) => void }
  options: { cloudflare?: { deployConfig?: boolean }, output: { serverDir: string }, preset?: unknown, rollupConfig?: { plugins?: unknown } & Record<string, unknown> }
}

function addDaemonBinding(config: Record<string, unknown>): void {
  const durableObjects = cloneRecord(config.durable_objects)
  const bindings = Array.isArray(durableObjects.bindings) ? [...durableObjects.bindings] : []
  if (!bindings.some(binding => cloneRecord(binding).name === daemonBinding)) bindings.push({ class_name: daemonClassName, name: daemonBinding })
  config.durable_objects = { ...durableObjects, bindings }
}

function appendDaemonMigration(config: Record<string, unknown>): void {
  const migrations = Array.isArray(config.migrations) ? [...config.migrations] : []
  const declared = migrations.some(migration => ["new_sqlite_classes", "new_classes"].some(key => [cloneRecord(migration)[key]].flat().includes(daemonClassName)))
  if (!declared) migrations.push({ new_sqlite_classes: [daemonClassName], tag: daemonMigrationTag })
  config.migrations = migrations
}

async function finalizeDaemonWrangler(serverDir: string): Promise<void> {
  const file = join(serverDir, "wrangler.json")
  const config = cloneRecord(JSON.parse(await readFile(file, "utf8")))
  addDaemonBinding(config)
  appendDaemonMigration(config)
  if (config.env) {
    config.env = Object.fromEntries(Object.entries(cloneRecord(config.env)).map(([name, value]) => {
      const environment = cloneRecord(value)
      addDaemonBinding(environment)
      if (Array.isArray(environment.migrations)) appendDaemonMigration(environment)
      return [name, environment]
    }))
  }
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`)
}

function addDaemonCloudflareModule(nitro: Record<string, unknown>, objectFile: string): void {
  const modules = Array.isArray(nitro.modules) ? nitro.modules : []
  const module = (target: NitroModuleTarget) => {
    if (target.options.preset === "nitro-prerender") return
    const rollupConfig = target.options.rollupConfig ??= {}
    const plugins = [rollupConfig.plugins ?? []].flat()
    if (plugins.some(plugin => cloneRecord(plugin).name === objectPluginName)) return
    rollupConfig.plugins = [...plugins, daemonObjectExportPlugin(objectFile)]
    target.hooks.hook("compiled", async () => {
      if (!target.options.cloudflare?.deployConfig) return
      await finalizeDaemonWrangler(target.options.output.serverDir)
    })
  }
  daemonCloudflareModules.add(module)
  nitro.modules = [...modules.filter(entry => !daemonCloudflareModules.has(entry)), module]
}

function writeIfChanged(file: string, contents: string): void {
  if (existsSync(file) && readFileSync(file, "utf8") === contents) return
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, contents)
}

/**
 * Daemons in a ViteHub app: each `server/daemons/<path>.ts` or `<path>.daemon.ts` that default-exports `defineDaemon()`
 * runs on one server of the deployment. The plugin writes a Nitro plugin that starts them. The node host runs them.
 * Other hosts fail the build.
 */
export function hubDaemon(options: HubDaemonOptions = {}): Plugin & {
  vitehub: { operations: OperationContributions, inspect: () => ViteHubInspectionContributor | undefined }
} {
  const imports: DaemonImports = { ...defaultImports, ...options.imports }
  let projectRoot = process.cwd()
  let serverDirs: readonly string[] | undefined
  return {
    name: DAEMON_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      operations: () => discoverDaemons({ rootDir: projectRoot, serverDirs }).length
        ? [{ export: "daemonOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).daemonOperations, module: imports.operations }]
        : [],
      inspect: () => {
        const daemons = readDaemons(projectRoot, serverDirs)
        return daemons.length
          ? {
            definitions: [{
              kind: "daemon",
              label: "Daemons",
              list: () => daemons.map(daemon => ({
                fields: [
                  { label: "Shutdown timeout", value: daemon.shutdownTimeout ?? defaultDaemonShutdownTimeout },
                  ...daemon.memory ? [{ label: "Memory", value: daemon.memory }] : [],
                ],
                file: relativeDefinitionFile(projectRoot, daemon.handler),
                name: daemon.name,
                source: daemon.source ?? "server-daemons",
              })),
            }],
          }
          : undefined
      },
    },
    config: {
      handler(config: UserConfig, env) {
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const daemons = readDaemons(projectRoot, serverDirs)
        const directory = resolve(projectRoot, ".vitehub/nitro/daemon")
        if (!daemons.length) {
          rmSync(directory, { force: true, recursive: true })
          return
        }
        const host = resolveHost({ hosting: getDeploymentHost(config), nitro: Reflect.get(config, "nitro") })
        const cloudflare = env.command === "build" && host === "cloudflare"
        if (env.command === "build" && host && host !== "node" && !cloudflare) {
          const files = daemons.map(daemon => relative(projectRoot, daemon.handler)).join(", ")
          throw host === "vercel"
            ? daemonErrors.DAEMON_HOST_NOT_YET({ host, files })
            : daemonErrors.DAEMON_HOST_UNSUPPORTED({ host, files })
        }
        const plugin = join(directory, "plugin.mjs")
        writeIfChanged(plugin, cloudflare ? renderCloudflareDaemonPlugin(daemons, imports) : renderDaemonPlugin(daemons, imports, Boolean(options.database)))
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        kit.addPlugin(plugin)
        if (cloudflare) {
          const objectFile = join(directory, "object.mjs")
          writeIfChanged(objectFile, renderDaemonObjectModule(daemons, imports))
          addDaemonCloudflareModule(kit.config, objectFile)
        }
        Reflect.set(config, "nitro", kit.config)
      },
    },
  }
}

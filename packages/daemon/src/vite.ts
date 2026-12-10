import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { dirname, join, relative, resolve } from "node:path"

import { argumentExpression, defaultExportExpression, dynamic, objectProperties, scanModule, staticString, staticValue, unwrapExpression } from "@vite-hub/internal/build/scan-module"
import { getDeploymentHost, isProductionBuild, resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { discoverDaemons } from "@vite-hub/internal/definition-catalog"
import { resolveHost } from "@vite-hub/internal/hosting"
import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { cloneRecord, isRecord } from "@vite-hub/internal/object"

import { daemonBinding, daemonClassName, daemonMigrationTag } from "./cloudflare.ts"
import { collectDaemonContributions } from "./contributions.ts"
import { daemonErrors } from "./errors.ts"
import { daemonMemoryBytes, defaultDaemonShutdownTimeout } from "./index.ts"
import { prepareVercelDaemons, staleVercelDaemonFiles, vercelDaemonDockerfile, vercelPrepareCommand } from "./vercel.ts"

import type { ViteHubCliContributor } from "@vite-hub/internal/cli"
import type { ObjectExpression, ScannedModule } from "@vite-hub/internal/build/scan-module"
import type { DiscoveredDefinition } from "@vite-hub/internal/definition-catalog"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { ViteHubInspectionContributor } from "@vite-hub/internal/inspect"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { Nitro } from "nitro/types"
import type { Plugin, Rollup, UserConfig } from "vite"

export { discoverDaemons }
export { collectDaemonContributions } from "./contributions.ts"
export type { DaemonContributingPlugin, DaemonContribution } from "./contributions.ts"

/** The `source` of a Daemon that a Vite plugin contributes through `vitehub.daemons`. */
export const contributedDaemonSource = "vite-plugin-contribution"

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
  vercelBuildArgs?: () => readonly string[]
}

/** The options of `defineDaemon()` that the build reads from the file. */
export interface DaemonBuildOptions {
  instances?: 0 | 1
  memory?: string
  shutdownTimeout?: string
}

/** A discovered Daemon with the options that the build reads from its file. */
export interface DiscoveredDaemon extends DiscoveredDefinition, DaemonBuildOptions {
  /** Why a Vite plugin contributes the Daemon. */
  reason?: string
}

function daemonOptions(module: ScannedModule): ObjectExpression | undefined {
  const definition = defaultExportExpression(module)
  if (definition?.type === "ObjectExpression") return definition
  if (definition?.type !== "CallExpression") return
  const named = new Set(["defineDaemon"])
  const namespaces = new Set<string>()
  for (const statement of module.program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue
    if (statement.source.value !== "vite-hub/daemon" && statement.source.value !== "@vite-hub/daemon") continue
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name)
      if (specifier.type !== "ImportSpecifier" || specifier.importKind === "type") continue
      const imported = specifier.imported.type === "Identifier" ? specifier.imported.name : specifier.imported.value
      if (imported === "defineDaemon") named.add(specifier.local.name)
    }
  }
  const callee = unwrapExpression(definition.callee)
  const known = callee.type === "Identifier" && named.has(callee.name)
    || callee.type === "MemberExpression" && callee.object.type === "Identifier" && namespaces.has(callee.object.name)
    && (callee.computed ? callee.property.type === "Literal" && callee.property.value === "defineDaemon" : callee.property.type === "Identifier" && callee.property.name === "defineDaemon")
  if (!known) return
  const options = argumentExpression(definition.arguments[0])
  if (options?.type === "ObjectExpression") return options
}

function readInstances(options: ObjectExpression, file: string, spread = false): 0 | 1 | typeof dynamic | undefined {
  let inherited = false
  for (const property of objectProperties(options).reverse()) {
    if (property.node.type === "SpreadElement") {
      const argument = unwrapExpression(property.node.argument)
      if (argument.type !== "ObjectExpression") return dynamic
      const instances = readInstances(argument, file, true)
      if (instances !== undefined) return instances
    }
    else if (property.key === "instances") {
      const instances = property.value && staticValue(property.value)
      if (instances === 0 || instances === 1) return instances
      throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The Daemon ${file} sets \`instances\` to a value that the build cannot read. Use the literal 0 or 1.` })
    }
    else if (property.computed && property.key === undefined) return dynamic
    else if (!spread && property.key === "__proto__" && !property.computed && !property.node.shorthand && !property.node.method && property.node.kind === "init") inherited = true
  }
  return inherited ? dynamic : undefined
}

/**
 * The `instances`, `memory` and `shutdownTimeout` literals of `defineDaemon()`. `memory` must be a string literal such
 * as `"1GB"` and `instances` must be `0` or `1`, because a host can size or scale the Daemon before the app runs.
 */
export function readDaemonOptions(source: string, file: string, requireStaticInstances = true): DaemonBuildOptions {
  const options = daemonOptions(scanModule(source, file))
  const instances = options ? readInstances(options, file) : dynamic
  if (instances === dynamic && requireStaticInstances) {
    throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The build cannot determine the instance count of the Daemon ${file}. Default-export defineDaemon({ ... }) with an inline options object. Put a literal \`instances: 0\` or \`instances: 1\` after any spreads or computed keys that could set it.` })
  }
  if (!options) return {}
  const read: DaemonBuildOptions = instances === 0 || instances === 1 ? { instances } : {}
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

function readDaemons(projectRoot: string, serverDirs: readonly string[] | undefined, requireStaticInstances: boolean, contributed: readonly DiscoveredDaemon[]): DiscoveredDaemon[] {
  const daemons = discoverDaemons({ rootDir: projectRoot, serverDirs }).map(daemon => ({ ...daemon, ...readDaemonOptions(readFileSync(daemon.handler, "utf8"), daemon.handler, requireStaticInstances) }))
  for (const daemon of contributed) {
    const file = daemons.find(found => found.name === daemon.name)
    if (file) throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `Two Daemons are named ${JSON.stringify(daemon.name)}: ${relative(projectRoot, file.handler)} and the Daemon that ${daemon.reason ?? "a Vite plugin"} adds. Rename the file.` })
    daemons.push(daemon)
  }
  return daemons.sort((left, right) => left.name.localeCompare(right.name))
}

function daemonEntries(daemons: readonly DiscoveredDefinition[]): string[] {
  return daemons.map((daemon, index) => `import daemon${index} from ${JSON.stringify(daemon.handler)}`)
}

function daemonMap(daemons: readonly DiscoveredDefinition[]): string {
  return `{ ${daemons.map((daemon, index) => `${JSON.stringify(daemon.name)}: daemon${index}`).join(", ")} }`
}

/**
 * The generated Nitro plugin that starts the Daemons on each server. A Vercel build starts them with
 * `startVercelDaemons()`, so only a Daemon container runs one.
 */
export function renderDaemonPlugin(daemons: readonly DiscoveredDefinition[], imports: DaemonImports, database: boolean, vercel = false): string {
  const start = vercel ? "startVercelDaemons" : "startDaemons"
  return [
    "import { definePlugin } from \"nitro\"",
    `import { ${start} } from ${JSON.stringify(imports.runtime)}`,
    ...database
      ? [
          `import { createDatabaseDaemonStore } from ${JSON.stringify(imports.database)}`,
          `import { useDatabase } from ${JSON.stringify(imports.databases)}`,
          `import { joinTransaction, useLeases } from ${JSON.stringify(imports.leases)}`,
        ]
      : [],
    ...daemonEntries(daemons),
    "",
    "export default definePlugin((nitroApp) => {",
    "  if (import.meta.prerender) return",
    `  ${start}(nitroApp, {`,
    `    daemons: ${daemonMap(daemons)},`,
    ...database ? ["    database: () => ({ store: createDatabaseDaemonStore(() => useDatabase().db, { joinTransaction }), leases: useLeases() }),"] : [],
    "  })",
    "})",
    "",
  ].join("\n")
}

function checkVercelBuild(projectRoot: string, daemons: readonly DiscoveredDaemon[], options: HubDaemonOptions): void {
  const files = daemons.map(daemon => relative(projectRoot, daemon.handler)).join(", ")
  if (!options.database) throw daemonErrors.DAEMON_VERCEL_DATABASE_REQUIRED({ files })
  if (process.env.VERCEL_ENV === "preview") {
    console.warn(`[vitehub:daemon] Vercel runs Daemons only on production deployments. This preview deployment does not run them: ${files}.`)
    return
  }
  const stale = staleVercelDaemonFiles(projectRoot, daemons, options.vercelBuildArgs?.())
  if (stale.length) {
    const missing = stale.filter(name => !existsSync(join(projectRoot, name)))
    throw daemonErrors.DAEMON_VERCEL_CONFIG_STALE({ command: vercelPrepareCommand(projectRoot), files: stale.join(", "), missing: missing.join(", ") })
  }
}

function checkVercelRuntime(nitro: Nitro): void {
  const runtime = nitro.options.vercel?.functions?.runtime
  if (runtime && !/^nodejs(?:22|24)\.x$/.test(runtime)) {
    throw daemonErrors.DAEMON_VERCEL_RUNTIME_UNSUPPORTED({ runtime })
  }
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
 * runs on one server of the deployment. The plugin writes a Nitro plugin that starts them. The node host runs them, the
 * cloudflare host runs each in a Durable Object, and a Vercel production deployment runs each in a Vercel Daemon
 * container. Other hosts fail the build.
 */
export function hubDaemon(options: HubDaemonOptions = {}): Plugin & {
  vitehub: { cli: ViteHubCliContributor, operations: OperationContributions, inspect: () => ViteHubInspectionContributor | undefined }
} {
  const imports: DaemonImports = { ...defaultImports, ...options.imports }
  let projectRoot = process.cwd()
  let serverDirs: readonly string[] | undefined
  let host: ViteHubHost | undefined
  let contributed: DiscoveredDaemon[] = []
  const daemonsOf = (requireStaticInstances = false) => readDaemons(projectRoot, serverDirs, requireStaticInstances, contributed)
  return {
    name: DAEMON_VITE_PLUGIN_NAME,
    enforce: "pre",
    vitehub: {
      cli: {
        namespaces: [{
          defaultFeature: "prepare",
          description: "Write the host files that a deploy reads before it builds the app.",
          features: [{
            description: "Write the `daemons` of vercel.json and Dockerfile.vitehub for the Vercel host.",
            name: "prepare",
            run(args, context) {
              if (args.includes("--help") || args.includes("-h")) {
                context.stdout.write("Usage: vitehub prepare\n\nWrite the `daemons` of vercel.json, Dockerfile.vitehub, and its .dockerignore for the Vercel host.\n")
                return 0
              }
              if (host !== "vercel") {
                context.stdout.write(`prepare: the ${host ?? "node"} host needs no prepared files.\n`)
                return 0
              }
              const changed = prepareVercelDaemons(projectRoot, daemonsOf(true), options.vercelBuildArgs?.())
              context.stdout.write(changed.length ? `prepare: wrote ${changed.join(", ")}. Commit them.\n` : `prepare: vercel.json and ${vercelDaemonDockerfile} are up to date.\n`)
              return 0
            },
            usage: "vitehub prepare",
          }],
          name: "prepare",
        }],
      },
      operations: () => daemonsOf().length
        ? [{ export: "daemonOperations", load: async () => (await import(/* @vite-ignore */ import.meta.url.endsWith(".ts") ? "./operations.ts" : "./operations.js")).daemonOperations, module: imports.operations }]
        : [],
      inspect: () => {
        const daemons = daemonsOf(host === "vercel")
        return daemons.length
          ? {
            definitions: [{
              kind: "daemon",
              label: "Daemons",
              list: () => daemons.map(daemon => ({
                fields: [
                  { label: "Shutdown timeout", value: daemon.shutdownTimeout ?? defaultDaemonShutdownTimeout },
                  ...daemon.memory ? [{ label: "Memory", value: daemon.memory }] : [],
                  ...daemon.instances === 0 ? [{ label: "Instances", value: "0" }] : [],
                  ...daemon.reason ? [{ label: "Reason", value: daemon.reason }] : [],
                ],
                file: relativeDefinitionFile(projectRoot, daemon.handler),
                name: daemon.name,
                source: daemon.source ?? "server-daemons",
              })),
            }],
            providerOutput: host === "vercel"
              ? [
                  { description: "Vercel Daemons, written by `vitehub prepare`", owner: "daemon", path: join(projectRoot, "vercel.json") },
                  { description: "Vercel Daemon images, written by `vitehub prepare`", owner: "daemon", path: join(projectRoot, vercelDaemonDockerfile) },
                ]
              : [],
          }
          : undefined
      },
    },
    config: {
      async handler(config: UserConfig, env) {
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const found = await collectDaemonContributions(config.plugins, { plugins: config.plugins, projectRoot, root: resolve(config.root ?? process.cwd()), serverDirs })
        contributed = found.map(daemon => ({ handler: daemon.definition.module, name: daemon.name, source: contributedDaemonSource, ...daemon.reason ? { reason: daemon.reason } : {} }))
        const directory = resolve(projectRoot, ".vitehub/nitro/daemon")
        host = resolveHost({ hosting: getDeploymentHost(config), nitro: Reflect.get(config, "nitro") })
        const vercel = env.command === "build" && host === "vercel"
        const cloudflare = env.command === "build" && host === "cloudflare"
        const checkDeployment = vercel && isProductionBuild(config, env) && Reflect.get(config, "vitehubCliDiscovery") !== true
        const daemons = daemonsOf(checkDeployment && process.env.VERCEL_ENV !== "preview")
        if (!daemons.length) {
          rmSync(directory, { force: true, recursive: true })
          return
        }
        if (checkDeployment) checkVercelBuild(projectRoot, daemons, options)
        else if (env.command === "build" && host && host !== "node" && !vercel && !cloudflare) {
          const files = daemons.map(daemon => relative(projectRoot, daemon.handler)).join(", ")
          throw daemonErrors.DAEMON_HOST_UNSUPPORTED({ host, files })
        }
        const plugin = join(directory, "plugin.mjs")
        writeIfChanged(plugin, cloudflare ? renderCloudflareDaemonPlugin(daemons, imports) : renderDaemonPlugin(daemons, imports, Boolean(options.database), vercel))
        const kit = createNitroServerKit(Reflect.get(config, "nitro"))
        kit.addPlugin(plugin)
        if (checkDeployment && process.env.VERCEL_ENV !== "preview") {
          const hooks = isRecord(kit.config.hooks) ? kit.config.hooks : {}
          const existing = hooks["build:config"]
          kit.config.hooks = { ...hooks, "build:config": async (nitro: Nitro, build: unknown) => {
            if (typeof existing === "function") await existing(nitro, build)
            checkVercelRuntime(nitro)
          } }
        }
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

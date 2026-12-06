import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"

import { findDefaultExportCall, objectProperties, scanModule, staticString, staticValue } from "@vite-hub/internal/build/scan-module"
import { getDeploymentHost, isProductionBuild, resolveViteHubProjectRoot, VITEHUB_PROJECT_ROOT, VITEHUB_SERVER_DIRS } from "@vite-hub/internal/build/vite"
import { discoverDaemons } from "@vite-hub/internal/definition-catalog"
import { resolveHost } from "@vite-hub/internal/hosting"
import { relativeDefinitionFile } from "@vite-hub/internal/inspect"
import { createNitroServerKit } from "@vite-hub/internal/nitro-kit"
import { isRecord } from "@vite-hub/internal/object"

import { daemonErrors } from "./errors.ts"
import { daemonMemoryBytes, defaultDaemonShutdownTimeout } from "./index.ts"
import { prepareVercelDaemons, staleVercelDaemonFiles, vercelDaemonDockerfile } from "./vercel.ts"

import type { ViteHubCliContributor } from "@vite-hub/internal/cli"
import type { DiscoveredDefinition } from "@vite-hub/internal/definition-catalog"
import type { ViteHubHost } from "@vite-hub/internal/deployment"
import type { ViteHubInspectionContributor } from "@vite-hub/internal/inspect"
import type { OperationContributions } from "@vite-hub/internal/operations"
import type { Nitro } from "nitro/types"
import type { Plugin, UserConfig } from "vite"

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
}

const defaultImports: DaemonImports = {
  runtime: "@vite-hub/daemon/runtime",
  operations: "@vite-hub/daemon/operations",
  database: "@vite-hub/daemon/database",
  databases: "@vite-hub/database/runtime/registry",
  leases: "@vite-hub/database",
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
export interface DiscoveredDaemon extends DiscoveredDefinition, DaemonBuildOptions {}

/**
 * The `instances`, `memory` and `shutdownTimeout` literals of `defineDaemon()`. `memory` must be a string literal such
 * as `"1GB"` and `instances` must be `0` or `1`, because a host can size or scale the Daemon before the app runs.
 */
export function readDaemonOptions(source: string, file: string): DaemonBuildOptions {
  const options = findDefaultExportCall(scanModule(source, file), ["defineDaemon"])?.options
  if (!options) return {}
  const read: DaemonBuildOptions = {}
  for (const property of objectProperties(options)) {
    if (property.key === "shutdownTimeout") read.shutdownTimeout = staticString(property.value)
    if (property.key === "instances") {
      const instances = property.value && staticValue(property.value)
      if (instances !== 0 && instances !== 1) {
        throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `The Daemon ${file} sets \`instances\` to a value that the build cannot read. Use the literal 0 or 1.` })
      }
      read.instances = instances
    }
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
          `import { useLeases } from ${JSON.stringify(imports.leases)}`,
        ]
      : [],
    ...daemons.map((daemon, index) => `import daemon${index} from ${JSON.stringify(daemon.handler)}`),
    "",
    "export default definePlugin((nitroApp) => {",
    "  if (import.meta.prerender) return",
    `  ${start}(nitroApp, {`,
    `    daemons: { ${daemons.map((daemon, index) => `${JSON.stringify(daemon.name)}: daemon${index}`).join(", ")} },`,
    ...database ? ["    database: () => ({ store: createDatabaseDaemonStore(() => useDatabase().db), leases: useLeases() }),"] : [],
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
  if (stale.length) throw daemonErrors.DAEMON_VERCEL_CONFIG_STALE({ files: stale.join(", ") })
}

function checkVercelRuntime(nitro: Nitro): void {
  const runtime = nitro.options.vercel?.functions?.runtime
  if (runtime && !/^nodejs(?:22|24)\.x$/.test(runtime)) {
    throw daemonErrors.DAEMON_DEFINITION_INVALID({ message: `ViteHub Daemon images run on Node.js 24 and cannot run a Vercel bundle targeting ${runtime}. Select a Node.js 22 or 24 Vercel runtime.` })
  }
}

function writeIfChanged(file: string, contents: string): void {
  if (existsSync(file) && readFileSync(file, "utf8") === contents) return
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, contents)
}

/**
 * Daemons in a ViteHub app: each `server/daemons/<path>.ts` or `<path>.daemon.ts` that default-exports `defineDaemon()`
 * runs on one server of the deployment. The plugin writes a Nitro plugin that starts them. The node host runs them, and
 * a Vercel production deployment runs each in a Vercel Daemon container. Other hosts fail the build.
 */
export function hubDaemon(options: HubDaemonOptions = {}): Plugin & {
  vitehub: { cli: ViteHubCliContributor, operations: OperationContributions, inspect: () => ViteHubInspectionContributor | undefined }
} {
  const imports: DaemonImports = { ...defaultImports, ...options.imports }
  let projectRoot = process.cwd()
  let serverDirs: readonly string[] | undefined
  let host: ViteHubHost | undefined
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
              const changed = prepareVercelDaemons(projectRoot, readDaemons(projectRoot, serverDirs), options.vercelBuildArgs?.())
              context.stdout.write(changed.length ? `prepare: wrote ${changed.join(", ")}. Commit them.\n` : `prepare: vercel.json and ${vercelDaemonDockerfile} are up to date.\n`)
              return 0
            },
            usage: "vitehub prepare",
          }],
          name: "prepare",
        }],
      },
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
                  ...daemon.instances === 0 ? [{ label: "Instances", value: "0" }] : [],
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
      handler(config: UserConfig, env) {
        const configuredRoot: unknown = Reflect.get(config, VITEHUB_PROJECT_ROOT)
        projectRoot = typeof configuredRoot === "string" ? resolve(configuredRoot) : resolveViteHubProjectRoot(resolve(config.root ?? process.cwd()))
        const dirs: unknown = Reflect.get(config, VITEHUB_SERVER_DIRS)
        serverDirs = Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : undefined
        const daemons = readDaemons(projectRoot, serverDirs)
        const directory = resolve(projectRoot, ".vitehub/nitro/daemon")
        host = resolveHost({ hosting: getDeploymentHost(config), nitro: Reflect.get(config, "nitro") })
        if (!daemons.length) {
          rmSync(directory, { force: true, recursive: true })
          return
        }
        const vercel = env.command === "build" && host === "vercel"
        const checkDeployment = vercel && isProductionBuild(config, env) && Reflect.get(config, "vitehubCliDiscovery") !== true
        if (checkDeployment) checkVercelBuild(projectRoot, daemons, options)
        else if (env.command === "build" && host && host !== "node" && host !== "vercel") {
          const files = daemons.map(daemon => relative(projectRoot, daemon.handler)).join(", ")
          throw host === "cloudflare"
            ? daemonErrors.DAEMON_HOST_NOT_YET({ host, files })
            : daemonErrors.DAEMON_HOST_UNSUPPORTED({ host, files })
        }
        const plugin = join(directory, "plugin.mjs")
        writeIfChanged(plugin, renderDaemonPlugin(daemons, imports, Boolean(options.database), vercel))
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
        Reflect.set(config, "nitro", kit.config)
      },
    },
  }
}

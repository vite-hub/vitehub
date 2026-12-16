import * as v from "valibot"
import { existsSync } from "node:fs"
import { readFile, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { collectDeploymentEnv, mergeDeploymentEnv } from "@vite-hub/internal/build/deployment-plan-output"
import { getDeploymentHost, viteHubEnvServerModulePath, viteHubGeneratedOwner } from "@vite-hub/internal/build/vite"
import { hostFromNitroPreset, resolveBuildHost } from "@vite-hub/internal/deployment"
import { appUrlError, createCliDiscoveryNitroCloser, writeCliFailure } from "@vite-hub/internal/cli"
import { callOperationFromCli } from "@vite-hub/internal/operations"
import { loadAllEnv, withViteStageServer } from "@vite-hub/internal/vite-stage"
import { formatRuntimeDiagnosticError } from "@vite-hub/runtime"

import type { ViteStageServerConfig } from "@vite-hub/internal/vite-stage"
import type { ViteHubCliContext, ViteHubCliContributor } from "@vite-hub/internal/cli"
import type { ServerEnvDescription, ServerEnvInspection, ServerEnvInspectionEntry } from "./types.ts"
import { envErrorDiagnostics } from "./error-diagnostics.ts"
import { isBlockingServerEnvEntry } from "./server.ts"
import { checkEnvExample, createEnvExample } from "./env-example.ts"
import { secretCliFeatures } from "./secret-cli.ts"

export { secretCliFeatures }

type EnvCliCommand = "check" | "example" | "list"

export interface EnvCliInspectInput {
  applicationRoot?: string
  env: NodeJS.ProcessEnv
  rootDir: string
  stderr: ViteHubCliContext["stderr"]
  stage: string
}

export interface EnvCliOptions {
  /** Replaces stage loading in tests. */
  inspect?: (input: EnvCliInspectInput) => Promise<ServerEnvInspection>
  describe?: (input: EnvCliInspectInput) => Promise<ServerEnvDescription>
  resolveProjectRoot: (viteRoot: string) => string
}

interface ParsedEnvCliArgs {
  check: boolean
  help: boolean
  json: boolean
  stage?: string
  url?: string
}

export interface EnvCliReport {
  entries: readonly ServerEnvInspectionEntry[]
  ok: boolean
  stage: string
}

const defaultEnvCliStage = "development"

function usage(command: EnvCliCommand): string {
  if (command === "example") return "vitehub env example [--check] [--stage <name>] [--json]"
  return command === "list" ? "vitehub env list [--stage <name> | --url <app>] [--json]" : `vitehub env ${command} [--stage <name>] [--json]`
}

const commandHelp: Record<EnvCliCommand, string> = {
  check: "Checks declared Server Env values. Exits with 1 when loadServerEnv() would fail.",
  example: "Writes .env.example from the Server Env declarations. With --check, exits with 1 when .env.example lacks a declared variable.",
  list: "Lists declared Server Env variables and their status. Values are never printed.",
}

function writeUsage(command: EnvCliCommand, stream: ViteHubCliContext["stdout"]): void {
  stream.write([
    `Usage: ${usage(command)}`,
    "",
    commandHelp[command],
    "",
    "Options:",
    `  --stage <name>  Load Vite env files for this mode. Defaults to ${defaultEnvCliStage}.`,
    "                  Variables from the current process take precedence.",
    ...(command === "list" ? ["  --url <app>     Ask the running app, such as a deployment, for the status of its values."] : []),
    ...(command === "example" ? ["  --check         Compare .env.example with the declarations and write nothing."] : []),
    "  --json          Print machine-readable output.",
    "  -h, --help      Show this help.",
    "",
  ].join("\n"))
}

function parseArgs(command: EnvCliCommand, args: string[]): ParsedEnvCliArgs {
  const parsed: ParsedEnvCliArgs = { check: false, help: false, json: false }
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === "-h" || arg === "--help") parsed.help = true
    else if (arg === "--json") parsed.json = true
    else if (command === "example" && arg === "--check") parsed.check = true
    else if (arg === "--stage" || arg.startsWith("--stage=")) {
      const value = arg === "--stage" ? args[++index] : arg.slice("--stage=".length)
      if (!value || value.startsWith("-")) throw envErrorDiagnostics.ENV_R0025({ message: "--stage requires a name." })
      parsed.stage = value
    }
    else if (command === "list" && (arg === "--url" || arg.startsWith("--url="))) {
      const value = arg === "--url" ? args[++index] : arg.slice("--url=".length)
      if (!value || value.startsWith("-")) throw envErrorDiagnostics.ENV_R0026({ message: "--url requires the app URL, such as --url https://app.example.com." })
      parsed.url = value
    }
    else throw envErrorDiagnostics.ENV_R0026({ message: `Unknown option: ${arg}` })
  }
  if (parsed.url && parsed.stage) throw envErrorDiagnostics.ENV_R0026({ message: "Pass --stage to read a local stage, or --url to ask the app, not both." })
  return parsed
}

function isInspection(value: unknown): value is ServerEnvInspection {
  return v.is(v.object({ entries: v.array(v.object({
    secret: v.boolean(), hasDefault: v.boolean(), path: v.optional(v.string()), provider: v.optional(v.string()), required: v.boolean(),
    source: v.picklist(["env", "literal", "provider"]), status: v.picklist(["available", "defaulted", "error", "invalid", "missing"]),
  })) }), value)
}

async function createStageModuleLoader(vite: typeof import("vite"), config: import("vite").InlineConfig, allowNuxtFallback = false, metadataOnly = false) {
  const nitro = createCliDiscoveryNitroCloser()
  // SAFETY: Vite's WebSocket type has a private brand. The headless CLI has no socket clients.
  const ws = {
    ...vite.createServerHotChannel(),
    clients: new Set(),
    handleInvoke: async () => ({ error: { name: "TransportError", message: "WebSocket transport is disabled during Env inspection." } }),
  } as unknown as import("vite").WebSocketServer
  const initialized = new Set<import("vite").DevEnvironment>()
  async function initEnvironment(environment: import("vite").DevEnvironment) {
    await environment.init()
    initialized.add(environment)
  }
  async function closeEnvironment(environment: import("vite").DevEnvironment | undefined) {
    if (!environment) return
    try { await environment.close() }
    catch (error) {
      if (initialized.has(environment) || !(error instanceof Error)
        || error.message !== `${environment.name} environment.pluginContainer called before initialized`) throw error
    }
  }
  let environment: import("vite").DevEnvironment | undefined
  let fallback: import("vite").RunnableDevEnvironment | undefined
  const close = async () => {
    try { await closeEnvironment(fallback) }
    finally {
      try { await closeEnvironment(environment) }
      finally {
        try { await ws.close() }
        finally { await nitro.close() }
      }
    }
  }
  try {
    const inlineConfig = { ...config, plugins: [...config.plugins ?? [], nitro.plugin], vitehubCliDiscovery: true, vitehubEnvMetadataOnly: metadataOnly }
    const resolved = await vite.resolveConfig(inlineConfig, "serve")
    if (metadataOnly) return { close, config: resolved, ssrLoadModule: undefined }
    const created = await resolved.environments.ssr!.dev.createEnvironment("ssr", resolved, { ws })
    environment = created
    await initEnvironment(created)
    let runnable: import("vite").RunnableDevEnvironment
    if (vite.isRunnableDevEnvironment(created)) runnable = created
    else {
      if (!allowNuxtFallback) throw envErrorDiagnostics.ENV_R0030({ message: "The SSR environment does not support runnable imports." })
      const runnableFallback = vite.createRunnableDevEnvironment("ssr", resolved, { hot: false, options: { dev: { moduleRunnerTransform: true } } })
      fallback = runnableFallback
      await initEnvironment(runnableFallback)
      runnable = runnableFallback
    }
    return {
      close,
      config: resolved,
      ssrLoadModule: async (url: string): Promise<Record<string, unknown>> => await runnable.runner.import(url),
    }
  }
  catch (error) {
    try { await close() }
    catch (closeError) {
      throw new AggregateError([error, closeError], `${formatRuntimeDiagnosticError(error)}\n[vitehub] Env could not close the stage after loading failed.`, { cause: error })
    }
    throw error
  }
}

async function loadStage<T>(input: EnvCliInspectInput, metadataOnly: boolean, read: (server: Awaited<ReturnType<typeof createStageModuleLoader>>) => Promise<T>): Promise<T> {
  const explicitEnv = { ...input.env }
  const vite = await import("vite")
  const projectRoot = input.applicationRoot ?? input.rootDir
  const hasNuxtConfig = ["js", "mjs", "cjs", "ts", "mts", "cts"].some(extension => existsSync(join(projectRoot, `nuxt.config.${extension}`)))
  const stageVite = {
    loadEnv: vite.loadEnv,
    async createServer(config: ViteStageServerConfig) {
      if (!hasNuxtConfig) return await createStageModuleLoader(vite, config, false, metadataOnly)
      const require = createRequire(join(projectRoot, "package.json"))
      // SAFETY: nuxt/kit owns loadNuxt. Resolve the application-installed version.
      const kit = await import(pathToFileURL(require.resolve("nuxt/kit")).href) as {
        loadNuxt: (options: { cwd: string, dev: true, envName: string, overrides: { devtools: { enabled: false }, vite: { mode: string, vitehubEnvMetadataOnly: boolean }, vitehubCliDiscovery: true }, ready: true }) => Promise<{ close: () => Promise<void>, options: { vite?: import("vite").InlineConfig } }>
      }
      Object.assign(process.env, loadAllEnv(vite.loadEnv, input.stage, projectRoot))
      for (const [key, value] of Object.entries(explicitEnv)) if (value !== undefined) process.env[key] = value
      const nuxt = await kit.loadNuxt({ cwd: projectRoot, dev: true, envName: input.stage, overrides: { devtools: { enabled: false }, vite: { mode: input.stage, vitehubEnvMetadataOnly: metadataOnly }, vitehubCliDiscovery: true }, ready: true })
      try {
        const server = await createStageModuleLoader(vite, { ...nuxt.options.vite, ...config, configFile: false }, true, metadataOnly)
        const close = server.close.bind(server)
        server.close = async () => {
          try { await close() }
          finally { await nuxt.close() }
        }
        return server
      }
      catch (error) {
        await nuxt.close()
        throw error
      }
    },
  }
  return await withViteStageServer(stageVite, { ...input, env: explicitEnv }, read)
}

async function describeStage(input: EnvCliInspectInput): Promise<ServerEnvDescription> {
  return await loadStage(input, true, async ({ config }) => {
    const api: unknown = config.plugins.find(plugin => plugin.name === "@vite-hub/env/vite")?.api
    const describe = v.safeParse(v.object({ describeServerEnv: v.function() }), api)
    if (!describe.success) throw envErrorDiagnostics.ENV_R0027({ message: "[vitehub] The selected stage does not configure the Env plugin." })
    const description = v.safeParse(v.object({ entries: v.array(v.object({
      description: v.optional(v.string()), hasDefault: v.boolean(), names: v.optional(v.array(v.string())), required: v.boolean(),
      secret: v.boolean(), source: v.picklist(["env", "literal", "provider"]),
    })) }), describe.output.describeServerEnv())
    if (!description.success) throw envErrorDiagnostics.ENV_R0028({ message: "[vitehub] describeServerEnv() returned an invalid result." })
    const host = hostFromNitroPreset(getDeploymentHost(config)) ?? resolveBuildHost(undefined, input.env)
    const viteHub = mergeDeploymentEnv(collectDeploymentEnv(config.plugins, { host }).filter(entry => !entry.path))
    return { ...description.output, viteHub }
  })
}

async function inspectStage(input: EnvCliInspectInput): Promise<ServerEnvInspection> {
  return await loadStage(input, false, async (server) => {
    const selectedPlugin = server.config.plugins.find(plugin => plugin.name === "@vite-hub/env/vite")
    const selectedAPI = v.safeParse(v.object({ resolveProjectRoot: v.function() }), selectedPlugin?.api)
    if (!selectedAPI.success) throw envErrorDiagnostics.ENV_R0027({ message: "[vitehub] The selected stage does not configure the Env plugin." })
    const selectedRoot: unknown = selectedAPI.output.resolveProjectRoot(server.config.root)
    if (!v.is(v.string(), selectedRoot)) throw envErrorDiagnostics.ENV_R0027({ message: "[vitehub] The selected Env plugin returned an invalid project root." })
    const modulePath = viteHubEnvServerModulePath(selectedRoot, viteHubGeneratedOwner(server.config))
    if (!server.ssrLoadModule) throw envErrorDiagnostics.ENV_R0027({ message: "[vitehub] The selected stage does not support loading Server Env." })
    const generated = await server.ssrLoadModule(pathToFileURL(modulePath).href)
    const inspect: unknown = generated.inspectServerEnv
    if (!v.is(v.function(), inspect)) throw envErrorDiagnostics.ENV_R0027({ message: `[vitehub] The generated Server Env module does not export inspectServerEnv(): ${modulePath}` })
    const inspection: unknown = await inspect()
    if (!isInspection(inspection)) throw envErrorDiagnostics.ENV_R0028({ message: "[vitehub] inspectServerEnv() returned an invalid result." })
    return inspection
  })
}

function displayPath(entry: ServerEnvInspectionEntry): string {
  return entry.path?.replace(/^env\.server\./, "") ?? "(undisclosed name)"
}

function displaySource(entry: ServerEnvInspectionEntry): string {
  if (entry.source === "provider") return `provider:${entry.provider ?? "unknown"}`
  return entry.source === "env" ? "host env" : "literal"
}

function formatTable(rows: string[][]): string[] {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map(row => row[column]!.length)))
  return rows.map(row => row.map((cell, column) => column === row.length - 1 ? cell : cell.padEnd(widths[column]!)).join("  "))
}

function writeReport(command: EnvCliCommand, report: EnvCliReport, context: ViteHubCliContext): void {
  const lines = [`Server Env (stage: ${report.stage})`, ""]
  if (!report.entries.length) {
    lines.push("No Server Env variables declared.")
  }
  else {
    lines.push(...formatTable([
      ["VARIABLE", "STATUS", "SOURCE", "REQUIRED", "SECRET"],
      ...report.entries.map(entry => [
        displayPath(entry),
        isBlockingServerEnvEntry(entry) ? `${entry.status} !` : entry.status,
        displaySource(entry),
        entry.required ? "yes" : "no",
        entry.secret ? "yes" : "no",
      ]),
    ]))
  }
  const blocking = report.entries.filter(isBlockingServerEnvEntry).length
  lines.push("", blocking
    ? `${blocking} of ${report.entries.length} variables would make loadServerEnv() fail.`
    : `${report.entries.length} variables checked. Values are not shown.`)
  if (command === "check") lines.push(report.ok ? "Server Env check passed." : "Server Env check failed.")
  context.stdout.write(`${lines.join("\n")}\n`)
}

const appEnvResult = v.looseObject({
  entries: v.array(v.looseObject({ blocking: v.boolean(), description: v.optional(v.string()), path: v.optional(v.string()), provider: v.optional(v.string()), required: v.boolean(), secret: v.boolean(), source: v.picklist(["env", "literal", "provider"]), status: v.string() })),
  ok: v.boolean(),
})

async function listAppEnv(url: string, json: boolean, context: ViteHubCliContext): Promise<number> {
  const message = appUrlError(url)
  if (message) return writeCliFailure(json, context, { message })
  const result = await callOperationFromCli({ consoleRoute: context.consoleRoute, env: context.env, ...(context.fetch ? { fetch: context.fetch } : {}), rootDir: context.rootDir, url }, "env.inspect", {})
  if (!result.ok) return writeCliFailure(json, context, { code: result.failure.code, ...(result.failure.fix ? { fix: result.failure.fix } : {}), message: result.failure.why })
  const parsed = v.safeParse(appEnvResult, result.output)
  if (!parsed.success) return writeCliFailure(json, context, { message: `The app at ${url} returned an env report that this CLI cannot read.` })
  if (json) {
    context.stdout.write(`${JSON.stringify(parsed.output, null, 2)}\n`)
    return 0
  }
  const { entries } = parsed.output
  const lines = [`Server Env (app: ${url})`, ""]
  if (!entries.length) lines.push("No Server Env variables declared.")
  else {
    lines.push(...formatTable([
      ["VARIABLE", "STATUS", "SOURCE", "REQUIRED", "SECRET"],
      ...entries.map(entry => [
        entry.path?.replace(/^env\.server\./, "") ?? "(undisclosed name)",
        entry.blocking ? `${entry.status} !` : entry.status,
        entry.source === "provider" ? `provider:${entry.provider ?? "unknown"}` : entry.source === "env" ? "host env" : "literal",
        entry.required ? "yes" : "no",
        entry.secret ? "yes" : "no",
      ]),
    ]))
  }
  const blocking = entries.filter(entry => entry.blocking).length
  lines.push("", blocking ? `${blocking} of ${entries.length} variables would make loadServerEnv() fail.` : `${entries.length} variables checked. Values are not shown.`)
  context.stdout.write(`${lines.join("\n")}\n`)
  return 0
}

async function runEnvCli(command: EnvCliCommand, args: string[], context: ViteHubCliContext, options: EnvCliOptions): Promise<number> {
  let parsed: ParsedEnvCliArgs
  try {
    parsed = parseArgs(command, args)
  }
  catch (error) {
    context.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    writeUsage(command, context.stderr)
    return 1
  }
  if (parsed.help) {
    writeUsage(command, context.stdout)
    return 0
  }

  if (parsed.url) return await listAppEnv(parsed.url, parsed.json, context)
  const input: EnvCliInspectInput = { env: context.env, rootDir: context.rootDir, stderr: context.stderr, stage: parsed.stage ?? defaultEnvCliStage }
  if (command === "example") {
    const description = await (options.describe ?? describeStage)({ ...input, applicationRoot: context.cwd })
    return await runEnvExample(description, parsed, context)
  }
  const inspection = options.inspect
    ? await options.inspect(input)
    : await inspectStage({ ...input, applicationRoot: context.cwd })
  const report: EnvCliReport = {
    entries: inspection.entries,
    ok: !inspection.entries.some(isBlockingServerEnvEntry),
    stage: input.stage,
  }
  if (parsed.json) context.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  else writeReport(command, report, context)
  return command === "check" && !report.ok ? 1 : 0
}

async function runEnvExample(description: ServerEnvDescription, parsed: ParsedEnvCliArgs, context: ViteHubCliContext): Promise<number> {
  const file = join(context.cwd, ".env.example")
  if (!parsed.check) {
    await writeFile(file, createEnvExample(description.entries, description.viteHub))
    if (parsed.json) context.stdout.write(`${JSON.stringify({ file }, null, 2)}\n`)
    else context.stdout.write(`Wrote ${file}. Values are not written.\n`)
    return 0
  }
  const text = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return ""
    throw error
  })
  const result = checkEnvExample(text, description.entries, description.viteHub)
  if (parsed.json) context.stdout.write(`${JSON.stringify({ file, ...result }, null, 2)}\n`)
  else {
    const lines = result.missing.map(names => `Missing: ${names.join(" or ")}`)
    if (result.unknown.length) lines.push(`Not declared: ${result.unknown.join(", ")}`)
    lines.push(result.ok ? ".env.example has every declared variable." : "Run `vitehub env example` to write it again.")
    context.stdout.write(`${lines.join("\n")}\n`)
  }
  return result.ok ? 0 : 1
}

export function createEnvCliContributor(options: EnvCliOptions): ViteHubCliContributor {
  return {
    namespaces: [{
      description: "Server Env inspection workflows.",
      features: [
        {
          description: "List declared Server Env variables and their status without values. With --url, ask the running app.",
          name: "list",
          run: async (args, context) => await runEnvCli("list", args, context, options),
          usage: usage("list"),
        },
        {
          description: "Exit with 1 when a required Server Env value is missing or any value is invalid.",
          name: "check",
          run: async (args, context) => await runEnvCli("check", args, context, options),
          usage: usage("check"),
        },
        {
          description: "Write .env.example from the Server Env declarations, or check it with --check.",
          name: "example",
          run: async (args, context) => await runEnvCli("example", args, context, options),
          usage: usage("example"),
        },
      ],
      name: "env",
    }, {
      description: "Generate the root app secret and print derived secrets.",
      features: secretCliFeatures,
      name: "secret",
    }],
  }
}

import { existsSync } from "node:fs"
import process from "node:process"

import { readPackageVersion } from "./package-version.ts"
import { resolveViteHubCliArgs, skipRoutingUrls } from "./routing-args.ts"

import type { CachedHelpNamespace } from "./help-cache.ts"
import type { LoadProvision } from "./provision.ts"
import type { InlineConfig } from "vite"
import type { ViteHubCliCommand, ViteHubCliCommandNamespace, ViteHubCliContext, ViteHubCliProvision, ViteHubCliSpawn, ViteHubCliSpawnOptions, ViteHubCliSpawnResult } from "@vite-hub/internal/cli"
import type { HostCliRun } from "@vite-hub/internal/host-credentials"
import type { ProvisionProvider } from "@vite-hub/internal/provision"

export { resolveViteHubCliArgs } from "./routing-args.ts"

interface ViteHubCliStreams {
  stderr: ViteHubCliStream
  stdout: ViteHubCliStream
}

interface ViteHubCliStream {
  flush?: () => unknown
  isTTY?: boolean
  write: (chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => unknown
}

type ViteHubCliEntrypointStream =
  | { flush: () => unknown, isTTY?: boolean, write: (chunk: string | Uint8Array) => unknown }
  | { flush?: never, isTTY?: boolean, write: (chunk: string | Uint8Array) => void | PromiseLike<unknown> }

interface OperationResolveConfig {
  alias?: Readonly<Record<string, string>> | readonly { find: string | RegExp, replacement: string }[]
  tsconfigPaths?: boolean
}

interface ViteHubCliLoadedConfig {
  inputs?: readonly string[]
  nitro?: unknown
  plugins: readonly unknown[]
  resolve?: OperationResolveConfig
  root: string
  vitehubConfigResolved?: true
}

const ROOT_HELP_WITHOUT_CONFIG = "[vitehub] The project config did not load. Project namespaces are missing. Of the commands below, only `deploy`, `provision run`, and `provision status` load the config. Fix the error above to use those three commands and the project namespaces."
const ENV_HELP_WITHOUT_CONFIG = "[vitehub] The project config did not load. The list below shows only the env commands that do not load the config. Fix the error above to see the project env commands."
const HELP_WITHOUT_VITE = "[vitehub] Vite is not installed here, so the list below shows only the commands that need no project. Run vitehub in a Vite or Nuxt app with its dependencies installed to see the project commands."

const hostEnvFeatures: ViteHubCliCommandNamespace = {
  description: "Compare, push, and pull the env names of the app on a host.",
  features: [
    {
      description: "Compare the env names of the last build with the names on the linked host. Exits with 1 when a required name is missing. Never reads values.",
      name: "diff",
      run: async (args, context) => await (await import("./setup/env.ts")).runEnvCommand({ ...hostEnvFeatures.features[0]!, name: "diff" }, args, context),
      usage: "vitehub env diff [--host <host>] [--to github [--repo <owner/name>] [--environment <name>]] [--stage <name>] [--json]",
    },
    {
      description: "Set the host variables of the build's env names from the shell and .env.<stage>, with the host CLI. Prints names, never values. Never deletes a host variable.",
      name: "push",
      run: async (args, context) => await (await import("./setup/env.ts")).runEnvCommand({ ...hostEnvFeatures.features[1]!, name: "push" }, args, context),
      usage: "vitehub env push [--host <host>] [--to github [--repo <owner/name>] [--environment <name>]] [--stage <name>] [--only <NAME>]... [--yes] [--json]",
    },
    {
      description: "Write the env values of a stage from a self-hosted Console to .env.<stage>. Needs `vitehub login` and the owner or admin role.",
      name: "pull",
      run: async (args, context) => await (await import("./setup/console-env.ts")).envPullFeature.run(args, context),
      usage: "vitehub env pull --from console [--stage <name>] [--project <id>] [--console <url>] [--yes] [--json]",
    },
  ],
  name: "env",
}

async function loadSetupCommands(): Promise<readonly ViteHubCliCommand[]> {
  return (await import("./setup/commands.ts")).setupCommands
}

export interface RunViteHubCliOptions {
  args?: string[]
  /** Top-level commands that run before the project config loads, such as `vitehub status`. Defaults to the setup commands and `drain`. */
  commands?: readonly ViteHubCliCommand[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** Namespaces that run without loading the project config, for example inside a deployed container. */
  runtimeNamespaces?: ViteHubCliCommandNamespace[]
  /**
   * Features that run without loading the project config, for example commands that only talk to a server.
   * Other features of a project namespace with the same name still load the config.
   */
  runtimeFeatures?: ViteHubCliCommandNamespace[]
  /**
   * Project namespaces whose help needs no project, by name. `vitehub <namespace> --help` and
   * `vitehub <namespace> <feature> --help` answer from them without loading the config, which takes seconds in a Nuxt
   * app. Every feature of such a namespace must print its help for `-h` or `--help` before it reads the project.
   */
  helpNamespaces?: Record<string, () => Promise<ViteHubCliCommandNamespace | undefined>>
  helpCache?: boolean
  /** Optional guard for runtime features that have a project-level opt-out. */
  runtimeFeatureGuard?: (namespace: string, feature: string, cwd: string) => boolean | Promise<boolean>
  /** Replaces `fetch` in commands that call a running app or a host API. */
  fetch?: typeof fetch
  /** Replaces the host CLI runner of setup and provision commands, such as for `wrangler auth token`. */
  runHostCli?: HostCliRun
  /** Replaces how `vitehub deploy` loads the Provision Steps of the project config for a host. */
  loadProvision?: (host: ProvisionProvider) => Promise<ViteHubCliProvision>
  loadConfig?: (rootDir: string, command: "build" | "serve", mode?: string) => Promise<ViteHubCliLoadedConfig>
  loadNuxtViteConfig?: (rootDir: string, command: "build" | "serve", mode?: string) => Promise<{ inputs?: readonly string[], nitro?: unknown, plugins: readonly unknown[], resolve?: OperationResolveConfig, root?: string } | undefined>
  spawn?: ViteHubCliSpawn
  stderr?: ViteHubCliStreams["stderr"]
  stdout?: ViteHubCliStreams["stdout"]
}

export interface RunViteHubCliEntrypointOptions extends Omit<RunViteHubCliOptions, "stderr" | "stdout"> {
  stderr?: ViteHubCliEntrypointStream
  stdout?: ViteHubCliEntrypointStream
}

async function loadNuxtViteConfig(rootDir: string, command: "build" | "serve", mode?: string, envMetadataOnly = false): Promise<{ inputs?: readonly string[], nitro?: unknown, plugins: readonly unknown[], resolve?: OperationResolveConfig, root?: string } | undefined> {
  const { resolve } = await import("pathe")
  const hasNuxtConfig = ["nuxt.config.ts", "nuxt.config.mts", "nuxt.config.cts", "nuxt.config.js", "nuxt.config.mjs", "nuxt.config.cjs"]
    .some(file => existsSync(resolve(rootDir, file)))
  if (!hasNuxtConfig) return

  let loadNuxt: typeof import("nuxt/kit")["loadNuxt"]
  let loadNuxtConfig: typeof import("nuxt/kit")["loadNuxtConfig"]
  try {
    ({ loadNuxt, loadNuxtConfig } = await import("nuxt/kit"))
  }
  catch {
    const { cliErrorDiagnostics } = await import("./error-diagnostics.ts")
    throw cliErrorDiagnostics.CLI_R0001({ message: "[vitehub] Nuxt config was found, but Nuxt could not be loaded for CLI discovery." })
  }
  const [{ fileURLToPath }, { createNuxtConfigImport }] = await Promise.all([
    import("node:url"),
    import("@vite-hub/internal/cli"),
  ])
  const importConfig = await createNuxtConfigImport(rootDir, fileURLToPath(import.meta.resolve("nuxt/kit")))
  const envMetadata = envMetadataOnly ? { vitehubEnvMetadataOnly: true } : {}
  // SAFETY: vitehubCliDiscovery is an internal marker consumed by ViteHub's Nuxt module during config loading.
  const options = {
    cwd: rootDir,
    dev: command === "serve",
    ...(importConfig ? { import: importConfig.import } : {}),
    envName: mode ?? (command === "build" ? "production" : "development"),
    overrides: { devtools: { enabled: false }, ...(mode || envMetadataOnly ? { vite: { mode, ...envMetadata } } : {}), vitehubCliDiscovery: true },
    ready: true,
  } as Parameters<typeof loadNuxt>[0]
  if (mode) {
    const config = await loadNuxtConfig({ ...options, dotenv: false, overrides: { ...options.overrides, dev: options.dev } })
    const nuxtRoot = config.rootDir || rootDir
    const viteRoot = resolve(nuxtRoot, config.vite.root || nuxtRoot)
    const envDir = config.vite.envDir === false ? false : resolve(viteRoot, config.vite.envDir || ".")
    const [{ loadEnv }, { loadAllEnv }] = await Promise.all([
      import("vite"),
      import("@vite-hub/internal/vite-stage"),
    ])
    Object.assign(process.env, loadAllEnv(loadEnv, mode, envDir))
    options.dotenv = false
  }
  const nuxt = await loadNuxt(options)
  try {
    const { resolveConfig } = await import("vite")
    const viteRoot = nuxt.options.vite.root
    const inlineConfig: InlineConfig & { vitehubCliDiscovery: true } = {
      ...nuxt.options.vite,
      ...envMetadata,
      configFile: false,
      root: viteRoot
        ? resolve(nuxt.options.rootDir || rootDir, viteRoot)
        : nuxt.options.rootDir || rootDir,
      vitehubCliDiscovery: true,
    }
    const config = await resolveConfig(inlineConfig, command, mode ?? (command === "build" ? "production" : "development"))
    return {
      inputs: [...nuxt.options._layers.map(layer => layer.config.rootDir), ...(nuxt.options.serverDir ? [resolve(nuxt.options.rootDir || rootDir, nuxt.options.serverDir)] : []), ...importConfig?.files ?? []],
      nitro: { handlers: [
        ...resolveRouteHandlers({
          ...Object(Reflect.get(config, "nitro")),
          alias: { ...nuxt.options.alias, ...Reflect.get(nuxt.options.nitro, "alias"), ...Reflect.get(Object(Reflect.get(config, "nitro")), "alias") },
        }, config.root, resolve),
        ...resolveRouteHandlers({
          ...nuxt.options.nitro,
          alias: { ...nuxt.options.alias, ...Reflect.get(nuxt.options.nitro, "alias") },
          handlers: [...nitroHandlers(nuxt.options.nitro), ...nuxt.options.serverHandlers],
        }, nuxt.options.rootDir || rootDir, resolve),
      ] },
      plugins: config.plugins,
      resolve: config.resolve,
      root: config.root,
    }
  }
  finally {
    await nuxt.close()
  }
}

function nitroHandlers(nitro: unknown): unknown[] {
  const handlers: unknown = Reflect.get(Object(nitro), "handlers")
  return Array.isArray(handlers) ? handlers : []
}

function resolveRouteHandlers(nitro: unknown, projectRoot: string, resolve: (...paths: string[]) => string): unknown[] {
  const options = Object(nitro)
  const rootDir = resolve(projectRoot, Reflect.get(options, "rootDir") || ".")
  const pathOptions = {
    ...options,
    rootDir,
    buildDir: resolve(rootDir, Reflect.get(options, "buildDir") || "."),
  }
  const aliases = Object.entries(Reflect.get(options, "alias") || {})
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .sort(([a], [b]) => b.length - a.length)
  return nitroHandlers(nitro).map((entry) => {
    const handler: unknown = Reflect.get(Object(entry), "handler")
    if (typeof handler !== "string") return entry
    let file = handler.replace(/{{ ?([\w.]+) ?}}/g, (_, key: string) => {
      const value = key.split(".").reduce<unknown>((object, part) => Reflect.get(Object(object), part), pathOptions)
      return value ? String(value) : key
    })
    const visited = new Set<string>()
    while (true) {
      const alias = aliases.find(([key]) => file === key || file.startsWith(`${key}/`))
      if (!alias || visited.has(alias[0])) break
      visited.add(alias[0])
      file = alias[1] + file.slice(alias[0].length)
    }
    return { ...Object(entry), handler: file.startsWith("#") || file.startsWith("\0") ? file : resolve(rootDir, file) }
  })
}

async function defaultSpawn(command: string, args: string[], options: ViteHubCliSpawnOptions = {}): Promise<ViteHubCliSpawnResult> {
  const [{ spawn }, { quoteSupportedInstallSpecifier }] = await Promise.all([
    import("node:child_process"),
    import("@vite-hub/internal/features"),
  ])
  return await new Promise<ViteHubCliSpawnResult>((resolveResult, reject) => {
    const shell = process.platform === "win32" && command !== process.execPath
    const child = spawn(command, shell ? args.map(arg => quoteSupportedInstallSpecifier(arg) ?? arg) : args, {
      cwd: options.cwd,
      env: options.env,
      shell,
      stdio: [
        options.stdin || "inherit",
        options.stdout === "stderr" ? process.stderr : options.stdout || "inherit",
        options.stderr || "inherit",
      ],
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    const onOutput = options.onOutput
    if (onOutput) {
      child.stdout?.setEncoding("utf8").on("data", (text: string) => onOutput(text, "stdout"))
      child.stderr?.setEncoding("utf8").on("data", (text: string) => onOutput(text, "stderr"))
    }
    else {
      child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk))
      child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk))
    }
    child.on("error", reject)
    child.on("close", (exitCode, signal) => resolveResult({
      exitCode,
      signal,
      ...(child.stdout && !onOutput ? { stdout: Buffer.concat(stdout).toString("utf8") } : {}),
      ...(child.stderr && !onOutput ? { stderr: Buffer.concat(stderr).toString("utf8") } : {}),
    }))
  })
}

async function loadViteConfig(rootDir: string, command: "build" | "serve", mode?: string, envMetadataOnly = false): Promise<ViteHubCliLoadedConfig> {
  const { createCliDiscoveryNitroCloser, rethrowCliViteImportError, viteCliProjectConfig } = await import("@vite-hub/internal/cli")
  const { resolveConfig } = await import("vite").catch((error: unknown) => rethrowCliViteImportError(error, import.meta.filename))
  const resolvedMode = mode ?? (command === "build" ? "production" : "development")
  const project = viteCliProjectConfig(rootDir)
  const nitro = createCliDiscoveryNitroCloser()
  const envMetadata = envMetadataOnly ? { vitehubEnvMetadataOnly: true } : {}
  const inlineConfig: InlineConfig & { vitehubCliDiscovery: true } = {
    ...project,
    ...envMetadata,
    ...(mode ? { mode } : {}),
    plugins: [...project.plugins, nitro.plugin],
    vitehubCliDiscovery: true,
  }
  try {
    const config = await resolveConfig(inlineConfig, command, resolvedMode)
    return { ...config, inputs: config.configFileDependencies }
  }
  finally {
    await nitro.close()
  }
}

function helpNameWidth(names: readonly string[]): number {
  return Math.max(12, ...names.map(name => name.length + 1))
}

interface HelpEntry {
  description?: string
  group?: "console"
  name: string
}

function firstSentence(description = ""): string {
  return /^.*?\.(?=\s|$)/su.exec(description)?.[0] ?? description
}

function writeRootHelp(namespaces: readonly HelpEntry[], commands: readonly HelpEntry[], stdout: ViteHubCliContext["stdout"]): void {
  const width = helpNameWidth([...commands, ...namespaces].map(item => item.name))
  const lines = (entries: readonly HelpEntry[]) => entries.map(entry => `  ${entry.name.padEnd(width)} ${firstSentence(entry.description)}`.trimEnd())
  const project = commands.filter(command => command.group !== "console")
  const account = commands.filter(command => command.group === "console")
  stdout.write([
    "Usage: vitehub <namespace> <feature> [args...]",
    "       vitehub <command> [args...]",
    "Put --team <id|slug> before the command to select a Console team.",
    "Run `vitehub <command> --help` for the details of a command.",
    "",
    ...(project.length ? ["Project:", ...lines(project), ""] : []),
    "Available namespaces:",
    ...lines(namespaces),
    "",
    ...(account.length ? ["Console account:", ...lines(account), ""] : []),
  ].join("\n"))
}

async function writeUnknown(kind: string, prefix: string, asked: string, names: Iterable<string>, stderr: ViteHubCliContext["stderr"]): Promise<boolean> {
  const suggestion = (await import("@vite-hub/internal/strings")).closestName(asked, names)
  stderr.write(`Unknown ViteHub CLI ${kind}: ${prefix}${asked}\n${suggestion ? `Did you mean \`${prefix}${suggestion}\`?\n` : ""}`)
  return suggestion !== undefined
}

function writeNamespaceHelp(namespace: CachedHelpNamespace, stdout: ViteHubCliContext["stdout"]): void {
  const width = helpNameWidth(namespace.features.map(feature => feature.name))
  stdout.write([
    `Usage: vitehub ${namespace.name} <feature> [args...]`,
    "",
    namespace.description || "",
    "",
    "Available features:",
    ...namespace.features.flatMap(feature => [
      `  ${feature.name.padEnd(width)} ${feature.description || ""}`.trimEnd(),
      ...(feature.usage ? [`    Usage: ${feature.usage}`] : []),
    ]),
    "",
  ].filter(Boolean).join("\n"))
}

function isRootHelp(args: string[]): boolean {
  return args[0] === "-h" || args[0] === "--help"
}

function isHelpFlag(arg: string | undefined): boolean {
  return arg === "-h" || arg === "--help"
}

function isDiscoveryHelp(args: string[]): boolean {
  const [namespace, feature] = args
  if (!namespace || isRootHelp(args)) return true
  if (namespace.startsWith("-")) return false
  return isHelpFlag(feature) || (feature !== undefined && !feature.startsWith("-") && isHelpFlag(args[skipRoutingUrls(args, 2)]))
}

async function loadHelpNamespace(args: string[], helpNamespaces: RunViteHubCliOptions["helpNamespaces"], builtinNames: ReadonlySet<string>): Promise<ViteHubCliCommandNamespace | undefined> {
  const [name, feature, ...rest] = args
  if (!name || !helpNamespaces || !Object.hasOwn(helpNamespaces, name) || builtinNames.has(name)) return
  if (!isHelpFlag(feature) && !rest.some(isHelpFlag)) return
  const namespace = await helpNamespaces[name]!()
  if (namespace && (isHelpFlag(feature) || namespace.features.some(item => item.name === feature))) return namespace
}

function readStageArg(args: readonly string[]): string | undefined {
  let stage: string | undefined
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg.startsWith("--stage=")) stage = arg.slice("--stage=".length) || undefined
    else if (arg === "--stage") {
      const value = args[++index]
      stage = value && !value.startsWith("-") ? value : undefined
    }
  }
  return stage
}

async function getFastStdout(stdout?: ViteHubCliStream): Promise<ViteHubCliStream> {
  if (stdout) return stdout
  const write = Reflect.get(globalThis, Symbol.for("vite-hub.internal.stdout-redirect-active")) === true
    ? (await import("@vite-hub/internal/cli")).getStableStdoutWrite()
    : process.stdout.write.bind(process.stdout)
  // SAFETY: Both writers accept the narrower ViteHub stream write signature.
  return { write: write as ViteHubCliStream["write"] }
}

export async function runViteHubCli(options: RunViteHubCliOptions = {}): Promise<number> {
  const routing = resolveViteHubCliArgs(options.args || process.argv.slice(2))
  const { args, cliArgs, commandArgs, team } = routing
  if (team !== undefined && (!team || team.startsWith("-"))) {
    const { cliErrorDiagnostics } = await import("./error-diagnostics.ts")
    throw cliErrorDiagnostics.CLI_R0003({ message: "[vitehub] --team needs the id or slug of a team. Run `vitehub teams list` to see yours." })
  }
  const baseEnv = options.env || process.env
  const env = team === undefined ? baseEnv : { ...baseEnv, VITEHUB_CONSOLE_TEAM: team }
  if (args[0] === "-v" || args[0] === "--version") {
    const stdout = await getFastStdout(options.stdout)
    stdout.write(`${await readPackageVersion()}\n`)
    return 0
  }

  const cwd = options.cwd || process.cwd()
  const wantsRootHelp = !args.length || isRootHelp(args)
  let rootHelpCache: typeof import("./help-cache.ts") | undefined
  let rootHelpLookup: import("./help-cache.ts").HelpCacheLookup | undefined
  if (options.helpCache && wantsRootHelp) {
    rootHelpCache = await import("./help-cache.ts")
    rootHelpLookup = rootHelpCache.readHelpCacheLookup(cwd, env)
    if (rootHelpLookup.help) {
      writeRootHelp(rootHelpLookup.help.namespaces, rootHelpLookup.help.commands, await getFastStdout(options.stdout))
      return 0
    }
  }

  const [{ getStableStdoutWrite }, { reservedOperationNamespaces, setupCommandNames }] = await Promise.all([
    import("@vite-hub/internal/cli"),
    import("@vite-hub/internal/operations"),
  ])
  const builtinNames = new Set(reservedOperationNamespaces)
  // SAFETY: The default Node stream is adapted to the narrower ViteHub stream contract, as in withStdoutOnStderr().
  const stdout: ViteHubCliStream = { isTTY: options.stdout ? options.stdout.isTTY : process.stdout.isTTY, write: options.stdout ? options.stdout.write.bind(options.stdout) : getStableStdoutWrite() as ViteHubCliStream["write"] }
  const stderr = options.stderr || ({
    isTTY: process.stderr.isTTY,
    write: (chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => typeof encoding === "function"
      ? process.stderr.write(chunk, encoding)
      : process.stderr.write(chunk, encoding, callback),
  } as ViteHubCliStreams["stderr"])
  const spawn = options.spawn || defaultSpawn
  const stage = (args[0] === "channels" && (args[1] === "sync" || args[1] === "history")) || args[0] === "seed" ? readStageArg(args) : undefined
  const envMetadataOnly = args[0] === "env" && args[1] === "example"
  const loadProject = async (command: "build" | "serve", recordHelpInputs = false) => {
    const [{ collectViteHubCliContribution, withStdoutOnStderr }, { resolve }, { loadCliOperations }] = await Promise.all([
      import("@vite-hub/internal/cli"),
      import("pathe"),
      import("./load-operations.ts"),
    ])
    return await withStdoutOnStderr(async () => {
      const loadConfig = options.loadConfig || ((root, command, mode) => loadViteConfig(root, command, mode, envMetadataOnly))
      const loadNuxtConfig = options.loadNuxtViteConfig || ((root, command, mode) => loadNuxtViteConfig(root, command, mode, envMetadataOnly))
      const config = await (stage ? loadConfig(cwd, command, stage) : loadConfig(cwd, command))
      const nuxtConfig = config.vitehubConfigResolved
        ? undefined
        : await (stage ? loadNuxtConfig(cwd, command, stage) : loadNuxtConfig(cwd, command))
      const plugins = nuxtConfig?.plugins ?? config.plugins
      const rootDir = resolve(nuxtConfig?.root || config.root || cwd)
      const { alias, tsconfigPaths } = (nuxtConfig ?? config).resolve ?? {}
      const inputs = [...config.inputs ?? [], ...nuxtConfig?.inputs ?? [], rootDir]
      return {
        inputs,
        contribution: await collectViteHubCliContribution(plugins),
        handlers: resolveRouteHandlers(nuxtConfig ? nuxtConfig.nitro : config.nitro, nuxtConfig?.root || config.root || cwd, resolve),
        discovery: await loadCliOperations(plugins, {
          alias,
          ...(recordHelpInputs ? { onViteDependencies: files => inputs.push(...files) } : {}),
          root: rootDir,
          tsconfigPaths,
        }, stderr),
        plugins,
        rootDir,
      }
    }, stderr)
  }
  const loadProvision: LoadProvision = options.loadProvision ?? (async (host) => {
    const [{ withViteStageEnvironment }, { resolve }] = await Promise.all([
      import("@vite-hub/internal/vite-stage"),
      import("pathe"),
    ])
    const discoveryEnv = { ...env }
    return await withViteStageEnvironment({ ...discoveryEnv, VITEHUB_HOST: host, VITEHUB_HOST_SOURCE: "cli", VITEHUB_LINK_ROOT: resolve(cwd) }, async () => {
      const loaded = await loadProject("build")
      const provisionEnv = { ...process.env, VITEHUB_HOST: discoveryEnv.VITEHUB_HOST, VITEHUB_HOST_SOURCE: discoveryEnv.VITEHUB_HOST_SOURCE }
      return { env: provisionEnv, rootDir: loaded.rootDir, steps: loaded.contribution.provision }
    })
  })
  const loadCommands = async () => options.commands ?? [...await loadSetupCommands(), (await import("./drain.ts")).drainCommand]
  const setupCommand = options.commands || setupCommandNames.includes(args[0] ?? "")
    ? (await loadCommands()).find(item => item.name === args[0])
    : undefined
  if (setupCommand) {
    return await setupCommand.run(commandArgs, { cwd, env, ...(options.fetch ? { fetch: options.fetch } : {}), loadProvision, rootDir: cwd, ...(options.runHostCli ? { runHostCli: options.runHostCli } : {}), spawn, stderr, stdout })
  }
  let provisionNamespacePromise: Promise<ViteHubCliCommandNamespace> | undefined
  const getProvisionNamespace = () => (provisionNamespacePromise ??= import("./provision.ts").then(({ createProvisionNamespace }) => createProvisionNamespace(loadProvision)))
  if (args[0] === "provision") {
    const provisionNamespace = await getProvisionNamespace()
    if (!args[1] || isHelpFlag(args[1]) || provisionNamespace.features.some(feature => feature.name === args[1])) {
      return await runNamespace(provisionNamespace, routing, { cwd, env, ...(options.fetch ? { fetch: options.fetch } : {}), rootDir: cwd, ...(options.runHostCli ? { runHostCli: options.runHostCli } : {}), spawn, stderr, stdout })
    }
  }
  if (args[0] === "inspect") {
    const { createInspectNamespace } = await import("./inspect.ts")
    const inspectNamespace = createInspectNamespace([])
    const isKnownFeature = args[1] !== undefined && inspectNamespace.features.some(feature => feature.name === args[1])
    if (!args[1] || isHelpFlag(args[1]) || args[1] === "capabilities" || (isKnownFeature && args.slice(2).some(isHelpFlag))) {
      return await runNamespace(inspectNamespace, routing, { cwd, env, rootDir: cwd, spawn, stderr, stdout })
    }
  }
  const runtimeNamespace = options.runtimeNamespaces?.find(namespace => namespace.name === args[0] && !builtinNames.has(namespace.name))
  const consoleRoute: ViteHubCliContext["consoleRoute"] = async (url, signal) => {
    const { throughConsole } = await import("./console-route.ts")
    return await throughConsole(url, { cwd, env, ...(options.fetch ? { fetch: options.fetch } : {}), stderr }, signal)
  }
  if (runtimeNamespace) return await runNamespace(runtimeNamespace, routing, { consoleRoute, cwd, env, rootDir: cwd, spawn, stderr, stdout })
  const runtimeGroups = [...options.runtimeFeatures ?? [], hostEnvFeatures].filter(namespace => namespace.name === args[0] && !builtinNames.has(namespace.name))
  const runtimeFeatures = runtimeGroups.find(namespace => namespace.features.some(feature => feature.name === args[1]))
  const featureEnabled = (name: string, feature: string) => options.runtimeFeatureGuard?.(name, feature, cwd) ?? true
  if (runtimeFeatures && await featureEnabled(runtimeFeatures.name, args[1]!)) {
    return await runNamespace(runtimeFeatures, routing, { consoleRoute, cwd, env, ...(options.fetch ? { fetch: options.fetch } : {}), rootDir: cwd, ...(options.runHostCli ? { runHostCli: options.runHostCli } : {}), spawn, stderr, stdout })
  }

  const writeRuntimeFeatureHelp = async () => {
    const [first] = runtimeGroups
    if (!first || !isHelpFlag(args[1])) return false
    const features: ViteHubCliCommandNamespace["features"] = []
    for (const feature of runtimeGroups.flatMap(namespace => namespace.features)) {
      if (!features.some(({ name }) => name === feature.name) && await featureEnabled(first.name, feature.name)) features.push(feature)
    }
    if (!features.length) return false
    writeNamespaceHelp({ ...first, features }, stdout)
    return true
  }

  const helpNamespace = await loadHelpNamespace(args, options.helpNamespaces, builtinNames)
  if (helpNamespace) return await runNamespace(helpNamespace, routing, { cwd, env, rootDir: cwd, spawn, stderr, stdout })

  const helpCache = options.helpCache && !stage && (wantsRootHelp || (args.length === 2 && isHelpFlag(args[1])))
    ? (rootHelpCache ?? await import("./help-cache.ts"))
    : undefined
  const helpLookup = helpCache ? (rootHelpLookup ?? helpCache.readHelpCacheLookup(cwd, env)) : undefined
  const cached = helpLookup?.help
  if (cached && args.length < 2) {
    writeRootHelp(cached.namespaces, cached.commands, stdout)
    return 0
  }
  const cachedNamespace = cached?.namespaces.find(namespace => namespace.name === args[0])
  if (cachedNamespace && !(cachedNamespace.defaultFeature === cachedNamespace.name && cachedNamespace.features.length === 1)) {
    writeNamespaceHelp(cachedNamespace, stdout)
    return 0
  }
  const helpRecording = cached ? undefined : helpCache?.recordHelpCache(cwd, env, helpLookup?.snapshot)

  const command = args[0] === "inspect" && (args[1] === "output" || args[1] === "resources" || args[1] === "routes") ? "build" : "serve"
  const runtimeNamespaces = (options.runtimeNamespaces ?? []).filter(namespace => !builtinNames.has(namespace.name))
  let project: Awaited<ReturnType<typeof loadProject>>
  try {
    if (stage) {
      const { withViteStageEnvironment } = await import("@vite-hub/internal/vite-stage")
      project = await withViteStageEnvironment(env, () => loadProject(command))
    }
    else {
      project = await loadProject(command, !!helpRecording)
    }
  }
  catch (error: unknown) {
    helpRecording?.stop()
    const { isCliViteMissing } = await import("@vite-hub/internal/cli")
    const envHelp = args[0] === hostEnvFeatures.name && isHelpFlag(args[1])
    const helpWithoutVite = isCliViteMissing(error) && isDiscoveryHelp(args)
    if (!helpWithoutVite && args.length && !isRootHelp(args) && !envHelp) {
      const suggestion = isCliViteMissing(error) ? (await import("@vite-hub/internal/strings")).closestName(args[0]!, builtinNames) : undefined
      if (suggestion && suggestion !== args[0]) stderr.write(`Did you mean \`${suggestion}\`?\n`)
      throw error
    }
    stderr.write(helpWithoutVite
      ? `${HELP_WITHOUT_VITE}\n\n`
      : `${(await import("@vite-hub/runtime")).formatRuntimeDiagnosticError(error)}\n${envHelp ? ENV_HELP_WITHOUT_CONFIG : ROOT_HELP_WITHOUT_CONFIG}\n\n`)
    if (envHelp) writeNamespaceHelp(hostEnvFeatures, stdout)
    else if (!await writeRuntimeFeatureHelp()) writeRootHelp([await getProvisionNamespace(), ...runtimeNamespaces, hostEnvFeatures], await loadCommands(), stdout)
    return helpWithoutVite ? 0 : 1
  }
  const { contribution, discovery: { complete, operations }, handlers, inputs, plugins, rootDir } = project
  if (!complete) helpRecording?.stop()
  const runtimeNames = new Set(runtimeNamespaces.map(namespace => namespace.name))
  const [
    { createOperationCli, operationCliPath, withOperationNamespaces },
    { createInspectNamespace },
    provisionNamespace,
    { createSeedNamespace },
  ] = await Promise.all([
    import("./operation-cli.ts"),
    import("./inspect.ts"),
    getProvisionNamespace(),
    import("./seed.ts"),
  ])
  const namespaces = [
    ...contribution.namespaces.filter(namespace => !builtinNames.has(namespace.name) && !runtimeNames.has(namespace.name)),
    createInspectNamespace(plugins, operations, handlers),
    provisionNamespace,
    createSeedNamespace(contribution.seeds),
    ...runtimeNamespaces,
  ]
  const envIndex = namespaces.findIndex(namespace => namespace.name === hostEnvFeatures.name)
  const envNamespace = namespaces[envIndex]
  if (envNamespace) namespaces[envIndex] = { ...envNamespace, features: [...envNamespace.features, ...hostEnvFeatures.features.filter(feature => !envNamespace.features.some(item => item.name === feature.name))] }
  else namespaces.push(hostEnvFeatures)

  const context: ViteHubCliContext = {
    consoleRoute,
    cwd,
    env,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(contribution.publicUrl ? { publicUrl: contribution.publicUrl } : {}),
    rootDir,
    ...(options.runHostCli ? { runHostCli: options.runHostCli } : {}),
    spawn,
    stderr,
    stdout,
  }

  const cliOperations = operations.filter(operation => !runtimeNames.has(operationCliPath(operation).namespace))
  const operationCli = createOperationCli(cliOperations, context, await readPackageVersion())
  const listed = withOperationNamespaces(namespaces, cliOperations, () => operationCli.run(cliArgs))
  if (complete) helpRecording?.write(listed, (await loadCommands()).map(({ description, group, name }) => ({ description, ...(group ? { group } : {}), name })), inputs)
  if (!args.length || isRootHelp(args)) {
    writeRootHelp(listed, await loadCommands(), stdout)
    return 0
  }

  const namespaceName = args[0]!
  const written = namespaces.find(item => item.name === namespaceName)
  const namespace = listed.find(item => item.name === namespaceName)
  const ownCommand = written?.features.some(feature => feature.name === args[1]) || (written?.defaultFeature && args[1]?.startsWith("-"))
  if (namespace && args[1] && !isHelpFlag(args[1]) && !ownCommand && (!written || operationCli.matches(cliArgs))) return await operationCli.run(cliArgs)
  if (!namespace) {
    if (await writeRuntimeFeatureHelp()) return 0
    if (await writeUnknown("command", "", namespaceName, [...listed, ...await loadCommands()].map(item => item.name), stderr)) {
      stderr.write("Run `vitehub --help` to list every command.\n")
      return 1
    }
    if (namespaces.every(item => builtinNames.has(item.name) || item === hostEnvFeatures)) {
      stderr.write(`No ViteHub integration contributed the "${namespaceName}" commands. Run this from a configured project and enable the matching integration in vite.config.ts or nuxt.config.ts.\n`)
    }
    writeRootHelp(listed, await loadCommands(), stderr)
    return 1
  }

  return await runNamespace(namespace, routing, context)
}

async function runNamespace(namespace: ViteHubCliCommandNamespace, { args, commandArgs }: ReturnType<typeof resolveViteHubCliArgs>, context: ViteHubCliContext): Promise<number> {
  const { stderr, stdout } = context
  const featureName = args[1]
  const defaultFeature = namespace.defaultFeature ? namespace.features.find(item => item.name === namespace.defaultFeature) : undefined
  if (defaultFeature?.name === namespace.name && namespace.features.length === 1) return await defaultFeature.run(commandArgs, context) ?? 0
  if (featureName === "-h" || featureName === "--help") {
    writeNamespaceHelp(namespace, stdout)
    return 0
  }
  if (defaultFeature && (!featureName || featureName.startsWith("-") || !namespace.features.some(item => item.name === featureName))) return await defaultFeature.run(commandArgs, context) ?? 0
  if (!featureName) {
    writeNamespaceHelp(namespace, stdout)
    return 0
  }

  const feature = namespace.features.find(item => item.name === featureName)
  if (!feature) {
    await writeUnknown("feature", `${namespace.name} `, featureName, namespace.features.map(item => item.name), stderr)
    writeNamespaceHelp(namespace, stderr)
    return 1
  }

  const result = await feature.run(args.slice(2), context)
  return result ?? 0
}

function trackStream(stream: ViteHubCliStream) {
  const writes: Array<Promise<PromiseSettledResult<unknown>>> = []
  return {
    stream: {
      isTTY: stream.isTTY,
      write(chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) {
        const result = Reflect.apply(stream.write, stream, [chunk, encoding, callback])
        writes.push(Promise.resolve(result).then<PromiseSettledResult<unknown>, PromiseSettledResult<unknown>>(
          value => ({ status: "fulfilled", value }),
          reason => ({ reason, status: "rejected" }),
        ))
        return result
      },
    },
    async flush() {
      const results = await Promise.all(writes)
      let flushFailure: { reason: unknown } | undefined
      try {
        if (stream.flush) {
          await stream.flush()
        }
      }
      catch (error: unknown) {
        flushFailure = { reason: error }
      }
      const rejected = results.find(result => result.status === "rejected")
      if (rejected) {
        throw rejected.reason
      }
      if (flushFailure) {
        throw flushFailure.reason
      }
    },
  }
}

function processEntrypointStream(stream: NodeJS.WriteStream): ViteHubCliEntrypointStream {
  return {
    isTTY: stream.isTTY,
    flush: () => new Promise<void>((resolveFlush, rejectFlush) => stream.write("", (error) => {
      if (error) {
        rejectFlush(error)
      }
      else {
        resolveFlush()
      }
    })),
    write: ((chunk: string | Uint8Array, encoding?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) => {
      if (typeof encoding === "function") return stream.write(chunk, encoding)
      return stream.write(chunk, encoding, callback)
    }) as ViteHubCliEntrypointStream["write"],
  }
}

export function runViteHubCliEntrypoint(options: RunViteHubCliEntrypointOptions = {}): void {
  const stderr = trackStream(options.stderr || processEntrypointStream(process.stderr))
  const stdout = trackStream(options.stdout || processEntrypointStream(process.stdout))
  void (async () => {
    let exitCode: number
    try {
      exitCode = await runViteHubCli({ helpCache: true, ...options, stderr: stderr.stream, stdout: stdout.stream })
    }
    catch (error: unknown) {
      try {
        stderr.stream.write(`${(await import("@vite-hub/runtime")).formatRuntimeDiagnosticError(error)}\n`)
      }
      catch {
        // Formatting or writing to stderr must not prevent setting exitCode = 1.
      }
      exitCode = 1
    }
    const flushes = await Promise.allSettled([stdout.flush(), stderr.flush()])
    if (flushes.some(result => result.status === "rejected")) {
      exitCode = 1
    }
    process.exit(exitCode)
  })()
}

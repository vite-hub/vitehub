import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { readdir } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { createInterface } from "node:readline/promises"
import { pathToFileURL } from "node:url"

import { redactInspectionText, redactInspectionValue } from "./inspect.ts"
import type { HostCliRun } from "./host-credentials.ts"
import type { ProvisionProvider, ProvisionStep } from "./provision.ts"

import { internalErrorDiagnostics } from "./error-diagnostics.ts"
import { isPlainObject } from "./object.ts"

const missingCliVite = Symbol.for("vitehub.cli.missing-vite")

export function rethrowCliViteImportError(error: unknown, importer: string): never {
  if (error instanceof Error && Reflect.get(error, "code") === "ERR_MODULE_NOT_FOUND" && error.message === `Cannot find package 'vite' imported from ${importer}`) {
    Object.assign(error, { [missingCliVite]: true })
  }
  throw error
}

export function isCliViteMissing(error: unknown): boolean {
  return error instanceof Error && Reflect.get(error, missingCliVite) === true
}

/** Validate an explicit `--url` before sending a Console request. The caller adds the RPC path. */
export function appUrlError(url: string): string | undefined {
  let base: URL
  try {
    base = new URL(url)
  }
  catch {
    return "--url must be a URL."
  }
  const local = base.hostname === "localhost" || base.hostname === "127.0.0.1" || base.hostname === "[::1]"
  if (base.protocol !== "https:" && !(local && base.protocol === "http:")) return "--url must use HTTPS, except for localhost."
  if (base.username || base.password || base.search || base.hash) return "--url must not contain credentials, a query, or a fragment."
  const consolePath = /(?:^|\/)_vitehub(?:\/|$)/.exec(base.pathname)
  if (consolePath) {
    const app = `${base.origin}${base.pathname.slice(0, consolePath.index).replace(/\/$/, "")}`
    return `--url is the app URL, not the Console URL. Pass --url ${app}.`
  }
}

export interface ViteHubCliStreams {
  stderr: { write: (chunk: string | Uint8Array, encoding?: BufferEncoding | StdoutWriteCallback, callback?: StdoutWriteCallback) => unknown }
  stdout: { write: (chunk: string | Uint8Array) => unknown }
}

export interface ViteHubCliSpawnResult {
  exitCode: number | null
  signal?: NodeJS.Signals | null
  /** The output of the child when `stdout` is `pipe`. */
  stdout?: string
  /** The error output of the child when `stderr` is `pipe`. */
  stderr?: string
}

export interface ViteHubCliSpawnOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  onOutput?: (text: string, stream: "stdout" | "stderr") => void
  stderr?: "inherit" | "pipe"
  /** `ignore` gives the child no terminal input, so a tool that asks questions on a terminal does not ask. */
  stdin?: "ignore" | "inherit"
  /** `stderr` sends the child's stdout to the parent's stderr, so the parent's stdout keeps only its own output. */
  stdout?: "inherit" | "pipe" | "stderr"
}

export type ViteHubCliSpawn = (
  command: string,
  args: string[],
  options?: ViteHubCliSpawnOptions,
) => Promise<ViteHubCliSpawnResult>

/** Where a call to an app goes through the Console: the operation endpoint of the app's Console project, and the token of `vitehub login`. */
export interface ViteHubCliConsoleRoute {
  authorization: string
  target: string
  /** The team to act on, by id or slug, from `--team` or `VITEHUB_CONSOLE_TEAM`. */
  team?: string
}

export interface ViteHubCliContext extends ViteHubCliStreams {
  /**
   * Finds the app at `url` in the Console of `vitehub login` and returns the route that lets the Console sign the call.
   * Returns nothing when the command must call the app directly, such as when a `VITEHUB_CONSOLE_PRIVATE_KEY_<NAME>` is set.
   */
  consoleRoute?: (url: string, signal: AbortSignal) => Promise<ViteHubCliConsoleRoute | undefined>
  cwd: string
  env: NodeJS.ProcessEnv
  /** Replaces `fetch` for commands that call a running app, so tests need no server. */
  fetch?: typeof fetch
  /**
   * Loads the project config for a build on `host` and returns the Provision Steps of its plugins, with the config root
   * that holds `.vitehub/provision.json`. Setup commands, such as `vitehub deploy`, call it only when they need the
   * steps, so they still run on a config that throws.
   */
  loadProvision?: (host: ProvisionProvider) => Promise<ViteHubCliProvision>
  /** The deployed app's public origin from `vitehub({ publicUrl })`, when it is one string. */
  publicUrl?: string
  rootDir: string
  /**
   * How many leading `args` of the command came before its name, such as `--url <origin>` in
   * `vitehub --url <origin> scans submit`. After them, an operation input with the name of a CLI flag wins.
   */
  routedArgs?: number
  /** Replaces the host CLI runner, such as for `wrangler auth token`, so tests need no real host CLI. */
  runHostCli?: HostCliRun
  spawn: ViteHubCliSpawn
}

export interface ViteHubCliProvision {
  env?: NodeJS.ProcessEnv
  rootDir: string
  steps: readonly ProvisionStep[]
}

export interface ViteHubCliFeature {
  description?: string
  name: string
  run: (args: string[], context: ViteHubCliContext) => Promise<number | void> | number | void
  usage?: string
}

/**
 * A top-level command, such as `vitehub status`. It runs before the CLI loads the project config, with `rootDir` set to
 * the working directory, so it works in an empty directory and on a project whose config throws.
 */
export interface ViteHubCliCommand {
  name: string
  description: string
  usage: string
  run: (args: string[], context: ViteHubCliContext) => Promise<number>
}

export interface ViteHubCliCommandNamespace {
  /** The feature that `vitehub <name>` runs when the next argument names no other feature. It gets every argument after `<name>`. */
  defaultFeature?: string
  description?: string
  features: ViteHubCliFeature[]
  name: string
}

/** The flags of `vitehub seed` that every seed gets. */
export interface ViteHubCliSeedOptions {
  /** `--database <name>`: seed only this Database. Only the Database seed runs. */
  database?: string
  /** The process environment with the env files of `--stage`. */
  env: NodeJS.ProcessEnv
  /** `--remote`: write the deployed stores. Without it, a seed writes only local data. */
  remote: boolean
  /** `--timeout <ms>` of each call to the app. */
  timeout?: number
  /** The deployed app with `--remote`: `--url`, or `vitehub({ publicUrl })`. */
  url?: string
}

/** The seed files of one primitive, which `vitehub seed` writes. */
export interface ViteHubCliSeed {
  /** Where the seed files are, such as `server/seed/kv/`. `vitehub seed` names it when it finds no seed files. */
  files: string
  /** The primitive, such as `database` or `kv`. `vitehub seed <name>` runs only this seed. */
  name: string
  /** Writes the seed files and returns the exit code, or `undefined` when the project has no seed files for this primitive. */
  run: (options: ViteHubCliSeedOptions, context: ViteHubCliContext) => Promise<number | undefined>
}

export interface ViteHubCliContributor {
  namespaces: ViteHubCliCommandNamespace[]
  provision?: ProvisionStep[]
  /** The seed files that `vitehub seed` writes. */
  seeds?: ViteHubCliSeed[]
  /** The deployed app's public origin. Commands receive it as `context.publicUrl`. */
  publicUrl?: string
}

export type ViteHubCliContributorFactory = () => ViteHubCliContributor | undefined | Promise<ViteHubCliContributor | undefined>

export interface ViteHubCliPluginMetadata {
  cli?: ViteHubCliContributor | ViteHubCliContributorFactory
}

export interface ViteHubCliContributingPlugin {
  vitehub?: ViteHubCliPluginMetadata
}

type StdoutWriteCallback = (error?: Error | null) => void

const stdoutRedirectQueueKey = Symbol.for("vite-hub.internal.stdout-redirect-queue")
type StdoutRedirectGlobal = typeof globalThis & {
  [stdoutRedirectQueueKey]?: Promise<void>
  [stdoutRedirectWriterKey]?: typeof process.stdout.write
  [stdoutRedirectSourceKey]?: typeof process.stdout.write
  [stdoutRedirectActiveKey]?: boolean
}

const stdoutRedirectWriterKey = Symbol.for("vite-hub.internal.stdout-redirect-writer")
const stdoutRedirectSourceKey = Symbol.for("vite-hub.internal.stdout-redirect-source")
const stdoutRedirectActiveKey = Symbol.for("vite-hub.internal.stdout-redirect-active")

const stdoutRedirectGlobal = globalThis as StdoutRedirectGlobal

/**
 * Sends `process.stdout` writes to stderr while `run` loads project config.
 * Vite, Nitro, Nuxt, and their plugins log info lines to stdout. Those lines must not mix with JSON or raw command output.
 */
// SAFETY: The default Node stream is adapted to the narrower ViteHub stream contract.
export async function withStdoutOnStderr<T>(run: () => Promise<T>, stderr: ViteHubCliStreams["stderr"] = process.stderr as ViteHubCliStreams["stderr"]): Promise<T> {
  getStableStdoutWrite()
  const previous = stdoutRedirectGlobal[stdoutRedirectQueueKey] ?? Promise.resolve()
  let release!: () => void
  stdoutRedirectGlobal[stdoutRedirectQueueKey] = new Promise<void>(resolve => { release = resolve })
  await previous

  const write = process.stdout.write
  if (stdoutRedirectGlobal[stdoutRedirectWriterKey] === undefined) {
    stdoutRedirectGlobal[stdoutRedirectSourceKey] = write
    stdoutRedirectGlobal[stdoutRedirectWriterKey] = write.bind(process.stdout) as typeof process.stdout.write
  }
  stdoutRedirectGlobal[stdoutRedirectActiveKey] = true
  process.stdout.write = ((chunk: string | Uint8Array, encoding?: BufferEncoding | StdoutWriteCallback, callback?: StdoutWriteCallback) => {
    const done = typeof encoding === "function" ? encoding : callback
    let called = false
    const onComplete = (error?: Error | null) => {
      if (called) return
      called = true
      done?.(error)
    }
    const result = typeof encoding === "function"
      ? stderr.write(chunk, onComplete)
      : stderr.write(chunk, encoding, onComplete)
    if (done && !called) {
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        void Promise.resolve(result).then(
          () => onComplete(),
          error => onComplete(error instanceof Error ? error : new Error(String(error))),
        )
      }
      else if (stderr.write.length < 2) {
        onComplete()
      }
    }
    return result as boolean
  }) as typeof process.stdout.write
  try {
    return await run()
  }
  finally {
    process.stdout.write = write
    stdoutRedirectGlobal[stdoutRedirectActiveKey] = false
    release()
  }
}

interface ClosableNitro {
  close: () => Promise<void>
}

/**
 * A Vite plugin for CLI discovery that collects the Nitro instances that Vite's config hooks create, and `close()` to stop them.
 * Nitro's Vite plugin starts its dev env runner (a worker thread, or Miniflare for Cloudflare) while Vite resolves a `serve`
 * config. Discovery never uses that runner. If it stays open, the process does not exit by itself, and when the CLI
 * then calls `process.exit()`, a StackBlitz WebContainer stops running later processes such as `vite`.
 */
export function createCliDiscoveryNitroCloser(): { close: () => Promise<void>, plugin: { name: string, nitro: { setup: (nitro: ClosableNitro) => void } } } {
  const instances: ClosableNitro[] = []
  return {
    close: async () => {
      await Promise.all(instances.splice(0).map(nitro => nitro.close()))
    },
    plugin: {
      name: "vite-hub/cli-discovery-nitro",
      nitro: { setup: nitro => { instances.push(nitro) } },
    },
  }
}

/** The inline config of {@link viteCliProjectConfig}. Its plugin is typed structurally, because this package does not depend on Vite. */
export interface ViteCliProjectConfig {
  configFile?: string
  plugins: { config: { handler: (config: { root?: string }) => { root: string }, order: "pre" }, enforce: "pre", name: string }[]
  root?: string
  vitehubCliRoot?: string
}

/** Let Vite load its config normally, without overriding the root declared by the project. */
export function viteCliProjectConfig(rootDir: string): ViteCliProjectConfig {
  const configFile = ["js", "mjs", "ts", "cjs", "mts", "cts"]
    .map(extension => resolve(rootDir, `vite.config.${extension}`))
    .find(file => existsSync(file))
  if (!configFile) return { root: rootDir, plugins: [] }
  return {
    configFile,
    vitehubCliRoot: rootDir,
    plugins: [{
      name: "vite-hub/cli-discovery-root",
      enforce: "pre" as const,
      config: {
        order: "pre" as const,
        handler: ({ root }: { root?: string }) => ({ root: resolve(rootDir, root || ".") }),
      },
    }],
  }
}

interface NuxtConfigJiti {
  createJiti: (id: string, options: { interopDefault: true }) => { import: (id: string) => Promise<unknown> }
}

export interface NuxtConfigImport {
  files: Set<string>
  import: (id: string) => Promise<unknown>
}

export async function createNuxtConfigImport(rootDir: string, kitPath: string): Promise<NuxtConfigImport | undefined> {
  const require = createRequire(kitPath)
  let jitiPath: string
  try {
    jitiPath = require.resolve("jiti", { paths: [dirname(kitPath), rootDir] })
  }
  catch {
    return
  }
  const { createJiti }: NuxtConfigJiti = await import(pathToFileURL(jitiPath).href)
  const jiti = createJiti(join(rootDir, "nuxt.config"), { interopDefault: true })
  const files = new Set<string>()
  return {
    files,
    async import(id) {
      const before = new Set(Object.keys(require.cache))
      try {
        return await jiti.import(id)
      }
      finally {
        for (const file of Object.keys(require.cache).filter(file => !before.has(file))) {
          files.add(file)
          Reflect.deleteProperty(require.cache, file)
        }
      }
    },
  }
}

/** Returns the unredirected process stdout writer for payload output. */
export function getStableStdoutWrite(): typeof process.stdout.write {
  const current = process.stdout.write
  if (!stdoutRedirectGlobal[stdoutRedirectActiveKey] && stdoutRedirectGlobal[stdoutRedirectSourceKey] !== current) {
    stdoutRedirectGlobal[stdoutRedirectSourceKey] = current
    stdoutRedirectGlobal[stdoutRedirectWriterKey] = current.bind(process.stdout) as typeof process.stdout.write
  }
  return stdoutRedirectGlobal[stdoutRedirectWriterKey] ?? current.bind(process.stdout)
}

async function resolveContributor(value: ViteHubCliPluginMetadata["cli"]): Promise<ViteHubCliContributor | undefined> {
  return typeof value === "function" ? await value() : value
}

/**
 * The seed files in `dir` and its subfolders, as sorted paths relative to `dir` with `/`. Files and folders whose name
 * starts with `.`, such as `.gitkeep`, are not seed files. Returns `undefined` when `dir` does not exist.
 */
export async function listSeedFiles(dir: string): Promise<string[] | undefined> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (!entries) return
  return entries
    .filter(entry => entry.isFile())
    .map(entry => relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .filter(file => !file.split("/").some(segment => segment.startsWith(".")))
    .sort()
}

/** Resolves command namespaces and Provision Steps from one contribution per plugin. */
export async function collectViteHubCliContribution(plugins: readonly unknown[]): Promise<Required<Omit<ViteHubCliContributor, "publicUrl">> & Pick<ViteHubCliContributor, "publicUrl">> {
  const namespaces = new Map<string, ViteHubCliCommandNamespace>()
  const steps = new Map<string, ProvisionStep>()
  const seeds = new Map<string, ViteHubCliSeed>()
  let publicUrl: string | undefined

  for (const plugin of plugins) {
    if (!plugin || typeof plugin !== "object" || !Object.hasOwn(plugin, "vitehub")) continue
    const metadata = (plugin as ViteHubCliContributingPlugin).vitehub
    const contributor = await resolveContributor(metadata?.cli)
    if (!contributor) continue
    publicUrl ??= contributor.publicUrl

    for (const namespace of contributor.namespaces) {
      const existing = namespaces.get(namespace.name)
      if (!existing) {
        namespaces.set(namespace.name, { ...namespace, features: [...namespace.features] })
        continue
      }

      const features = new Map(existing.features.map(feature => [feature.name, feature]))
      for (const feature of namespace.features) {
        features.set(feature.name, feature)
      }
      existing.features = [...features.values()]
    }
    for (const step of contributor.provision ?? []) {
      steps.set(step.id, step)
    }
    for (const seed of contributor.seeds ?? []) {
      seeds.set(seed.name, seed)
    }
  }

  return { namespaces: [...namespaces.values()], provision: [...steps.values()], seeds: [...seeds.values()], ...(publicUrl ? { publicUrl } : {}) }
}

/**
 * Environment variable that sets the default Compatible Vite Development Server URL for runtime commands.
 */
export const viteHubDevServerUrlEnv = "VITEHUB_DEV_SERVER_URL"


/**
 * Dev server target options that runtime commands share.
 *
 * The target is always a local Vite Development Server. Dev endpoints trust
 * the guard header, the request origin, and a token file under the project
 * root. A deployed stage has none of these, so this helper is dev-only.
 */
export interface ViteHubDevTargetArgs {
  timeout?: number
  url?: string
}

/**
 * Error factories for dev target option parsing. Each owner package passes
 * its own diagnostics, so error codes stay owned by the command.
 */
export interface ViteHubDevTargetOptionErrors {
  invalidInlineTimeout: (message: string) => Error
  invalidTimeout: (message: string) => Error
  missingValue: (message: string) => Error
  /** A removed option, such as `--server`. The message names the option that replaces it. */
  unknownOption: (message: string) => Error
}

/**
 * Guarded dev endpoint that a runtime command calls.
 */
export interface ViteHubDevEndpoint {
  header: string
  headerValue: string
  route: string
}

export interface ViteHubDevServerDiscoveryOptions {
  endpoint: ViteHubDevEndpoint
  fetch: typeof fetch
  /** Parses the untrusted discovery payload into the caller's contract. */
  parseDiscovery?: (value: unknown) => unknown
  /**
   * Checks the root that the dev server reports. Defaults to exact equality with `rootDir`.
   */
  isCompatibleRoot?: (rootDir: string, serverRoot: string) => boolean
  rootDir: string
  serverUrl: string
  signal?: AbortSignal | null
  stderr: ViteHubCliStreams["stderr"]
}

export interface ViteHubDevServerTarget<TDiscovery> {
  discovery: TDiscovery
  /** Absolute URL of the guarded dev endpoint. */
  url: string
}


function parseViteHubDevTimeout(value: string, error: (message: string) => Error): number {
  if (!/^\d+$/.test(value)) throw error("--timeout must be an integer from 1 to 2147483647 milliseconds.")
  const timeout = Number(value)
  if (timeout > 2_147_483_647) throw error("--timeout must be at most 2147483647 milliseconds.")
  if (!Number.isInteger(timeout) || timeout < 1) {
    throw error("--timeout must be an integer from 1 to 2147483647 milliseconds.")
  }
  return timeout
}

/**
 * Reads one dev target option at `args[index]`: `--url <url>`, `--url=<url>`,
 * `--timeout <ms>` or `--timeout=<ms>`. `--url` is always the app, and `--server` fails with the fix.
 *
 * Returns the number of extra arguments that the option used (`0` or `1`), or
 * `undefined` when `args[index]` is not a dev target option.
 */
export function readViteHubDevTargetOption(
  args: readonly string[],
  index: number,
  target: ViteHubDevTargetArgs,
  errors: ViteHubDevTargetOptionErrors,
): 0 | 1 | undefined {
  const arg = args[index]
  if (arg === undefined) return
  const readValue = () => {
    const value = args[index + 1]
    if (!value || value.startsWith("-")) throw errors.missingValue(`Missing value for ${arg}.`)
    return value
  }
  if (arg === "--url") {
    target.url = readValue()
    return 1
  }
  if (arg.startsWith("--url=")) {
    const value = arg.slice("--url=".length)
    if (!value) throw errors.missingValue(`Missing value for ${arg}.`)
    target.url = value
    return 0
  }
  if (arg === "--timeout") {
    target.timeout = parseViteHubDevTimeout(readValue(), errors.invalidTimeout)
    return 1
  }
  if (arg.startsWith("--timeout=")) {
    target.timeout = parseViteHubDevTimeout(arg.slice("--timeout=".length), errors.invalidInlineTimeout)
    return 0
  }
}

/**
 * Read options in order. A command can handle its own flags, including `--json` for Email formats.
 * Return the number of extra arguments consumed, or undefined to try the shared options.
 */
export function readCliCommandArgs(
  args: readonly string[],
  parsed: ViteHubDevTargetArgs & { help: boolean, json: boolean },
  errors: ViteHubDevTargetOptionErrors,
  option: (arg: string, index: number) => 0 | 1 | undefined,
  positional: (arg: string) => void,
): void {
  let options = true
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (!options || !arg.startsWith("-")) positional(arg)
    else if (arg === "--") options = false
    else if (arg === "-h" || arg === "--help") parsed.help = true
    else {
      const consumed = option(arg, index) ?? readViteHubDevTargetOption(args, index, parsed, errors)
      if (consumed !== undefined) index += consumed
      else if (arg === "--json") parsed.json = true
      else throw errors.unknownOption(`Unknown option: ${arg}.`)
    }
  }
}

/** Select the error format even when parsing fails before reaching `--json`. */
export function hasCliJsonFlag(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--") return false
    if (arg === "--json") return true
  }
  return false
}

/**
 * Reads `--<name> <value>` or `--<name>=<value>` at `args[index]`. Returns the value and the number of extra arguments
 * that the option used (`0` or `1`), or `undefined` when `args[index]` is another argument. Throws `error` when the value
 * is missing.
 */
export function readCliOptionValue(
  args: readonly string[],
  index: number,
  name: string,
  error: (message: string) => Error,
): { consumed: 0 | 1, value: string } | undefined {
  const arg = args[index]!
  if (arg === `--${name}`) {
    const value = args[index + 1]
    if (value === undefined || value.startsWith("--")) throw error(`--${name} needs a value.`)
    return { consumed: 1, value }
  }
  if (arg.startsWith(`--${name}=`)) return { consumed: 0, value: arg.slice(name.length + 3) }
}

/** Reads the value of `--<name>` as an integer from 1. Throws `error` for any other value. */
export function parseCliPositiveInteger(name: string, value: string | undefined, error: (message: string) => Error): number {
  const number = Number(value)
  if (!value || !Number.isInteger(number) || number < 1) throw error(`--${name} must be a positive integer.`)
  return number
}

/** A command failure. `code` and `fix` show only when the caller has them. */
export interface ViteHubCliFailure {
  code?: string
  fix?: string
  message: string
}

/** Writes a command failure: as `{ error }` JSON on stdout with `--json`, else the message and fix on stderr. Returns exit code 1. */
export function writeCliFailure(json: boolean, streams: ViteHubCliStreams, failure: ViteHubCliFailure): number {
  if (json) streams.stdout.write(`${JSON.stringify({ error: failure }, null, 2)}\n`)
  else streams.stderr.write(`${failure.message}${failure.fix ? `\n${failure.fix}` : ""}\n`)
  return 1
}

/** Asks a question on the terminal through stderr. Only `y` or `yes`, in any case, is a yes. */
export async function askOnTerminal(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return /^y(es)?$/i.test((await terminal.question(question)).trim())
  }
  finally {
    terminal.close()
  }
}

/**
 * Resolves a dev endpoint route against the dev server URL. Throws when the URL is not valid.
 */
export function viteHubDevEndpointUrl(serverUrl: string, route: string): string {
  return new URL(route, serverUrl.endsWith("/") ? serverUrl : `${serverUrl}/`).href
}

/**
 * Calls a guarded dev endpoint. Adds the endpoint guard header to `init.headers`.
 */
export async function fetchViteHubDevEndpoint(
  fetchImpl: typeof fetch,
  url: string,
  endpoint: Pick<ViteHubDevEndpoint, "header" | "headerValue">,
  init: RequestInit = {},
): Promise<Response> {
  const headers = {
    ...Object.fromEntries(new Headers(init.headers)),
    [endpoint.header]: endpoint.headerValue,
  }
  return await fetchImpl(url, {
    ...init,
    redirect: "manual",
    headers,
  })
}

function redactInspectionUrlPart(value: string): string {
  const separator = value[0]
  if (separator !== "?" && separator !== "#") return redactInspectionText(value)

  const redacted = value.slice(1).split("&").map(pair => {
    const equals = pair.indexOf("=")
    if (equals < 0) return pair
    const rawKey = pair.slice(0, equals)
    try {
      // SAFETY: URLSearchParams.next().value is a string tuple for a non-empty parameter pair.
      const entry = new URLSearchParams(pair).entries().next().value as [string, string] | undefined
      if (entry && redactInspectionValue(entry[1], entry[0]) !== entry[1]) return `${rawKey}=[redacted]`
    }
    catch {
      // Malformed query pairs stay unchanged for the text redactor below.
    }
    return pair
  }).join("&")
  return `${separator}${redactInspectionText(redacted)}`
}

function devServerDisplayUrl(value: string): string {
  try {
    const url = new URL(value)
    const query = redactInspectionUrlPart(url.search)
    const fragment = redactInspectionUrlPart(url.hash)
    const hasSecretQuery = query !== url.search
    const hasSecretFragment = fragment !== url.hash
    if (!url.username && !url.password && !hasSecretQuery && !hasSecretFragment) {
      return redactInspectionText(url.origin === "null" ? value.replace(/^[\s\S]+@/, "[redacted]@") : value)
    }
    if (url.username) url.username = "[redacted]"
    if (url.password) url.password = "[redacted]"
    const display = url.href.replace(/%5Bredacted%5D/g, "[redacted]")
    const queryStart = display.indexOf("?")
    const fragmentStart = display.indexOf("#")
    const pathEnd = [queryStart, fragmentStart].filter(index => index >= 0).sort((a, b) => a - b)[0] ?? display.length
    const path = display.slice(0, pathEnd)
    const redactedPath = redactInspectionText(url.origin === "null" ? path.replace(/^[\s\S]+@/, "[redacted]@") : path)
    return `${redactedPath}${queryStart >= 0 ? query : ""}${fragmentStart >= 0 ? fragment : ""}`
  }
  catch {
    const redacted = value.replace(/\/\/[\s\S]+@/g, "//[redacted]@").replace(/^[\s\S]+@/, "[redacted]@")
    const queryStart = redacted.indexOf("?")
    const fragmentStart = redacted.indexOf("#")
    const pathEnd = [queryStart, fragmentStart].filter(index => index >= 0).sort((a, b) => a - b)[0] ?? redacted.length
    const path = redacted.slice(0, pathEnd)
    const queryEnd = fragmentStart >= 0 && fragmentStart > queryStart ? fragmentStart : undefined
    const query = queryStart >= 0 ? redactInspectionUrlPart(redacted.slice(queryStart, queryEnd)) : ""
    const fragment = fragmentStart >= 0 ? redactInspectionUrlPart(redacted.slice(fragmentStart)) : ""
    return `${redactInspectionText(path)}${query}${fragment}`
  }
}

/**
 * Finds a Compatible Vite Development Server through the discovery `GET` of a guarded dev endpoint.
 *
 * Writes the reason to `stderr` and returns `undefined` when the URL is not
 * valid, the server does not answer, or the server root does not match.
 */
export async function discoverViteHubDevServer<TDiscovery extends { root?: unknown } = Record<string, unknown>>(
  options: ViteHubDevServerDiscoveryOptions & { parseDiscovery?: (value: unknown) => TDiscovery },
): Promise<ViteHubDevServerTarget<TDiscovery> | undefined> {
  let url: string
  try {
    url = viteHubDevEndpointUrl(options.serverUrl, options.endpoint.route)
  }
  catch {
    options.stderr.write(`Invalid Vite Development Server URL: ${devServerDisplayUrl(options.serverUrl)}\n`)
    return
  }
  let response: Response
  try {
    response = await fetchViteHubDevEndpoint(options.fetch, url, options.endpoint, {
      headers: { accept: "application/json" },
      ...(options.signal ? { signal: options.signal } : {}),
    })
  }
  catch {
    options.stderr.write(`No Compatible Vite Development Server found at ${devServerDisplayUrl(options.serverUrl)}.\n`)
    return
  }
  if (!response.ok) {
    const message = response.status >= 500 ? redactInspectionText((await response.text().catch(() => "")).trim()) : ""
    options.stderr.write(message
      ? `The Vite Development Server at ${devServerDisplayUrl(options.serverUrl)} failed with HTTP ${response.status}: ${message}\n`
      : `No Compatible Vite Development Server found at ${devServerDisplayUrl(options.serverUrl)}.\n`)
    return
  }
  const payload: unknown = await response.json().catch(() => ({}))
  // SAFETY: owner parsers establish their discovery shape; unparsed responses are normalized to plain records.
  const discovery = (options.parseDiscovery ? options.parseDiscovery(payload) : isPlainObject(payload) ? payload : {}) as TDiscovery
  if (options.signal?.aborted) {
    options.stderr.write(`No Compatible Vite Development Server found at ${devServerDisplayUrl(options.serverUrl)}.\n`)
    return
  }
  const isCompatibleRoot = options.isCompatibleRoot ?? ((rootDir: string, serverRoot: string) => serverRoot === rootDir)
  if (discovery.root !== undefined && typeof discovery.root !== "string") {
    options.stderr.write("Invalid Vite Development Server discovery root.\n")
    return
  }
  if (typeof discovery.root === "string" && !isCompatibleRoot(options.rootDir, discovery.root)) {
    options.stderr.write(`Compatible Vite Development Server root mismatch: ${devServerDisplayUrl(discovery.root)}\n`)
    return
  }
  return { discovery, url }
}

/** File in the project root where the running dev server tells commands where it listens. */
export const viteHubDevServerFile = ".vitehub/dev-server.json"

export interface ViteHubDevServerInfo {
  /** The root of the project that the server runs. */
  root: string
  /** Where the server listens, such as `http://localhost:5173/`. */
  url: string
}

export function writeViteHubDevServerFile(root: string, info: ViteHubDevServerInfo): void {
  const file = join(root, viteHubDevServerFile)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(info)}\n`)
}

export function removeViteHubDevServerFile(root: string): void {
  rmSync(join(root, viteHubDevServerFile), { force: true })
}

/** The dev server that runs in `root`, or undefined when there is no file or it is not valid. */
export function readViteHubDevServerFile(root: string): ViteHubDevServerInfo | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(join(root, viteHubDevServerFile), "utf8"))
    const url = isPlainObject(value) ? value.url : undefined
    const served = isPlainObject(value) ? value.root : undefined
    return typeof url === "string" && url && typeof served === "string" && served ? { root: served, url } : undefined
  }
  catch {
    return undefined
  }
}

/**
 * Where a command finds the dev server of its project: the file that the server wrote in a project root, else
 * `VITEHUB_DEV_SERVER_URL`. It never guesses a port, since another project may use it.
 */
export function findViteHubDevServerUrl(roots: readonly string[], env: NodeJS.ProcessEnv): string | undefined {
  for (const root of roots) {
    const file = readViteHubDevServerFile(root)
    if (file && roots.some(candidate => candidate.replace(/\/+$/, "") === file.root.replace(/\/+$/, ""))) return file.url
  }
  return env[viteHubDevServerUrlEnv] || undefined
}

/**
 * The dev server of the project, as {@link findViteHubDevServerUrl} finds it. Without one, it throws
 * `INTERNAL_DEV_SERVER_NOT_FOUND` for `command`, such as `agent dev`, instead of guessing a port.
 */
export function requireViteHubDevServerUrl(roots: readonly string[], env: NodeJS.ProcessEnv, command: string): string {
  const url = findViteHubDevServerUrl(roots, env)
  if (!url) throw internalErrorDiagnostics.INTERNAL_DEV_SERVER_NOT_FOUND({ command })
  return url
}

/** Whether an explicit app URL identifies this project's discovered dev listener. */
export function isViteHubDevServerUrl(app: URL, roots: readonly string[], env: NodeJS.ProcessEnv): boolean {
  const configured = findViteHubDevServerUrl(roots, env)
  if (!configured) return false
  try {
    const dev = new URL(configured)
    return app.origin === dev.origin && app.pathname.replace(/\/+$/, "") === dev.pathname.replace(/\/+$/, "")
  }
  catch {
    return false
  }
}

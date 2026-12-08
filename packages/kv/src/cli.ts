import type { KVDriver } from "./types.ts"
import { readFile } from "node:fs/promises"
import { extname, join, relative, resolve } from "node:path"

import * as v from "valibot"

import { askOnTerminal, listSeedFiles, parseCliPositiveInteger, readCliOptionValue, readViteHubDevTargetOption, writeCliFailure } from "@vite-hub/internal/cli"
import { callOperationFromCli } from "@vite-hub/internal/operations"
import { isRecord } from "@vite-hub/internal/object"

import { kvErrorDiagnostics } from "./error-diagnostics.ts"
import { kvDevDefaultListLimit, kvDevMaximumListLimit } from "./results.ts"

import type { ViteHubCliContext, ViteHubCliContributor, ViteHubCliSeed, ViteHubCliSeedOptions, ViteHubCliStreams } from "@vite-hub/internal/cli"
import type { KVDevOperation } from "./results.ts"
import type { KVDevDeleteResult, KVDevGetResult, KVDevHasResult, KVDevListResult, KVDevSetResult } from "./runtime/operations.ts"

export type KVCliContext = Pick<ViteHubCliContext, "consoleRoute" | "cwd" | "env" | "fetch" | "rootDir"> & ViteHubCliStreams

export interface KVCliOptions {
  /** Asks whether `delete` may delete a key. Defaults to a prompt on a terminal, and refuses without one. */
  confirm?: (question: string) => boolean | Promise<boolean>
  fetch?: typeof fetch
  /** The project root that holds `server/seed/kv/`. Defaults to the root of the CLI context. */
  projectRoot?: () => string
}

type KVCliOption = "cursor" | "json-value" | "limit" | "prefix" | "ttl"

interface KVCommand {
  description: string
  key: boolean
  name: KVDevOperation
  options: readonly KVCliOption[]
  value?: boolean
}

interface ParsedKVArgs {
  cursor?: string
  help: boolean
  json: boolean
  jsonValue: boolean
  key?: string
  limit?: number
  prefix?: string
  store?: string
  timeout?: number
  ttl?: number
  url?: string
  value?: string
  yes: boolean
}

const usageError = (problem: string) => kvErrorDiagnostics.KV_CLI_USAGE({ problem })

const kvDevTargetErrors = {
  invalidInlineTimeout: usageError,
  invalidTimeout: usageError,
  missingValue: usageError,
  unknownOption: usageError,
}

const kvCommands: readonly KVCommand[] = [
  { description: "List keys of a KV store, one page at a time.", key: false, name: "list", options: ["prefix", "limit", "cursor"] },
  { description: "Print the value of one key.", key: true, name: "get", options: [] },
  { description: "Check if a key exists. The exit code is 0 when it exists and 1 when it does not.", key: true, name: "has", options: [] },
  { description: "Write the value of one key.", key: true, name: "set", options: ["ttl", "json-value"], value: true },
  { description: "Delete one key.", key: true, name: "delete", options: [] },
]

const setCommand = kvCommands.find(command => command.name === "set")!

const optionUsage: Record<KVCliOption, string> = {
  "cursor": "[--cursor <cursor>]",
  "json-value": "[--json-value]",
  "limit": "[--limit <n>]",
  "prefix": "[--prefix <prefix>]",
  "ttl": "[--ttl <seconds>]",
}

const optionHelp: Record<KVCliOption, string> = {
  "cursor": "  --cursor <cursor>   Read the page after this cursor. `list` prints the next cursor.",
  "json-value": "  --json-value        Parse the value as JSON. Without it, the value is a string.",
  "limit": `  --limit <n>         Show at most n keys. Defaults to ${kvDevDefaultListLimit}. Maximum ${kvDevMaximumListLimit}.`,
  "prefix": "  --prefix <prefix>   Show only keys that start with this prefix.",
  "ttl": "  --ttl <seconds>     Expire the key after this time. Some drivers ignore TTL or raise it to a minimum.",
}

function commandUsage(command: KVCommand): string {
  const key = command.key ? " <key>" : ""
  const value = command.value ? " <value|@file>" : ""
  const options = command.options.map(option => ` ${optionUsage[option]}`).join("")
  return `vitehub kv ${command.name}${key}${value}${options} [--store <name>] [--json]${command.name === "delete" ? " [--yes]" : ""} [--url <url>]`
}

function writeUsage(command: KVCommand, stream: ViteHubCliStreams["stdout"]): void {
  stream.write([
    `Usage: ${commandUsage(command)}`,
    "",
    command.description,
    "The command runs the kv operation of the app: on the dev server of this project, or on a deployed app with --url.",
    ...(command.value ? ["A value that starts with @ names a UTF-8 file. The path is relative to the current directory."] : []),
    "",
    "Options:",
    ...command.options.map(option => optionHelp[option]),
    "  --store <name>      KV store. Defaults to `default`.",
    "  --json              Print JSON.",
    ...(command.name === "delete" ? ["  --yes, -y           Delete without asking. Without it, the command asks on a terminal and refuses elsewhere."] : []),
    "  --url <url>         Deployed app URL. Set VITEHUB_CONSOLE_PRIVATE_KEY_<NAME> to sign the calls. Defaults to the dev server of this project.",
    "  --timeout <ms>      Request timeout.",
    "  -h, --help          Show this help.",
    "",
  ].join("\n"))
}

function parseTTL(value: string): number {
  const ttl = Number(value)
  if (!value || !Number.isFinite(ttl) || ttl <= 0) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: "--ttl must be a positive number." })
  return ttl
}

function parseArgs(command: KVCommand, args: readonly string[]): ParsedKVArgs {
  const parsed: ParsedKVArgs = { help: false, json: false, jsonValue: false, yes: false }
  const positionals: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === "-h" || arg === "--help") {
      parsed.help = true
      continue
    }
    if (arg === "--json") {
      parsed.json = true
      continue
    }
    if (command.name === "delete" && (arg === "--yes" || arg === "-y")) {
      parsed.yes = true
      continue
    }
    if (arg === "--json-value" && command.options.includes("json-value")) {
      parsed.jsonValue = true
      continue
    }
    if (arg === "--") {
      positionals.push(...args.slice(index + 1))
      break
    }
    const targetOption = readViteHubDevTargetOption(args, index, parsed, kvDevTargetErrors)
    if (targetOption !== undefined) {
      index += targetOption
      continue
    }
    const store = readCliOptionValue(args, index, "store", usageError)
    if (store) {
      if (!store.value.trim()) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: "--store needs a nonempty name." })
      parsed.store = store.value
      index += store.consumed
      continue
    }
    let matched = false
    for (const option of ["cursor", "limit", "prefix", "ttl"] as const) {
      if (!command.options.includes(option)) continue
      const read = readCliOptionValue(args, index, option, usageError)
      if (!read) continue
      if (option === "cursor" && !read.value.trim()) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: "--cursor needs a nonempty value." })
      if (option === "ttl") parsed.ttl = parseTTL(read.value)
      else if (option === "limit") parsed.limit = parseCliPositiveInteger(option, read.value, usageError)
      else parsed[option] = read.value
      index += read.consumed
      matched = true
      break
    }
    if (matched) continue
    if (arg.startsWith("-")) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: `Unknown option: ${arg}.` })
    positionals.push(arg)
  }
  const expected = (command.key ? 1 : 0) + (command.value ? 1 : 0)
  if (positionals.length > expected) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: `Unexpected argument: ${positionals[expected]}.` })
  if (command.key) parsed.key = positionals[0]
  if (command.value) parsed.value = positionals[1]
  if (!parsed.help && command.key && parsed.key === undefined) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: "Missing key." })
  if (!parsed.help && command.value && parsed.value === undefined) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: "Missing value." })
  if (parsed.limit !== undefined && parsed.limit > kvDevMaximumListLimit) {
    throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: `--limit must be at most ${kvDevMaximumListLimit}.` })
  }
  return parsed
}

function validateJSONNumbers(value: unknown): void {
  if (v.is(v.number(), value)) {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: "JSON numbers must be finite and cannot be negative zero." })
    if (Number.isInteger(value) && !Number.isSafeInteger(value)) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: "JSON integers must be within the safe integer range. Use a string for larger integers." })
  }
  if (Array.isArray(value)) value.forEach(validateJSONNumbers)
  else if (v.is(v.record(v.string(), v.unknown()), value)) Object.values(value).forEach(validateJSONNumbers)
}

function normalizedDecimal(source: string): string {
  const negative = source.startsWith("-")
  const [mantissa = "", exponent = "0"] = source.replace(/^-/, "").split(/[eE]/)
  const [whole = "", fraction = ""] = mantissa.split(".")
  const digits = `${whole}${fraction}`.replace(/^0+/, "")
  const significant = digits.replace(/0+$/, "")
  const scale = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - significant.length)
  return `${negative ? "-" : ""}${significant}e${scale}`
}

async function readValueFile(path: string, cwd: string): Promise<string> {
  try {
    return await readFile(resolve(cwd, path), "utf8")
  }
  catch (error) {
    throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: `Could not read the file ${path}: ${error instanceof Error ? error.message : String(error)}` })
  }
}

async function readValue(parsed: ParsedKVArgs, cwd: string): Promise<unknown> {
  const raw = parsed.value!
  const text = raw.startsWith("@") ? await readValueFile(raw.slice(1), cwd) : raw
  if (!parsed.jsonValue) return text
  try {
    const value: unknown = JSON.parse(text, (_key, value: unknown, context?: { source?: string }) => {
      if (value === 0 && context?.source && /[1-9]/.test(context.source.split(/[eE]/, 1)[0]!)) throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: "JSON numbers cannot underflow to zero. Use a string to preserve the supplied value." })
      if (v.is(v.number(), value)) validateJSONNumbers(value)
      if (context?.source && v.is(v.number(), value) && value !== 0
        && normalizedDecimal(context.source) !== normalizedDecimal(JSON.stringify(value))) {
        throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: `${Math.abs(value) <= 2 ** -1022 ? "JSON subnormal numbers" : "JSON numbers"} cannot change magnitude when parsed. Use a string to preserve the supplied value.` })
      }
      return value
    })
    validateJSONNumbers(value)
    return value
  }
  catch (error) {
    throw kvErrorDiagnostics.KV_CLI_USAGE({ problem: `The value is not valid JSON: ${error instanceof Error ? error.message : String(error)}` })
  }
}

function formatValue(result: KVDevGetResult): string | Uint8Array {
  if (result.encoding === "base64" && v.is(v.string(), result.value)) return Uint8Array.from(atob(result.value), character => character.charCodeAt(0))
  if (v.is(v.string(), result.value)) return result.value
  return `${JSON.stringify(result.value, null, 2)}\n`
}

type KVCommandResult =
  | { operation: "list", value: KVDevListResult }
  | { operation: "get", value: KVDevGetResult }
  | { operation: "has", value: KVDevHasResult }
  | { operation: "set", value: KVDevSetResult }
  | { operation: "delete", value: KVDevDeleteResult }

const codedError = v.object({ code: v.string(), fix: v.optional(v.string()) })

const targetFields = { key: v.string(), store: v.string() }
const positiveNumber = v.pipe(v.number(), v.finite(), v.gtValue(0))
const resultSchemas = {
  list: v.object({ cursor: v.optional(v.string()), driver: v.optional(v.picklist(["cloudflare", "database", "deno-kv", "fs-lite", "redis", "upstash"] satisfies KVDriver[])), keys: v.array(v.string()), limit: v.pipe(positiveNumber, v.integer()), prefix: v.string(), store: v.string(), stores: v.array(v.string()) }),
  get: v.pipe(v.object({ ...targetFields, encoding: v.optional(v.literal("base64")), expiresAt: v.optional(v.nullable(v.string())), found: v.boolean(), type: v.optional(v.string()), value: v.optional(v.unknown()) }), v.check(result => !result.found || (result.type !== undefined && result.value !== undefined), "found KV values require type and value"), v.check(result => result.encoding !== "base64" || v.is(v.pipe(v.string(), v.regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)), result.value))),
  has: v.object({ ...targetFields, exists: v.boolean() }),
  set: v.object({ ...targetFields, created: v.boolean(), notice: v.optional(v.string()), ttl: v.optional(positiveNumber), type: v.string() }),
  delete: v.object({ ...targetFields, deleted: v.boolean() }),
}

function parseResult(operation: KVDevOperation, result: unknown): KVCommandResult | undefined {
  switch (operation) {
    case "list": { const parsed = v.safeParse(resultSchemas.list, result); return parsed.success ? { operation, value: parsed.output } : undefined }
    case "get": { const parsed = v.safeParse(resultSchemas.get, result); return parsed.success ? { operation, value: parsed.output } : undefined }
    case "has": { const parsed = v.safeParse(resultSchemas.has, result); return parsed.success ? { operation, value: parsed.output } : undefined }
    case "set": { const parsed = v.safeParse(resultSchemas.set, result); return parsed.success ? { operation, value: parsed.output } : undefined }
    case "delete": { const parsed = v.safeParse(resultSchemas.delete, result); return parsed.success ? { operation, value: parsed.output } : undefined }
  }
}

function writeResult(result: KVCommandResult, context: KVCliContext): number {
  switch (result.operation) {
    case "list": {
      const page = result.value
      if (page.keys.some(key => /[\r\n\u2028\u2029]/.test(key))) return writeCliFailure(false, context, { message: "The KV list contains line-breaking keys. Use --json to preserve the complete keys." })
      if (page.keys.length === 0 && page.cursor) context.stderr.write("No keys on this page.\n")
      else if (page.keys.length === 0) context.stderr.write(`No keys${page.prefix ? ` with prefix ${page.prefix}` : ""} in store ${page.store}.\n`)
      else context.stdout.write(`${page.keys.join("\n")}\n`)
      if (page.driver) context.stderr.write(`Store ${page.store} uses the ${page.driver} driver in this server process.\n`)
      if (page.cursor) context.stderr.write(`More keys exist. Next page: --cursor ${page.cursor}\n`)
      return 0
    }
    case "get": {
      const value = result.value
      if (!value.found) {
        context.stderr.write(`Key ${value.key} was not found in store ${value.store}.\n`)
        return 1
      }
      if (value.expiresAt !== undefined) context.stderr.write(value.expiresAt === null ? "Does not expire.\n" : `Expires at ${value.expiresAt}.\n`)
      context.stdout.write(formatValue(value))
      return 0
    }
    case "has": {
      const value = result.value
      context.stdout.write(`Key ${value.key} ${value.exists ? "exists" : "does not exist"} in store ${value.store}.\n`)
      return value.exists ? 0 : 1
    }
    case "set": {
      const value = result.value
      context.stdout.write([
        `${value.created ? "Created" : "Updated"} key ${value.key} in store ${value.store} (${value.type}${value.ttl ? `, TTL ${value.ttl} s` : ""}).`,
        ...(value.notice ? [value.notice] : []),
        "",
      ].join("\n"))
      return 0
    }
    case "delete": {
      const value = result.value
      context.stdout.write(value.deleted
        ? `Deleted key ${value.key} from store ${value.store}.\n`
        : `Key ${value.key} was not found in store ${value.store}. Deletion completed.\n`)
      return 0
    }
  }
}

function exitCode(operation: KVDevOperation, result: Record<string, unknown>): number {
  if (operation === "get") return result.found === true ? 0 : 1
  if (operation === "has") return result.exists === true ? 0 : 1
  return 0
}

async function runKVCommand(command: KVCommand, args: string[], context: KVCliContext, options: KVCliOptions): Promise<number> {
  let parsed: ParsedKVArgs
  let value: unknown
  try {
    parsed = parseArgs(command, args)
    if (command.value && !parsed.help) value = await readValue(parsed, context.cwd)
  }
  catch (error) {
    const terminator = args.indexOf("--")
    if (args.slice(0, terminator < 0 ? args.length : terminator).includes("--json")) {
      const coded = v.safeParse(codedError, error)
      return writeCliFailure(true, context, { ...(coded.success ? coded.output : {}), message: error instanceof Error ? error.message : String(error) })
    }
    context.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    writeUsage(command, context.stderr)
    return 1
  }
  if (parsed.help) {
    writeUsage(command, context.stdout)
    return 0
  }
  if (command.name === "delete" && !parsed.yes) {
    const question = `Delete key ${parsed.key} from KV store ${parsed.store ?? "default"} at ${parsed.url ?? context.rootDir}? [y/N] `
    const confirmed = options.confirm ? await options.confirm(question) : (process.stdin.isTTY && process.stderr.isTTY) ? await askOnTerminal(question) : false
    if (!confirmed) return writeCliFailure(parsed.json, context, { code: "KV_NOT_CONFIRMED", fix: "Run it again with --yes.", message: "kv delete deletes a key and was not confirmed." })
  }
  const input: Record<string, unknown> = {}
  if (parsed.cursor !== undefined) input.cursor = parsed.cursor
  if (parsed.key !== undefined) input.key = parsed.key
  if (parsed.limit !== undefined) input.limit = parsed.limit
  if (parsed.prefix !== undefined) input.prefix = parsed.prefix
  if (parsed.store !== undefined) input.store = parsed.store
  if (parsed.ttl !== undefined) input.ttl = parsed.ttl
  if (command.value) input.value = value
  const called = await callOperationFromCli({
    ...(command.name === "delete" ? { confirmed: true } : {}),
    consoleRoute: context.consoleRoute,
    env: context.env,
    fetch: context.fetch ?? options.fetch ?? globalThis.fetch,
    rootDir: context.rootDir,
    ...(parsed.timeout ? { timeout: parsed.timeout } : {}),
    ...(parsed.url ? { url: parsed.url } : {}),
  }, `kv.${command.name}`, input)
  if (!called.ok) return writeCliFailure(parsed.json, context, { code: called.code, message: called.message, ...(called.fix ? { fix: called.fix } : {}) })
  const result = called.value
  if (!isRecord(result)) return writeCliFailure(parsed.json, context, { message: "The kv operation answered with an invalid result." })
  const commandResult = parseResult(command.name, result)
  if (!commandResult) return writeCliFailure(parsed.json, context, { message: "The kv operation answered with an invalid result shape." })
  if (!parsed.json) return writeResult(commandResult, context)
  context.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  return exitCode(command.name, result)
}

/**
 * Runs one `vitehub kv` command against a running Vite + Nitro Development Server.
 * `args[0]` is the command name, for example `list` or `set`.
 */
export async function runKVCli(args: string[], context: KVCliContext, options: KVCliOptions = {}): Promise<number> {
  const [name, ...rest] = args
  const command = kvCommands.find(entry => entry.name === name)
  if (!command) {
    context.stderr.write(`${name ? `Unknown kv command: ${name}\n` : ""}Commands: ${kvCommands.map(entry => entry.name).join(", ")}\n`)
    return 1
  }
  return await runKVCommand(command, rest, context, options)
}

const kvSeedDir = "server/seed/kv"

async function runKVSeed(seed: ViteHubCliSeedOptions, context: ViteHubCliContext, options: KVCliOptions): Promise<number | undefined> {
  const dir = resolve(options.projectRoot?.() ?? context.rootDir, kvSeedDir)
  const files = await listSeedFiles(dir)
  if (!files?.length) return undefined
  if (seed.remote && !seed.url) {
    context.stderr.write("[vitehub] The KV seed with --remote writes the deployed app. Pass --url <url>, or set `vitehub({ publicUrl })`.\n")
    return 1
  }
  const keys = new Map<string, string>()
  for (const file of files) {
    const key = file.slice(0, file.length - extname(file).length)
    const other = keys.get(key)
    if (other) {
      context.stderr.write(`[vitehub] ${kvSeedDir}/${other} and ${kvSeedDir}/${file} are both the KV key ${key}. Keep one of them.\n`)
      return 1
    }
    keys.set(key, file)
  }
  for (const [key, file] of keys) {
    const path = relative(context.cwd, join(dir, file)) || join(dir, file)
    const flags = [...extname(file) === ".json" ? ["--json-value"] : [], ...seed.url ? ["--url", seed.url] : [], ...seed.timeout ? ["--timeout", String(seed.timeout)] : []]
    const code = await runKVCommand(setCommand, [...flags, "--", key, `@${path}`], context, options)
    if (code !== 0) return code
  }
  return 0
}

export function createKVCliContributor(options: KVCliOptions = {}): ViteHubCliContributor {
  return {
    namespaces: [{
      description: "Read and write keys of the KV stores in a running Vite + Nitro Development Server.",
      features: kvCommands.map(command => ({
        description: command.description,
        name: command.name,
        run: async (args: string[], context: ViteHubCliContext) => await runKVCommand(command, args, context, options),
        usage: commandUsage(command),
      })),
      name: "kv",
    }],
    seeds: [{ files: `${kvSeedDir}/<key>.json`, name: "kv", run: async (seed, context) => await runKVSeed(seed, context, options) } satisfies ViteHubCliSeed],
  }
}

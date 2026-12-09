import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import * as v from "valibot"

import { askOnTerminal, readViteHubDevTargetOption, writeCliFailure } from "@vite-hub/internal/cli"
import { redactInspectionText } from "@vite-hub/internal/inspect"
import { callOperationFromCli, table } from "@vite-hub/internal/operations"

import { rateLimitErrorDiagnostics } from "./error-diagnostics.ts"
import { parseRateLimitWindow } from "./policy.ts"

import type { ViteHubCliContext, ViteHubCliContributor, ViteHubCliFailure, ViteHubCliStreams } from "@vite-hub/internal/cli"
import type { RateLimitPeekInspection, RateLimitResetInspection } from "./counters.ts"
import type { Duration } from "@vite-hub/runtime"

export type RateLimitCliContext = Pick<ViteHubCliContext, "consoleRoute" | "cwd" | "env" | "fetch" | "rootDir"> & ViteHubCliStreams

export interface RateLimitCliOptions {
  /** Asks whether `reset` may delete a counter. Defaults to a prompt on a terminal, and refuses without one. */
  confirm?: (question: string) => boolean | Promise<boolean>
  fetch?: typeof fetch
}

interface RateLimitCommand {
  description: string
  name: "peek" | "reset"
}

interface ParsedRateLimitArgs {
  help: boolean
  yes: boolean
  json: boolean
  key?: string
  name?: string
  timeout?: number
  url?: string
}

const rateLimitDevTargetErrors = {
  invalidInlineTimeout: (message: string) => rateLimitErrorDiagnostics.RATE_LIMIT_R0041({ message }),
  invalidTimeout: (message: string) => rateLimitErrorDiagnostics.RATE_LIMIT_R0041({ message }),
  missingValue: (message: string) => rateLimitErrorDiagnostics.RATE_LIMIT_R0040({ message }),
  unknownOption: (message: string) => rateLimitErrorDiagnostics.RATE_LIMIT_R0040({ message }),
}

const rateLimitCommands: readonly RateLimitCommand[] = [
  { description: "Show the counter of one key without consuming a token.", name: "peek" },
  { description: "Delete the counter of one key, where the provider supports it.", name: "reset" },
]

function commandUsage(command: RateLimitCommand): string {
  return `vitehub rate-limit ${command.name} <id> <key> [--json]${command.name === "reset" ? " [--yes]" : ""} [--url <url>]`
}

function writeUsage(command: RateLimitCommand, stream: ViteHubCliStreams["stdout"]): void {
  stream.write([
    `Usage: ${commandUsage(command)}`,
    "",
    command.description,
    "The command runs the rate-limit operation of the app: on the dev server of this project, or on a deployed app with --url.",
    "`<id>` is the stable ID of a `requireRateLimit()` or `checkRateLimit()` call. `<key>` is the limited key, for example a client IP or user ID.",
    "",
    "Use -- before a key that starts with a dash.",
    "",
    "Options:",
    ...(command.name === "reset" ? ["  --yes, -y         Reset without asking. Without it, the command asks on a terminal and refuses elsewhere."] : []),
    "  --json            Print JSON.",
    "  --url <url>       Deployed app URL. Set VITEHUB_CONSOLE_PRIVATE_KEY_<NAME> to sign the calls. Defaults to the dev server of this project.",
    "  --timeout <ms>    Request timeout.",
    "  -h, --help        Show this help.",
    "",
  ].join("\n"))
}

function parseArgs(args: readonly string[]): ParsedRateLimitArgs {
  const parsed: ParsedRateLimitArgs = { help: false, json: false, yes: false }
  let positionalOnly = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (!positionalOnly && arg === "--") { positionalOnly = true; continue }
    if (!positionalOnly && (arg === "-h" || arg === "--help")) {
      parsed.help = true
      continue
    }
    if (!positionalOnly && (arg === "--yes" || arg === "-y")) {
      parsed.yes = true
      continue
    }
    if (!positionalOnly && arg === "--json") {
      parsed.json = true
      continue
    }
    const targetOption = positionalOnly ? undefined : readViteHubDevTargetOption(args, index, parsed, rateLimitDevTargetErrors)
    if (targetOption !== undefined) {
      index += targetOption
      continue
    }
    if (!positionalOnly && arg.startsWith("-")) throw rateLimitErrorDiagnostics.RATE_LIMIT_R0040({ message: `Unknown option: ${arg}.` })
    if (parsed.name === undefined) {
      parsed.name = arg
      continue
    }
    if (parsed.key === undefined) {
      parsed.key = arg
      continue
    }
    throw rateLimitErrorDiagnostics.RATE_LIMIT_R0040({ message: `Unexpected argument: ${arg}.` })
  }
  if (!parsed.help && !parsed.name) throw rateLimitErrorDiagnostics.RATE_LIMIT_R0040({ message: "Missing Rate Limit ID." })
  if (!parsed.help && !parsed.key) throw rateLimitErrorDiagnostics.RATE_LIMIT_R0040({ message: "Missing Rate Limit key." })
  return parsed
}

function scopeNotice(scope: string): string {
  return scope === "process"
    ? "Scope: process. The counter exists only in this server process."
    : `Scope: ${scope}.`
}

function formatPeek(result: RateLimitPeekInspection): string {
  const header = `Rate Limit ${result.name}, key ${result.key}\nDriver: ${result.driver}\n`
  if (result.status !== "known") return `${header}${result.status === "unused" ? "No counter" : "Counter unknown"}: ${result.reason}\n`
  return `${header}${scopeNotice(result.scope)}\n${table([
    ["LIMIT", "WINDOW", "USED", "REMAINING", "RESETS AT"],
    ...result.counters.map(counter => [
      String(counter.limit),
      counter.window,
      String(counter.used),
      String(counter.remaining),
      counter.resetAt === undefined ? "-" : counter.resetAt.toISOString(),
    ]),
  ])}\n`
}

function formatReset(result: RateLimitResetInspection): string {
  if (result.status !== "reset") return `Rate Limit ${result.name}, key ${result.key}\nDriver: ${result.driver}\nNot reset: ${result.reason}\n`
  return `Reset Rate Limit ${result.name} for key ${result.key}.\nDriver: ${result.driver}\n${scopeNotice(result.scope)}\n`
}

const windowSchema = v.custom<Duration>((value) => {
  if (typeof value !== "string") return false
  try {
    parseRateLimitWindow(value as Duration)
    return true
  }
  catch {
    return false
  }
})
const finiteNumber = v.pipe(v.number(), v.finite())
const targetFields = { key: v.string(), name: v.string(), driver: v.picklist(["memory", "kv", "cloudflare-binding", "durable-object"]) }
const scopeSchema = v.picklist(["global", "location", "process"])
const counterFields = {
  limit: finiteNumber, remaining: finiteNumber, resetAt: v.optional(v.pipe(v.string(), v.isoTimestamp(), v.transform(value => new Date(value)))),
  used: finiteNumber, window: windowSchema, windowMs: finiteNumber,
}
const counterSchema = v.object({
  ...counterFields,
  resetAt: v.optional(v.union([
    counterFields.resetAt.wrapped,
    v.pipe(v.string(), v.check(value => new Date(value).toJSON() === value), v.transform(value => new Date(value))),
  ])),
})
const unavailableSchema = v.object({ ...targetFields, reason: v.string(), status: v.literal("unavailable") })
const unsupportedSchema = v.object({ ...targetFields, reason: v.string(), status: v.literal("unsupported") })
const peekSchema = v.variant("status", [
  v.object({ ...targetFields, counters: v.array(counterSchema), scope: scopeSchema, status: v.literal("known") }),
  v.object({ ...targetFields, reason: v.string(), status: v.literal("unused") }),
  unavailableSchema, unsupportedSchema,
])
const resetSchema = v.variant("status", [v.object({ ...targetFields, scope: scopeSchema, status: v.literal("reset") }), unavailableSchema, unsupportedSchema])
const manifestSchema = v.object({ rateLimits: v.array(v.object({ name: v.string() })) })

function readDeclaredRateLimitIds(rootDir: string): string[] | undefined {
  let source: string
  try {
    source = readFileSync(resolve(rootDir, ".vitehub/rate-limit/manifest.json"), "utf8")
  }
  catch {
    return undefined
  }
  let value: unknown
  try {
    value = JSON.parse(source)
  }
  catch {
    return undefined
  }
  const parsed = v.safeParse(manifestSchema, value)
  return parsed.success ? parsed.output.rateLimits.map(entry => entry.name) : undefined
}

function undeclaredNotice(name: string, declared: string[]): string {
  return declared.length === 0
    ? `Rate Limit ${name} is unknown: this app declares no Rate Limit.\n`
    : `Rate Limit ${name} is unknown: no \`requireRateLimit()\` or \`checkRateLimit()\` call uses this ID. Declared IDs: ${declared.join(", ")}.\n`
}

type RateLimitCliResult = { operation: "peek", value: RateLimitPeekInspection } | { operation: "reset", value: RateLimitResetInspection }

function parseInspection(operation: RateLimitCommand["name"], value: unknown): RateLimitCliResult | undefined {
  if (operation === "peek") {
    const parsed = v.safeParse(peekSchema, value)
    return parsed.success ? { operation, value: parsed.output } : undefined
  }
  const parsed = v.safeParse(resetSchema, value)
  return parsed.success ? { operation, value: parsed.output } : undefined
}

function writeFailure(parsed: Pick<ParsedRateLimitArgs, "json">, context: RateLimitCliContext, failure: ViteHubCliFailure): number {
  return writeCliFailure(parsed.json, context, { ...failure, message: redactInspectionText(failure.message) })
}

async function runRateLimitCommand(
  command: RateLimitCommand,
  args: string[],
  context: RateLimitCliContext,
  options: RateLimitCliOptions,
  manifestRoot = context.rootDir,
): Promise<number> {
  let parsed: ParsedRateLimitArgs
  try {
    parsed = parseArgs(args)
  }
  catch (error) {
    const terminator = args.indexOf("--")
    if (args.slice(0, terminator < 0 ? args.length : terminator).includes("--json")) return writeFailure({ json: true }, context, { message: error instanceof Error ? error.message : String(error) })
    writeFailure({ json: false }, context, { message: error instanceof Error ? error.message : String(error) })
    writeUsage(command, context.stderr)
    return 1
  }
  if (parsed.help) {
    writeUsage(command, context.stdout)
    return 0
  }
  if (command.name === "reset" && !parsed.yes) {
    const question = `Reset the Rate Limit ${parsed.name} for key ${redactInspectionText(parsed.key!)}? The next request starts a new window. [y/N] `
    const confirmed = options.confirm ? await options.confirm(question) : (process.stdin.isTTY && process.stderr.isTTY) ? await askOnTerminal(question) : false
    if (!confirmed) {
      return writeFailure(parsed, context, { code: "RATE_LIMIT_NOT_CONFIRMED", fix: "Run it again with --yes.", message: "rate-limit reset deletes a counter and was not confirmed." })
    }
  }
  const called = await callOperationFromCli({
    ...(command.name === "reset" ? { confirmed: true } : {}),
    consoleRoute: context.consoleRoute,
    env: context.env,
    fetch: context.fetch ?? options.fetch ?? globalThis.fetch,
    rootDir: context.rootDir,
    ...(parsed.timeout ? { timeout: parsed.timeout } : {}),
    ...(parsed.url ? { url: parsed.url } : {}),
  }, `rate-limit.${command.name}`, { key: parsed.key!, name: parsed.name! })
  if (!called.ok) return writeFailure(parsed, context, { code: called.code, message: called.message, ...(called.fix ? { fix: called.fix } : {}) })
  const result = parseInspection(command.name, called.value)
  if (!result) return writeFailure(parsed, context, { message: "The rate-limit operation answered with an invalid result." })
  const declared = !parsed.url && result.value.status === "unused" ? readDeclaredRateLimitIds(manifestRoot) : undefined
  if (declared && !declared.includes(result.value.name)) {
    return writeFailure(parsed, context, { code: "RATE_LIMIT_UNKNOWN_ID", fix: "Pass the ID of a `requireRateLimit()` or `checkRateLimit()` call. `vitehub inspect definitions --kind rate-limit` lists them.", message: undeclaredNotice(redactInspectionText(result.value.name), declared).trimEnd() })
  }
  const output = result.operation === "peek" ? formatPeek(result.value) : formatReset(result.value)
  context.stdout.write(parsed.json ? `${JSON.stringify(result.value, null, 2)}\n` : output)
  return result.value.status === "unsupported" || result.value.status === "unavailable" ? 1 : 0
}

/**
 * Runs one `vitehub rate-limit` command through the `rate-limit.*` operations, on the dev server of this project or on a
 * deployed app with `--url`.
 * `args[0]` is the command name, `peek` or `reset`.
 */
export async function runRateLimitCli(args: string[], context: RateLimitCliContext, options: RateLimitCliOptions = {}): Promise<number> {
  const [name, ...rest] = args
  const command = rateLimitCommands.find(entry => entry.name === name)
  if (!command) {
    context.stderr.write(`${name ? `Unknown rate-limit command: ${redactInspectionText(name)}\n` : ""}Commands: ${rateLimitCommands.map(entry => entry.name).join(", ")}\n`)
    return 1
  }
  return await runRateLimitCommand(command, rest, context, options)
}

export function createRateLimitCliContributor(options: RateLimitCliOptions = {}, manifestRoot?: string): ViteHubCliContributor {
  return {
    namespaces: [{
      description: "Read and reset Rate Limit counters in the running app.",
      features: rateLimitCommands.map(command => ({
        description: command.description,
        name: command.name,
        run: async (args: string[], context: ViteHubCliContext) => await runRateLimitCommand(command, args, context, options, manifestRoot),
        usage: commandUsage(command),
      })),
      name: "rate-limit",
    }],
  }
}

/**
 * `vitehub agent traces <list|get|spans|import>`: reads runs through the `traces.*` operations, and sends the lines of
 * an OTLP/JSON file to `traces.import`. It runs on the dev server of the project, or on a deployed app with `--url`.
 */
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import * as v from "valibot"

import { hasCliJsonFlag, readCliCommandArgs, readCliOptionValue, writeCliFailure } from "@vite-hub/internal/cli"
import { callOperationFromCli, table } from "@vite-hub/internal/operations"

import { agentDiagnostics } from "../agent-diagnostics.ts"

import type { ViteHubCliContext, ViteHubCliStreams } from "@vite-hub/internal/cli"

export type AgentTracesCliContext = Pick<ViteHubCliContext, "consoleRoute" | "cwd" | "env" | "fetch" | "rootDir"> & ViteHubCliStreams

type Command = "get" | "import" | "list" | "spans"

const commands: Command[] = ["get", "import", "list", "spans"]

interface ParsedArgs {
  agent?: string
  content: boolean
  cursor?: string
  help: boolean
  json: boolean
  kind?: string
  limit?: number
  origin?: string
  positional?: string
  session?: string
  status?: string
  timeout?: number
  url?: string
}

const usages: Record<Command, string> = {
  get: "vitehub agent traces get <id> [--content] [--url <url>] [--json]",
  import: "vitehub agent traces import <file.jsonl> [--url <url>] [--json]",
  list: "vitehub agent traces list [--agent <name>] [--session <id>] [--origin native|otlp] [--status <status>] [--limit <n>] [--cursor <cursor>] [--url <url>] [--json]",
  spans: "vitehub agent traces spans <id> [--kind agent|approval|chat|other|tool] [--limit <n>] [--cursor <cursor>] [--content] [--url <url>] [--json]",
}

const errors = {
  invalidInlineTimeout: (message: string) => agentDiagnostics.AGENT_R0503({ message }),
  invalidTimeout: (message: string) => agentDiagnostics.AGENT_R0503({ message }),
  missingValue: (message: string) => agentDiagnostics.AGENT_R0502({ message }),
  unknownOption: (message: string) => agentDiagnostics.AGENT_R0504({ message }),
}

const textOptions = ["agent", "cursor", "kind", "origin", "session", "status"] as const

function parseArgs(args: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { content: false, help: false, json: false }
  readCliCommandArgs(args, parsed, errors, (arg, index) => {
    if (arg === "--content") {
      parsed.content = true
      return 0
    }
    for (const name of textOptions) {
      const read = readCliOptionValue(args, index, name, message => agentDiagnostics.AGENT_R0502({ message }))
      if (!read) continue
      parsed[name] = read.value
      return read.consumed
    }
    const limit = readCliOptionValue(args, index, "limit", message => agentDiagnostics.AGENT_R0502({ message }))
    if (!limit) return undefined
    const value = Number(limit.value)
    if (!Number.isInteger(value) || value < 1) throw agentDiagnostics.AGENT_R0504({ message: "--limit needs a whole number from 1." })
    parsed.limit = value
    return limit.consumed
  }, (arg) => {
    if (parsed.positional !== undefined) throw agentDiagnostics.AGENT_R0504({ message: `Unexpected argument: ${arg}.` })
    parsed.positional = arg
  })
  return parsed
}

const summarySchema = v.object({ durationMs: v.optional(v.number()), errors: v.number(), line: v.string(), modelCalls: v.number(), tokens: v.number(), toolCalls: v.number() })
const traceSchema = v.object({
  agent: v.optional(v.string()),
  id: v.string(),
  origin: v.picklist(["native", "otlp"]),
  session: v.optional(v.string()),
  startedAt: v.string(),
  status: v.string(),
  summary: summarySchema,
  truncated: v.optional(v.literal(true)),
})
const contentSchema = v.record(v.string(), v.unknown())
const spanSchema = v.object({
  content: v.optional(contentSchema),
  durationMs: v.optional(v.number()),
  id: v.string(),
  inputTokens: v.optional(v.number()),
  kind: v.string(),
  model: v.optional(v.string()),
  name: v.string(),
  outputTokens: v.optional(v.number()),
  parentId: v.optional(v.string()),
  startedAt: v.string(),
  status: v.string(),
  tool: v.optional(v.string()),
})
const schemas = {
  get: v.object({ content: v.optional(contentSchema), trace: traceSchema }),
  import: v.object({ acceptedSpans: v.number(), addedRuns: v.number(), addedSpans: v.number(), rejectedSpans: v.number(), runIds: v.array(v.string()) }),
  list: v.object({ cursor: v.optional(v.string()), traces: v.array(traceSchema) }),
  spans: v.object({ cursor: v.optional(v.string()), spans: v.array(spanSchema) }),
}

type Trace = v.InferOutput<typeof traceSchema>

function nextPage(cursor: string | undefined): string {
  return cursor ? `\nMore runs: pass --cursor ${cursor}\n` : ""
}

function formatList(output: v.InferOutput<typeof schemas.list>): string {
  if (!output.traces.length) return output.cursor ? `No runs match on this page.\n${nextPage(output.cursor)}` : "No runs match.\n"
  return `${table([["ID", "ORIGIN", "STATUS", "SUMMARY"], ...output.traces.map(trace => [trace.id, trace.origin, trace.status, trace.summary.line])])}\n${nextPage(output.cursor)}`
}

function formatTrace(trace: Trace, content: Record<string, unknown> | undefined): string {
  const lines = [trace.summary.line, `id: ${trace.id}`, `origin: ${trace.origin}`, `status: ${trace.status}`, `started: ${trace.startedAt}`]
  if (trace.session) lines.push(`session: ${trace.session}`)
  if (trace.truncated) lines.push("The journal dropped some observations of this run, so the counts can be low.")
  if (content) lines.push(JSON.stringify(content, null, 2))
  return `${lines.join("\n")}\n`
}

function formatSpans(output: v.InferOutput<typeof schemas.spans>): string {
  if (!output.spans.length) return "This run has no spans.\n"
  const showContent = output.spans.some(span => span.content && Object.keys(span.content).length)
  const rows = output.spans.map(span => [
    span.kind,
    span.tool ?? span.model ?? span.name,
    span.status,
    span.durationMs === undefined ? "-" : `${span.durationMs}ms`,
    span.inputTokens === undefined && span.outputTokens === undefined ? "-" : String((span.inputTokens ?? 0) + (span.outputTokens ?? 0)),
    ...(showContent ? [JSON.stringify(span.content ?? {})] : []),
  ])
  return `${table([["KIND", "NAME", "STATUS", "DURATION", "TOKENS", ...(showContent ? ["CONTENT"] : [])], ...rows])}\n${output.cursor ? `\nMore spans: pass --cursor ${output.cursor}\n` : ""}`
}

function compact(input: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined))
}

function inputOf(command: Exclude<Command, "import">, parsed: ParsedArgs): Record<string, unknown> {
  if (command === "list") return compact({ agent: parsed.agent, cursor: parsed.cursor, limit: parsed.limit, origin: parsed.origin, session: parsed.session, status: parsed.status })
  if (command === "get") return compact({ content: parsed.content || undefined, id: parsed.positional })
  return compact({ content: parsed.content || undefined, cursor: parsed.cursor, id: parsed.positional, kind: parsed.kind, limit: parsed.limit })
}

function view(command: Exclude<Command, "import">, value: unknown, content: boolean): { text: string, value: unknown } | undefined {
  if (command === "list") {
    const output = v.safeParse(schemas.list, value)
    return output.success ? { text: formatList(output.output), value: output.output } : undefined
  }
  if (command === "get") {
    const output = v.safeParse(schemas.get, value)
    if (output.success && !content) delete output.output.content
    return output.success ? { text: formatTrace(output.output.trace, output.output.content), value: output.output } : undefined
  }
  const output = v.safeParse(schemas.spans, value)
  if (output.success && !content) {
    for (const span of output.output.spans) delete span.content
  }
  return output.success ? { text: formatSpans(output.output), value: output.output } : undefined
}

function failed(parsed: ParsedArgs, context: AgentTracesCliContext, failure: { code: string, fix?: string, why: string }): number {
  return writeCliFailure(parsed.json, context, { code: failure.code, message: failure.why, ...(failure.fix ? { fix: failure.fix } : {}) })
}

async function readPayloads(path: string): Promise<Array<Record<string, unknown>>> {
  const lines = (await readFile(path, "utf8")).split("\n").filter(line => line.trim())
  return lines.map((line, index) => v.parse(contentSchema, JSON.parse(line), { message: `Line ${index + 1} is not a JSON object.` }))
}

async function runCommand(command: Command, args: string[], context: AgentTracesCliContext): Promise<number> {
  let parsed: ParsedArgs
  try {
    parsed = parseArgs(args)
  }
  catch (error) {
    return writeCliFailure(hasCliJsonFlag(args), context, { message: error instanceof Error ? error.message : String(error), fix: `Usage: ${usages[command]}` })
  }
  if (parsed.help) {
    context.stdout.write(`${usages[command]}\n`)
    return 0
  }
  if (command !== "list" && !parsed.positional) return writeCliFailure(parsed.json, context, { message: command === "import" ? "Pass the JSONL file to import." : "Pass the id of a run.", fix: `Usage: ${usages[command]}` })
  const call = {
    consoleRoute: context.consoleRoute,
    env: context.env,
    ...(context.fetch ? { fetch: context.fetch } : {}),
    rootDir: context.rootDir,
    ...(parsed.timeout ? { timeout: parsed.timeout } : {}),
    ...(parsed.url ? { url: parsed.url } : {}),
  }
  if (command === "import") return await runImport(parsed, call, context)
  const called = await callOperationFromCli(call, `traces.${command}`, inputOf(command, parsed))
  if (!called.ok) return failed(parsed, context, called.failure)
  const shown = view(command, called.output, parsed.content)
  if (!shown) return writeCliFailure(parsed.json, context, { message: `The traces.${command} operation answered with an invalid result.` })
  context.stdout.write(parsed.json ? `${JSON.stringify(shown.value, null, 2)}\n` : shown.text)
  return 0
}

async function runImport(parsed: ParsedArgs, call: Parameters<typeof callOperationFromCli>[0], context: AgentTracesCliContext): Promise<number> {
  let payloads: Array<Record<string, unknown>>
  try {
    payloads = await readPayloads(resolve(context.cwd, parsed.positional!))
  }
  catch (error) {
    return writeCliFailure(parsed.json, context, { message: `Could not read ${parsed.positional}: ${error instanceof Error ? error.message : String(error)}`, fix: "Pass a file with one OTLP/JSON `resourceSpans` payload per line." })
  }
  const total = { acceptedSpans: 0, addedRuns: 0, addedSpans: 0, rejectedSpans: 0, runIds: new Set<string>() }
  for (const payload of payloads) {
    const called = await callOperationFromCli(call, "traces.import", { payload })
    if (!called.ok) return failed(parsed, context, called.failure)
    const output = v.safeParse(schemas.import, called.output)
    if (!output.success) return writeCliFailure(parsed.json, context, { message: "The traces.import operation answered with an invalid result." })
    total.acceptedSpans += output.output.acceptedSpans
    total.addedRuns += output.output.addedRuns
    total.addedSpans += output.output.addedSpans
    total.rejectedSpans += output.output.rejectedSpans
    for (const id of output.output.runIds) total.runIds.add(id)
  }
  const result = { ...total, runIds: [...total.runIds] }
  context.stdout.write(parsed.json
    ? `${JSON.stringify(result, null, 2)}\n`
    : `Added ${result.addedSpans} spans and ${result.addedRuns} runs${result.rejectedSpans ? ` (${result.rejectedSpans} spans rejected)` : ""}.\n${result.runIds.map(id => `${id}\n`).join("")}`)
  return 0
}

/** Runs `vitehub agent traces`. `args[0]` is the command: `list`, `get`, `spans`, or `import`. */
export async function runAgentTracesCli(args: string[], context: AgentTracesCliContext): Promise<number> {
  const [name, ...rest] = args
  const command = commands.find(candidate => candidate === name)
  if (!command) {
    context.stderr.write(`${name ? `Unknown traces command: ${name}\n` : ""}Commands: ${Object.keys(usages).join(", ")}\n`)
    return 1
  }
  return await runCommand(command, rest, context)
}

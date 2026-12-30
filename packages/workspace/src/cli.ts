import { isPlainObject } from "@vite-hub/internal/object"
import * as v from "valibot"

import {
  discoverViteHubDevServer,
  fetchViteHubDevEndpoint,
  readViteHubDevTargetOption,
  requireViteHubDevServerUrl,
} from "@vite-hub/internal/cli"
import { resolveViteHubProjectRoot } from "@vite-hub/internal/build/vite"
import { formatRuntimeDiagnosticError } from "@vite-hub/runtime"

import {
  readWorkspaceDevToken,
  workspaceDevHeader,
  workspaceDevHeaderValue,
  workspaceDevRoute,
  workspaceDevTokenHeader,
} from "./server.ts"

import type { WorkspaceDevTokenOptions } from "./server.ts"
import { workspaceCheckoutFeatures } from "./checkout-cli.ts"
import { workspaceHooksNamespace } from "./hooks-cli.ts"
import { workspaceErrorDiagnostics } from "./error-diagnostics.ts"

interface WorkspaceCliContext {
  cwd: string
  env: NodeJS.ProcessEnv
  fetch?: typeof fetch
  rootDir: string
  stderr: { write: (chunk: string | Uint8Array) => unknown }
  stdout: { write: (chunk: string | Uint8Array) => unknown }
}

interface WorkspaceCliContributor {
  namespaces: Array<{
    defaultFeature?: string
    description?: string
    features: Array<{
      description?: string
      name: string
      run: (args: string[], context: WorkspaceCliContext) => Promise<number | void> | number | void
      usage?: string
    }>
    name: string
  }>
}

interface ParsedWorkspaceDevArgs {
  args?: string[]
  command?: string
  help: boolean
  paths?: string[]
  timeout?: number
  url: string
  workspace?: string
}

interface WorkspaceDevCliOptions {
  fetch?: typeof fetch
}


interface WorkspaceDevTarget {
  tokenOptions: WorkspaceDevTokenOptions
  url: string
}

interface WorkspaceDevProgressEvent {
  data?: Record<string, unknown>
  durationMs?: number
  error?: string
  id: string
  label: string
  status: "started" | "updating" | "completed" | "failed"
}

interface WorkspaceDevCommandResult {
  exitCode?: unknown
  stderr?: unknown
  stdout?: unknown
}

const workspaceDevEndpoint = {
  header: workspaceDevHeader,
  headerValue: workspaceDevHeaderValue,
  route: workspaceDevRoute,
}

interface WorkspaceDevDiscovery {
  root?: unknown
  workspaceDevTokenServerId?: unknown
  workspaces?: Array<{ name?: unknown }>
}

const workspaceDevTargetErrors = {
  invalidInlineTimeout: (message: string) => workspaceErrorDiagnostics.WORKSPACE_R0006({ message }),
  invalidTimeout: (message: string) => workspaceErrorDiagnostics.WORKSPACE_R0005({ message }),
  missingValue: (message: string) => workspaceErrorDiagnostics.WORKSPACE_R0004({ message }),
  unknownOption: (message: string) => workspaceErrorDiagnostics.WORKSPACE_R0007({ message }),
}

const workspaceCommandFeedbackIntervalMs = 15_000
const workspaceCommandStartedMessage = "[workspace] command started; first run may materialize sources.\n"
const workspaceCommandWaitingMessage = "[workspace] command still running; sources may still be materializing.\n"

function startWorkspaceCommandFeedback(context: WorkspaceCliContext): () => void {
  context.stderr.write(workspaceCommandStartedMessage)
  const timer = setInterval(() => context.stderr.write(workspaceCommandWaitingMessage), workspaceCommandFeedbackIntervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}

function formatDurationMs(durationMs: number): string {
  return durationMs < 1000 ? `${durationMs}ms` : `${(durationMs / 1000).toFixed(1)}s`
}

function workspaceDevDataNumber(event: WorkspaceDevProgressEvent, key: string): number | undefined {
  const value = event.data?.[key]
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function writeWorkspaceDevProgress(context: WorkspaceCliContext, event: WorkspaceDevProgressEvent): void {
  const duration = typeof event.durationMs === "number" ? ` (${formatDurationMs(event.durationMs)})` : ""
  if (event.status === "started") {
    context.stderr.write(`[workspace] ${event.label}...\n`)
    return
  }
  if (event.status === "updating") {
    const directories = workspaceDevDataNumber(event, "directories")
    const entries = workspaceDevDataNumber(event, "entries")
    const files = workspaceDevDataNumber(event, "files")
    const bytes = workspaceDevDataNumber(event, "bytes")
    const listingMs = workspaceDevDataNumber(event, "listingMs")
    const parts = [
      directories === undefined ? undefined : `${directories} ${directories === 1 ? "directory" : "directories"}`,
      entries === undefined ? undefined : `${entries} ${entries === 1 ? "entry" : "entries"}`,
      files === undefined ? undefined : `${files} file${files === 1 ? "" : "s"}`,
      bytes === undefined ? undefined : `${bytes} bytes`,
      listingMs === undefined ? undefined : `${formatDurationMs(listingMs)} listing`,
    ].filter((part): part is string => Boolean(part))
    const detail = parts.length ? `: ${parts.join(", ")}` : ""
    context.stderr.write(`[workspace] ${event.label}${detail}\n`)
    return
  }
  if (event.status === "failed") {
    context.stderr.write(`[workspace] ${event.label} failed${duration}${event.error ? `: ${event.error}` : ""}\n`)
    return
  }
  context.stderr.write(`[workspace] ${event.label} completed${duration}\n`)
}

function isWorkspaceDevStream(response: Response): boolean {
  return response.headers.get("content-type")?.toLowerCase().includes("application/x-ndjson") === true
}

const workspaceDevProgressEventSchema = v.object({
  data: v.optional(v.record(v.string(), v.unknown())),
  durationMs: v.optional(v.number()),
  error: v.optional(v.string()),
  id: v.string(),
  label: v.string(),
  status: v.picklist(["started", "updating", "completed", "failed"]),
})

const workspaceDevCommandResultSchema = v.object({
  exitCode: v.optional(v.unknown()),
  stderr: v.optional(v.unknown()),
  stdout: v.optional(v.unknown()),
})

const workspaceDevStreamLineSchema = v.union([
  v.object({ event: v.optional(workspaceDevProgressEventSchema), type: v.literal("progress") }),
  v.object({ result: v.optional(workspaceDevCommandResultSchema), type: v.literal("result") }),
  v.object({ error: v.optional(v.string()), type: v.literal("error") }),
])

function handleWorkspaceDevStreamLine(line: string, context: WorkspaceCliContext): WorkspaceDevCommandResult | undefined {
  const raw: unknown = JSON.parse(line)
  const parsed = v.safeParse(workspaceDevStreamLineSchema, raw)
  if (!parsed.success) return
  if (parsed.output.type === "progress" && parsed.output.event) {
    writeWorkspaceDevProgress(context, parsed.output.event)
    return
  }
  if (parsed.output.type === "error") {
    context.stderr.write(`${parsed.output.error || "Workspace Dev command failed."}\n`)
    return { exitCode: 1, stderr: "", stdout: "" }
  }
  if (parsed.output.type === "result") return parsed.output.result || {}
}

async function readWorkspaceDevStream(response: Response, context: WorkspaceCliContext): Promise<WorkspaceDevCommandResult> {
  const reader = response.body?.getReader()
  if (!reader) return {}
  const decoder = new TextDecoder()
  let buffer = ""
  let result: WorkspaceDevCommandResult | undefined
  for (;;) {
    const { done, value } = await reader.read()
    const chunk = decoder.decode(value, { stream: !done })
    let start = 0
    for (let newline = chunk.indexOf("\n"); newline >= 0; newline = chunk.indexOf("\n", start)) {
      const line = (buffer + chunk.slice(start, newline)).trim()
      buffer = ""
      start = newline + 1
      if (line) result = handleWorkspaceDevStreamLine(line, context) ?? result
    }
    buffer += chunk.slice(start)
    if (done) break
  }
  const line = buffer.trim()
  if (line) result = handleWorkspaceDevStreamLine(line, context) ?? result
  return result || {}
}

function writeWorkspaceDevUsage(context: WorkspaceCliContext): void {
  context.stdout.write([
    "Usage: vitehub workspace dev <workspace> [exec <command...>] [--url <url>] [--timeout <ms>]",
    "",
    "Run Workspace commands through a running Vite Development Server.",
    "Omit exec to open the interactive command loop.",
    "",
    "Options:",
    "  --url <url>       App URL, such as http://localhost:3000. Defaults to the dev server of this project.",
    "  --timeout <ms>    Workspace command timeout.",
    "  --path <path>     Workspace path to materialize for command sessions. Repeatable.",
    "  -h, --help        Show this help.",
    "",
  ].join("\n"))
}

function readOptionValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1]
  if (!value || value.startsWith("-")) throw workspaceErrorDiagnostics.WORKSPACE_R0004({ message: `Missing value for ${flag}.` })
  return value
}

function parseWorkspaceDevArgs(args: string[], env: NodeJS.ProcessEnv, rootDir: string): ParsedWorkspaceDevArgs {
  const parsed: Omit<ParsedWorkspaceDevArgs, "url"> & { url?: string } = { help: false }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (arg === "-h" || arg === "--help") {
      parsed.help = true
      continue
    }
    const targetOption = readViteHubDevTargetOption(args, index, parsed, workspaceDevTargetErrors)
    if (targetOption !== undefined) {
      index += targetOption
      continue
    }
    if (arg === "--path") {
      parsed.paths ??= []
      parsed.paths.push(readOptionValue(args, index, arg))
      index += 1
      continue
    }
    if (arg.startsWith("--path=")) {
      parsed.paths ??= []
      parsed.paths.push(arg.slice("--path=".length))
      continue
    }
    if (arg.startsWith("-") && !parsed.workspace) throw workspaceErrorDiagnostics.WORKSPACE_R0007({ message: `Unknown option: ${arg}.` })
    if (!parsed.workspace) {
      parsed.workspace = arg
      continue
    }
    if (arg === "exec") {
      const [command, ...commandArgs] = args.slice(index + 1)
      if (!command?.trim()) throw workspaceErrorDiagnostics.WORKSPACE_R0008({ message: "workspace dev exec requires a command." })
      parsed.command = command
      if (commandArgs.length) parsed.args = commandArgs
      break
    }
    throw workspaceErrorDiagnostics.WORKSPACE_R0009({ message: `Unexpected argument: ${arg}. Use exec <command...> for one-shot commands.` })
  }
  return { ...parsed, url: parsed.url ?? (parsed.help ? "" : requireViteHubDevServerUrl([...new Set([rootDir, resolveViteHubProjectRoot(rootDir)])], env, "workspace dev")) }
}

async function readWorkspaceDiscovery(parsed: ParsedWorkspaceDevArgs, context: WorkspaceCliContext, fetchImpl: typeof fetch): Promise<WorkspaceDevTarget | undefined> {
  if (!parsed.workspace) {
    context.stderr.write("Missing Workspace Dev target.\n")
    return
  }
  const server = await discoverViteHubDevServer<WorkspaceDevDiscovery>({
    endpoint: workspaceDevEndpoint,
    fetch: fetchImpl,
    rootDir: context.rootDir,
    serverUrl: parsed.url,
    stderr: context.stderr,
  })
  if (!server) return
  const { discovery, url } = server
  const workspaces = Array.isArray(discovery.workspaces)
    ? discovery.workspaces.flatMap(workspace => isPlainObject(workspace) && typeof workspace.name === "string" ? [workspace.name] : [])
    : []
  if (!workspaces.includes(parsed.workspace)) {
    context.stderr.write(`Unknown Workspace Dev target: ${parsed.workspace}\n`)
    return
  }
  return {
    tokenOptions: typeof discovery.workspaceDevTokenServerId === "string" ? { serverId: discovery.workspaceDevTokenServerId } : {},
    url,
  }
}

async function sendWorkspaceCommand(
  target: WorkspaceDevTarget,
  parsed: ParsedWorkspaceDevArgs,
  context: WorkspaceCliContext,
  fetchImpl: typeof fetch,
): Promise<number> {
  if (!parsed.command) {
    context.stderr.write("Pass a command or run in an interactive terminal.\n")
    return 1
  }
  const token = await readWorkspaceDevToken(context.rootDir, target.tokenOptions)
  if (!token) {
    context.stderr.write("No private Workspace Dev token found. Start the Compatible Vite Development Server first.\n")
    return 1
  }
  const startedAt = Date.now()
  const stopFeedback = startWorkspaceCommandFeedback(context)
  try {
    const response = await fetchViteHubDevEndpoint(fetchImpl, target.url, workspaceDevEndpoint, {
      body: JSON.stringify({
        workspaceCommand: {
          ...(parsed.args ? { args: parsed.args } : {}),
          command: parsed.command,
          ...(parsed.paths?.length ? { paths: parsed.paths } : {}),
          ...(parsed.timeout ? { timeout: parsed.timeout } : {}),
          workspace: parsed.workspace,
        },
      }),
      headers: {
        accept: "application/x-ndjson, application/json",
        "content-type": "application/json",
        [workspaceDevTokenHeader]: token,
      },
      method: "POST",
    })
    if (!response.ok) {
      context.stderr.write(`${await response.text()}\n`)
      return 1
    }
    if (isWorkspaceDevStream(response)) stopFeedback()
    let result: WorkspaceDevCommandResult
    if (isWorkspaceDevStream(response)) {
      result = await readWorkspaceDevStream(response, context)
    }
    else {
      const raw: unknown = await response.json().catch(() => ({}))
      const parsedResult = v.safeParse(workspaceDevCommandResultSchema, raw)
      result = parsedResult.success ? parsedResult.output : {}
    }
    if (typeof result.stdout === "string") context.stdout.write(result.stdout)
    if (typeof result.stderr === "string" && result.stderr) context.stderr.write(result.stderr)
    context.stderr.write(`[workspace] command completed (${formatDurationMs(Date.now() - startedAt)})\n`)
    return typeof result.exitCode === "number" ? result.exitCode : 0
  }
  finally {
    stopFeedback()
  }
}

async function runInteractiveWorkspaceDev(
  parsed: ParsedWorkspaceDevArgs,
  context: WorkspaceCliContext,
  fetchImpl: typeof fetch,
  target: WorkspaceDevTarget,
): Promise<number> {
  const { createInterface } = await import("node:readline/promises")
  const readline = createInterface({ input: process.stdin, output: process.stdout })
  context.stdout.write(`Connected to ${parsed.workspace} at ${parsed.url}\n`)
  try {
    for (;;) {
      const command = (await readline.question("> ")).trim()
      if (!command) continue
      if (command === ".exit" || command === "exit") return 0
      const exitCode = await sendWorkspaceCommand(target, { ...parsed, command }, context, fetchImpl)
      if (exitCode !== 0) return exitCode
    }
  }
  finally {
    readline.close()
  }
}

export async function runWorkspaceDevCli(
  args: string[],
  context: WorkspaceCliContext,
  options: WorkspaceDevCliOptions = {},
): Promise<number> {
  let parsed: ParsedWorkspaceDevArgs
  try {
    parsed = parseWorkspaceDevArgs(args, context.env, context.rootDir)
  }
  catch (error) {
    context.stderr.write(`${formatRuntimeDiagnosticError(error)}\n`)
    writeWorkspaceDevUsage(context)
    return 1
  }
  if (parsed.help) {
    writeWorkspaceDevUsage(context)
    return 0
  }
  const fetchImpl = options.fetch || globalThis.fetch
  const target = await readWorkspaceDiscovery(parsed, context, fetchImpl)
  if (!target) return 1
  if (parsed.command) return await sendWorkspaceCommand(target, parsed, context, fetchImpl)
  if (!process.stdin.isTTY) {
    context.stderr.write("Pass a command or run in an interactive terminal.\n")
    return 1
  }
  return await runInteractiveWorkspaceDev(parsed, context, fetchImpl, target)
}

export function createWorkspaceCliContributor(): WorkspaceCliContributor {
  return {
    namespaces: [{
      description: "Workspace development workflows.",
      features: [{
        description: "Run commands through a Workspace Session.",
        name: "dev",
        run: async (args, context) => await runWorkspaceDevCli(args, context),
        usage: "vitehub workspace dev <workspace> [exec <command...>]",
      }],
      name: "workspace",
    }, ...workspaceCheckoutFeatures().map(feature => ({ defaultFeature: feature.name, description: feature.description, features: [feature], name: feature.name })), workspaceHooksNamespace()],
  }
}

/*
 * Runs the portable hook handlers of one hook event occurrence (Agent Plugins specification 1.1.0, sections 7.3.2,
 * 7.3.3 and 9).
 *
 * The runner starts each handler as a fresh process through a `SandboxSession`, with the plugin root as its working
 * directory and the environment of `spawnPluginProcess`: the base environment of the session, then `PLUGIN_ROOT` and
 * `PLUGIN_DATA`. A `./` command must stay in the plugin root after links are resolved, else the handler is skipped and
 * reported. The runner writes the event input to stdin and closes it, caps stdout, keeps the end of stderr for diagnostics, and kills the process on timeout or
 * abort. A launch failure, an exceeded limit, a nonzero exit or invalid output fails the invocation: it gives no
 * result and one `hooks.invocation-failed` report. The handlers of all plugins run with bounded concurrency and no
 * order. The format core combines their results. The runner does not decide what a failure does to the Agent loop.
 */
import type { PluginHookEvent, PluginHookHandler, PluginHookInput, PluginHookResult, PluginReport } from "@vite-hub/internal/agent-plugins"
import type { SandboxProcess, SandboxSession } from "@vite-hub/sandbox"

import { combinePluginHookContext, combinePreToolUse, combineStop, combineUserPromptSubmit, expandPluginArgs, parsePluginHookOutput } from "@vite-hub/internal/agent-plugins"

import { pluginDiagnostics } from "../plugin-diagnostics.ts"
import { type BoundedTextAccumulator, createBoundedTextAccumulator } from "./bounded-text.ts"
import { resolvePluginCommand, spawnPluginProcess } from "./plugin-stdio-transport.ts"

/** One enabled plugin and its handlers for the event. Paths are paths in the session. */
export interface PluginHookTarget {
  key: string
  root: string
  /** Created before the first handler starts. */
  dataDir: string
  handlers: readonly PluginHookHandler[]
}

export interface RunPluginHookEventOptions<TEvent extends PluginHookEvent> {
  event: TEvent
  input: PluginHookInput<TEvent>
  plugins: readonly PluginHookTarget[]
  session: SandboxSession
  /** Optional per-session cache of prepared plugin roots and data directories. */
  prepared?: Map<string, Promise<PreparedPlugin>>
  /** Milliseconds for each handler. Default 60 000. */
  timeout?: number
  /** Handlers that run at the same time. Default 4. */
  concurrency?: number
  /** Bytes of stdout for each handler. Default 1 MiB. */
  maxOutputBytes?: number
  signal?: AbortSignal
}

export type PluginHookOutcome<TEvent extends PluginHookEvent> = PluginHookResult<TEvent> | { kind: "skipped", reports: PluginReport[] }

/** What one handler did, for reports and telemetry. */
export interface PluginHookHandlerRun<TEvent extends PluginHookEvent> {
  plugin: string
  /** Position of the handler in the event array of its plugin. */
  index: number
  command: string
  outcome: PluginHookOutcome<TEvent>
  exitCode?: number
  /** The end of standard error. */
  stderr: string
  durationMs: number
}

const combiners = {
  SessionStart: combinePluginHookContext,
  UserPromptSubmit: (results: PluginHookResult<"UserPromptSubmit">[]) => combineUserPromptSubmit(results),
  PreToolUse: (results: PluginHookResult<"PreToolUse">[]) => combinePreToolUse(results),
  PostToolUse: combinePluginHookContext,
  Stop: combineStop,
}

export type PluginHookEventResult<TEvent extends PluginHookEvent> = ReturnType<(typeof combiners)[TEvent]>

export interface PluginHookEventRun<TEvent extends PluginHookEvent> {
  result: PluginHookEventResult<TEvent>
  handlers: PluginHookHandlerRun<TEvent>[]
}

const stderrLimit = 8192
const encoder = new TextEncoder()
const utf8Decoder = new TextDecoder("utf-8", { fatal: true })
const emptyBytes = new Uint8Array(0)

export interface PreparedPlugin {
  root: string
  data: string
  realpath: (path: string) => Promise<string>
}

/** Run every handler of one event occurrence across `plugins` and combine their results. */
export async function runPluginHookEvent<TEvent extends PluginHookEvent>(options: RunPluginHookEventOptions<TEvent>): Promise<PluginHookEventRun<TEvent>> {
  const { event, plugins, session } = options
  const stdinBytes = encoder.encode(JSON.stringify(options.input))
  const directories = options.prepared ?? new Map<string, Promise<PreparedPlugin>>()
  const commands = new Map<string, Promise<string | undefined>>()
  const prepare = (plugin: PluginHookTarget) => {
    const cacheKey = `${plugin.root}\0${plugin.dataDir}`
    let pending = directories.get(cacheKey)
    if (!pending) {
      pending = preparePlugin(session, plugin)
      directories.set(cacheKey, pending)
      pending.catch(() => {
        if (directories.get(cacheKey) === pending) directories.delete(cacheKey)
      })
    }
    return pending
  }
  const resolveCommand = (plugin: PluginHookTarget, command: string, prepared: PreparedPlugin) => {
    const cacheKey = `${plugin.root}\0${command}`
    let pending = commands.get(cacheKey)
    if (!pending) {
      pending = resolvePluginCommand(command, plugin.root, prepared.realpath)
      commands.set(cacheKey, pending)
    }
    return pending
  }
  const jobs = plugins.flatMap(plugin => plugin.handlers.map((handler, index) => ({ plugin, handler, index })))
  const handlers = await mapLimit(jobs, options.concurrency ?? 4, async ({ plugin, handler, index }): Promise<PluginHookHandlerRun<TEvent>> => {
    const started = performance.now()
    const run = await runHandler(event, plugin, handler, index, () => prepare(plugin), (prepared) => resolveCommand(plugin, handler.command, prepared), stdinBytes, options)
    return { plugin: plugin.key, index, command: handler.command, ...run, durationMs: performance.now() - started }
  })
  const results = handlers.flatMap(handler => handler.outcome.kind === "skipped" ? [] : [handler.outcome])
  // SAFETY: `combiners[event]` takes the results of `event`; TypeScript cannot narrow the map with a type parameter.
  const combine = (Object.hasOwn(combiners, event) ? combiners[event] : undefined) as (results: PluginHookResult<TEvent>[]) => PluginHookEventResult<TEvent>
  return { result: combine(results), handlers }
}

async function preparePlugin(session: SandboxSession, plugin: PluginHookTarget): Promise<PreparedPlugin> {
  if (!session.fs.realpath) throw pluginDiagnostics.AGENT_PLUGIN_SANDBOX_UNSUPPORTED({ problem: "cannot resolve real paths" })
  const rawRealpath = session.fs.realpath.bind(session.fs)
  await session.fs.mkdir(plugin.dataDir, { recursive: true })
  const [root, data] = await Promise.all([rawRealpath(plugin.root), rawRealpath(plugin.dataDir)])
  const realpath = (target: string) => target === plugin.root ? Promise.resolve(root) : target === plugin.dataDir ? Promise.resolve(data) : rawRealpath(target)
  return { root, data, realpath }
}

async function runHandler<TEvent extends PluginHookEvent>(
  event: TEvent,
  plugin: PluginHookTarget,
  handler: PluginHookHandler,
  index: number,
  prepare: () => Promise<PreparedPlugin>,
  resolveCommand: (prepared: PreparedPlugin) => Promise<string | undefined>,
  stdinBytes: Uint8Array,
  options: RunPluginHookEventOptions<TEvent>,
): Promise<Pick<PluginHookHandlerRun<TEvent>, "outcome" | "exitCode" | "stderr">> {
  const path = ["hooks", event, index]
  const fail = (message: string, reports: PluginReport[] = [], exitCode?: number, stderr = "") => ({
    outcome: { kind: "failed" as const, reports: [{ code: "hooks.invocation-failed", message: `Hook handler "${handler.command}" failed: ${message}`, path }, ...reports] },
    exitCode,
    stderr,
  })
  let prepared: PreparedPlugin
  let command: string | undefined
  try {
    prepared = await prepare()
    command = await resolveCommand(prepared)
  }
  catch (error) {
    return fail(error instanceof Error ? error.message : String(error))
  }
  if (command === undefined) {
    return { outcome: { kind: "skipped", reports: [{ code: "hooks.handler-invalid", message: `Hook command "${handler.command}" does not resolve to a file in the plugin root.`, path: [...path, "command"] }] }, stderr: "" }
  }
  const args = expandPluginArgs(handler.args, prepared)
  const exit = await runProcess(command, args, plugin.root, prepared, stdinBytes, options)
  if ("failure" in exit) return fail(exit.failure, [], exit.code, exit.stderr)
  if (exit.code !== 0) return fail(`exited with status ${exit.code}`, [], exit.code, exit.stderr)
  const text = decodeUtf8(exit.stdout)
  if (text === undefined) return fail("stdout is not UTF-8", [], exit.code, exit.stderr)
  const result = parsePluginHookOutput(event, text)
  if (result.kind === "failed") return fail("invalid output", result.reports, exit.code, exit.stderr)
  return { outcome: result, exitCode: exit.code, stderr: exit.stderr }
}

type ProcessExit = { code: number, stdout: Uint8Array, stderr: string } | { failure: string, code?: number, stderr: string }

async function runProcess<TEvent extends PluginHookEvent>(
  command: string,
  args: string[],
  cwd: string,
  directories: PreparedPlugin,
  stdinBytes: Uint8Array,
  options: RunPluginHookEventOptions<TEvent>,
): Promise<ProcessExit> {
  const signal = options.signal
  if (signal?.aborted) return { failure: "aborted before launch", stderr: "" }
  let resolveStop!: (exit: ProcessExit) => void
  const stopped = new Promise<ProcessExit>((resolve) => { resolveStop = resolve })
  const tail = createBoundedTextAccumulator(stderrLimit)
  let child: SandboxProcess | undefined
  let cancelled = false
  const stop = (reason: string) => {
    if (cancelled) return
    cancelled = true
    resolveStop({ failure: reason, stderr: tail.value() })
    child?.kill("KILL").catch(() => undefined)
  }
  const timeout = options.timeout ?? 60_000
  const timer = setTimeout(() => stop(`timed out after ${timeout} ms`), timeout)
  const onAbort = () => stop("aborted")
  signal?.addEventListener("abort", onAbort, { once: true })
  try {
    return await Promise.race([stopped, execute()])
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    stop(child ? message : `could not launch: ${message}`)
    return stopped
  }
  finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
  }

  async function execute(): Promise<ProcessExit> {
    child = await spawnPluginProcess(options.session, { args, command, cwd, directories })
    if (cancelled) {
      await child.kill("KILL")
      return stopped
    }
    if (!child.stdin) {
      stop("the Sandbox does not forward stdin")
      return stopped
    }
    else {
      const writer = child.stdin.getWriter()
      writer.write(stdinBytes).then(() => writer.close()).catch(() => undefined)
    }
    const maxOutputBytes = options.maxOutputBytes ?? 1_048_576
    const [stdout, stderr, exit] = await Promise.all([
      readCapped(child.stdout, maxOutputBytes, () => stop(`stdout passed ${maxOutputBytes} bytes`)),
      readTail(child.stderr, tail),
      child.wait(),
    ])
    return { code: exit.code, stdout, stderr }
  }
}

async function readCapped(stream: ReadableStream<Uint8Array>, limit: number, exceeded: () => void): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.byteLength
    if (size > limit) {
      exceeded()
      continue
    }
    chunks.push(chunk)
  }
  if (chunks.length === 0) return emptyBytes
  if (chunks.length === 1 && size <= limit) return chunks[0]!
  const bytes = new Uint8Array(Math.min(size, limit))
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

async function readTail(stream: ReadableStream<Uint8Array>, tail: BoundedTextAccumulator): Promise<string> {
  const decoder = new TextDecoder()
  for await (const chunk of stream) tail.append(decoder.decode(chunk, { stream: true }))
  tail.append(decoder.decode())
  return tail.value()
}

function decodeUtf8(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength === 0) return ""
  try {
    return utf8Decoder.decode(bytes)
  }
  catch {
    return undefined
  }
}

async function mapLimit<TItem, TResult>(items: readonly TItem[], limit: number, run: (item: TItem) => Promise<TResult>): Promise<TResult[]> {
  if (items.length === 0) return []
  if (items.length === 1) return [await run(items[0]!)]
  const results: TResult[] = Array.from({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

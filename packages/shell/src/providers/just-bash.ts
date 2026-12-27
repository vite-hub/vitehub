import type { BashOptions, CommandName, ExecResult } from "just-bash/browser"
import type { IFileSystem } from "just-bash"

import { analyzeShellCommand } from "../command/analyze.ts"
import { justBashCapabilitiesFor } from "../internal/capabilities.ts"
import { loadJustBashBrowser } from "../internal/just-bash.ts"
import type { JustBashBrowserModule, JustBashInstance } from "../internal/just-bash.ts"

import type {
  ShellBoundary,
  ShellDriver,
  ShellObservation,
  ShellDriverExecOptions,
} from "../runtime/types.ts"
import { shellErrorDiagnostics } from "../error-diagnostics.ts"

export interface JustBashFileSystem extends IFileSystem {
  readonly writeFs: boolean
}

export type JustBashExecutionLimits = NonNullable<BashOptions["executionLimits"]>
export type JustBashExecutionLimitProfile = NonNullable<BashOptions["executionLimitProfile"]>

export interface JustBashDriverOptions {
  commands?: string[]
  cwd?: string
  /**
   * Limits for commands evaluated by Just Bash, including loops, command count, call depth, and output size.
   * Also applies to controlled curl output and command deadlines; deadlines abort the Source request signal.
   */
  executionLimits?: JustBashExecutionLimits
  /** Just Bash preset applied before `executionLimits` (default: `normal`). */
  executionLimitProfile?: JustBashExecutionLimitProfile
  fs: JustBashFileSystem
  networkGrants?: ShellNetworkGrantExecutor
}

export interface ShellNetworkGrantExecutor {
  executeSourceRequest(input: ShellNetworkRequest): Promise<ShellNetworkRequestResult>
}

export interface ShellNetworkRequest {
  body?: unknown
  method: "GET" | "HEAD" | "POST"
  signal?: AbortSignal
  url: string
}

export interface ShellNetworkRequestResult {
  content: string | Uint8Array
}

interface BashExecState {
  policyDenied: boolean
  signal: AbortSignal | undefined
}

interface ReusableBashSlot {
  bash: JustBashInstance
  state: BashExecState
}

const maxIdleBashSlots = 4

export function createJustBashDriver(options: JustBashDriverOptions): ShellDriver {
  const commands = options.commands?.slice()
  const defaultCwd = options.cwd ?? "/workspace"
  const networkGrants = options.networkGrants
  const executionLimits = options.executionLimits && { ...options.executionLimits }
  const executionLimitProfile = options.executionLimitProfile
  const idleSlots: ReusableBashSlot[] = []

  function createBashSlot(justBash: JustBashBrowserModule): ReusableBashSlot {
    const state: BashExecState = {
      policyDenied: false,
      signal: undefined,
    }
    const curl = justBash.defineCommand("curl", async (args, ctx) => {
      const curlResult = await runControlledCurl(args, {
        commands,
        networkGrants,
        signal: ctx.signal ?? state.signal,
      })
      state.policyDenied ||= curlResult.policyDenied
      return curlResult
    })
    const bash = new justBash.Bash({
      // SAFETY: Just Bash filters its built-in registry by these names; unknown names do not register commands.
      commands: commands as CommandName[] | undefined,
      customCommands: [curl],
      cwd: defaultCwd,
      executionLimitProfile,
      executionLimits,
      fs: options.fs,
    })
    return { bash, state }
  }

  const boundary: ShellBoundary = {
    cwd: true,
    env: true,
    filesystem: {
      mountPoint: "/workspace",
      writable: options.fs.writeFs,
    },
    network: Boolean(networkGrants) && (!commands || commands.includes("curl")),
    processes: {
      background: false,
      interactive: false,
    },
    streaming: false,
    timeout: {
      enforcedBy: "provider",
      supported: true,
    },
    execution: {
      isolation: "in_process",
      model: "virtual",
    },
    resources: {
      output: {
        enforcedBy: "unsupported",
        unit: "characters",
      },
    },
  }

  return {
    analyze: analyzeShellCommand,
    boundary,
    capabilities: justBashCapabilitiesFor(options.fs.writeFs),
    async exec(command: string, execOptions: ShellDriverExecOptions = {}) {
      const cwd = execOptions.cwd ?? defaultCwd
      const result = await withDriverTimeout(command, { ...execOptions, cwd }, async (runOptions) => {
        const justBash = await loadJustBashBrowser()
        const slot = idleSlots.pop() ?? createBashSlot(justBash)
        slot.state.policyDenied = false
        slot.state.signal = runOptions.signal
        const env = cwd !== defaultCwd && !(execOptions.env && "OLDPWD" in execOptions.env)
          ? { OLDPWD: cwd, ...execOptions.env }
          : execOptions.env
        try {
          const execResult = await slot.bash.exec(command, {
            cwd,
            env,
            signal: runOptions.signal,
            stdin: execOptions.stdin,
          })
          const stdout = boundOutput(execResult.stdout, runOptions.maxOutputLength)
          const stderr = boundOutput(execResult.stderr, runOptions.maxOutputLength)
          return {
            command,
            cwd,
            event: slot.state.policyDenied ? "policy_denied" : "command_finished",
            exitCode: execResult.exitCode,
            maxOutputLength: runOptions.maxOutputLength,
            outputTruncated: stdout.truncated || stderr.truncated,
            stderr: stderr.content,
            stdout: stdout.content,
          } satisfies ShellObservation
        }
        finally {
          slot.state.policyDenied = false
          slot.state.signal = undefined
          if (idleSlots.length < maxIdleBashSlots) idleSlots.push(slot)
        }
      })
      execOptions.onStdout?.(result.stdout)
      execOptions.onStderr?.(result.stderr)
      return {
        command: result.command ?? command,
        cwd: result.cwd ?? cwd,
        event: result.timedOut ? "command_timed_out" : result.event,
        exitCode: result.exitCode,
        maxOutputLength: result.maxOutputLength,
        outputTruncated: result.outputTruncated,
        stderr: result.stderr,
        stdout: result.stdout,
        timedOut: result.timedOut,
      }
    },
  }
}

type ControlledCurlResult = ExecResult & { policyDenied: boolean }

async function runControlledCurl(
  args: string[],
  options: { commands?: string[], networkGrants?: ShellNetworkGrantExecutor, signal?: AbortSignal },
): Promise<ControlledCurlResult> {
  options.signal?.throwIfAborted()
  if (options.commands && !options.commands.includes("curl")) {
    return policyDeniedCurl("curl is not in the permitted commands for this shell.")
  }

  const [parseError, parsed] = parseControlledCurlArgs(args)
  if (parseError) return policyDeniedCurl(parseError.message)
  if (!options.networkGrants) {
    return policyDeniedCurl("No API-backed Source request descriptors are visible in this workspace.")
  }

  try {
    const request: ShellNetworkRequest = {
      body: parsed.body,
      method: parsed.method,
      signal: options.signal,
      url: parsed.url,
    }
    if (options.signal) Object.defineProperty(request, "signal", {
      configurable: true,
      enumerable: false,
      value: options.signal,
    })
    const result = await options.networkGrants.executeSourceRequest(request)
    return {
      exitCode: 0,
      policyDenied: false,
      stderr: "",
      stdout: typeof result.content === "string" ? result.content : new TextDecoder().decode(result.content),
    }
  }
  catch (error) {
    if (options.signal?.aborted) throw options.signal.reason
    const message = error instanceof Error ? error.message : String(error)
    const httpFailure = message.includes("HTTP request failed")
    return {
      exitCode: httpFailure ? 22 : 126,
      policyDenied: !httpFailure,
      stderr: `${message}\n`,
      stdout: "",
    }
  }
}

type ParsedValue<T> =
  | [error: null, value: T]
  | [error: Error, value: undefined]

type ParsedControlledCurl = ParsedValue<{
  body?: unknown
  method: "GET" | "HEAD" | "POST"
  url: string
}>

function parseFailure<T>(message: string): ParsedValue<T> {
  return [shellErrorDiagnostics.SHELL_R0004({ message: message }), undefined]
}

function parseControlledCurlArgs(words: string[]): ParsedControlledCurl {
  let body: unknown
  let method: "GET" | "HEAD" | "POST" | undefined
  let url: string | undefined

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!
    if (word === "-s" || word === "-S" || word === "-sS" || word === "--silent" || word === "--show-error" || word === "-L" || word === "--location") {
      continue
    }
    if (word === "-X" || word === "--request") {
      const value = words[++index]
      if (!value) return parseFailure(`${word} requires a method.`)
      method = parseCurlMethod(value)
      if (!method) return parseFailure(`Unsupported curl request method: ${value}.`)
      continue
    }
    if (word.startsWith("--request=")) {
      method = parseCurlMethod(word.slice("--request=".length))
      if (!method) return parseFailure(`Unsupported curl request method: ${word.slice("--request=".length)}.`)
      continue
    }
    if (word === "--url") {
      const value = words[++index]
      if (!value) return parseFailure("--url requires a URL.")
      if (url) return multipleCurlUrls()
      url = value
      continue
    }
    if (word.startsWith("--url=")) {
      if (url) return multipleCurlUrls()
      url = word.slice("--url=".length)
      continue
    }
    if (word === "--json") {
      const value = words[++index]
      if (!value) return parseFailure("--json requires a JSON body.")
      const [error, parsedBody] = parseJsonCurlBody(value)
      if (error) return [error, undefined]
      body = parsedBody
      method ??= "POST"
      continue
    }
    if (word.startsWith("--json=")) {
      const [error, parsedBody] = parseJsonCurlBody(word.slice("--json=".length))
      if (error) return [error, undefined]
      body = parsedBody
      method ??= "POST"
      continue
    }
    if (word === "-d" || word === "--data" || word === "--data-raw" || word === "--data-binary") {
      const value = words[++index]
      if (value === undefined) return parseFailure(`${word} requires a body.`)
      body = parseCurlDataBody(value)
      method ??= "POST"
      continue
    }
    if (word.startsWith("-d") && word !== "-d") {
      body = parseCurlDataBody(word.slice(2))
      method ??= "POST"
      continue
    }
    if (word.startsWith("--data=") || word.startsWith("--data-raw=") || word.startsWith("--data-binary=")) {
      body = parseCurlDataBody(word.slice(word.indexOf("=") + 1))
      method ??= "POST"
      continue
    }
    if (word === "-H" || word === "--header" || word === "-b" || word === "--cookie" || word.startsWith("--header=") || word.startsWith("--cookie=")) {
      return parseFailure("Controlled curl injects Source credentials itself; do not pass headers or cookies in the command.")
    }
    if (word.startsWith("-")) return parseFailure(`Unsupported curl flag: ${word}.`)
    if (url) return multipleCurlUrls()
    url = word
  }

  if (!url) return parseFailure("Controlled curl requires a URL.")
  try {
    url = new URL(url).toString()
  }
  catch {
    return parseFailure(`Controlled curl URL is invalid: ${url}.`)
  }

  return [null, {
    body,
    method: method ?? "GET",
    url,
  }]
}

function parseCurlDataBody(value: string): unknown {
  const [error, body] = parseJsonCurlBody(value)
  return error ? value : body
}

function parseCurlMethod(value: string): "GET" | "HEAD" | "POST" | undefined {
  const method = value.toUpperCase()
  return method === "GET" || method === "HEAD" || method === "POST" ? method : undefined
}

function parseJsonCurlBody(value: string): ParsedValue<unknown> {
  try {
    return [null, JSON.parse(value)]
  }
  catch {
    return parseFailure("--json body must be valid JSON.")
  }
}

function multipleCurlUrls<T>(): ParsedValue<T> {
  return [shellErrorDiagnostics.SHELL_R0007({ message: "Controlled curl accepts exactly one URL." }), undefined]
}

function policyDeniedCurl(message: string): ControlledCurlResult {
  return {
    exitCode: 126,
    policyDenied: true,
    stderr: `[vitehub] ${message}\n`,
    stdout: [
      "[vitehub] Controlled curl request was not run.",
      "Expected a curl command matching a visible Source Request Descriptor at `.vitehub/sources/<sourceKey>.json`.",
    ].join("\n") + "\n",
  }
}

async function withDriverTimeout(
  command: string,
  options: ShellDriverExecOptions,
  run: (options: ShellDriverExecOptions) => Promise<ShellObservation>,
): Promise<ShellObservation> {
  options.signal?.throwIfAborted()
  const controller = new AbortController()
  const abortListener = options.signal ? () => controller.abort(options.signal?.reason) : undefined
  if (abortListener) options.signal?.addEventListener("abort", abortListener, { once: true })
  const runOptions = { ...options, signal: controller.signal }
  let timeout: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const aborted = options.signal
    ? new Promise<never>((_resolve, reject) => {
        const handleAbort = () => reject(options.signal?.reason)
        onAbort = handleAbort
        options.signal?.addEventListener("abort", handleAbort, { once: true })
        if (options.signal?.aborted) handleAbort()
      })
    : undefined
  try {
    const running = run(runOptions)
    if (typeof options.timeout !== "number" && !aborted) return await running
    const races: Array<Promise<ShellObservation> | Promise<never>> = [running]
    if (aborted) races.push(aborted)
    if (typeof options.timeout === "number") {
      races.push(new Promise<ShellObservation>((resolve) => {
        timeout = setTimeout(() => {
          resolve({
            command,
            cwd: options.cwd,
            event: "command_timed_out",
            exitCode: null,
            maxOutputLength: options.maxOutputLength,
            outputTruncated: false,
            stderr: `[vitehub] Workspace shell command timed out after ${options.timeout}ms.`,
            stdout: "",
            timedOut: true,
          })
          controller.abort(new Error("Shell command timed out."))
        }, options.timeout)
      }))
    }
    return await Promise.race(races)
  }
  finally {
    if (timeout) clearTimeout(timeout)
    if (onAbort) options.signal?.removeEventListener("abort", onAbort)
    if (abortListener) options.signal?.removeEventListener("abort", abortListener)
  }
}

function boundOutput(content: string, maxLength?: number): { content: string, truncated: boolean } {
  const limit = maxLength === undefined
    ? undefined
    : maxLength === Number.POSITIVE_INFINITY ? undefined
    : Number.isFinite(maxLength) ? Math.max(0, Math.floor(maxLength)) : 0
  if (limit === undefined || content.length <= limit) return { content, truncated: false }
  return {
    content: `${content.slice(0, limit)}\n[output truncated to ${limit} characters]\n`,
    truncated: true,
  }
}

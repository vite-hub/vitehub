import { Buffer } from "node:buffer"

import { unsupportedOperation } from "@vite-hub/runtime/capabilities"

import { analyzeShellCommand } from "../command/analyze.ts"
import { driverCapabilities } from "../internal/capabilities.ts"

import type {
  ShellAnalyzeOptions,
  ShellCapabilities,
  ShellDriver,
  ShellDriverExecOptions,
  ShellObservation,
  ShellProcess,
} from "./types.ts"
import { shellErrorDiagnostics } from "../error-diagnostics.ts"

export function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value)
}

export function combineSignals(first: AbortSignal | undefined, second: AbortSignal | undefined): AbortSignal | undefined {
  if (!first || first === second) return second
  return second ? AbortSignal.any([first, second]) : first
}

export function truncateText(content: string, maxLength: number | undefined): { content: string, truncated: boolean } {
  const limit = normalizeLimit(maxLength)
  if (limit === undefined || content.length <= limit) return { content, truncated: false }
  return {
    content: `${content.slice(0, limit)}\n[output truncated to ${limit} characters]\n`,
    truncated: true,
  }
}

export async function raceTimeout<T>(options: {
  timeout: number | undefined
  signal: AbortSignal | undefined
  run: (signal: AbortSignal) => Promise<T>
  onTimeout: () => NoInfer<T>
  timeoutReason?: Error
  rejectOnCallerAbort?: boolean
}): Promise<T> {
  options.signal?.throwIfAborted()
  const controller = new AbortController()
  const signal = combineSignals(options.signal, controller.signal)!
  const hasTimeout = typeof options.timeout === "number" && Number.isFinite(options.timeout) && options.timeout >= 0
  if (!hasTimeout && !options.rejectOnCallerAbort) return await options.run(signal)
  let timer: ReturnType<typeof setTimeout> | undefined
  let removeAbort: (() => void) | undefined
  try {
    const races: Array<Promise<T> | Promise<never>> = [options.run(signal)]
    if (options.rejectOnCallerAbort && options.signal) {
      const caller = options.signal
      races.push(new Promise<never>((_, reject) => {
        const onAbort = () => reject(caller.reason)
        if (caller.aborted) onAbort()
        else {
          caller.addEventListener("abort", onAbort, { once: true })
          removeAbort = () => caller.removeEventListener("abort", onAbort)
        }
      }))
    }
    if (hasTimeout) {
      races.push(new Promise<T>((resolve) => {
        timer = setTimeout(() => {
          resolve(options.onTimeout())
          controller.abort(options.timeoutReason)
        }, options.timeout)
      }))
    }
    return await Promise.race(races)
  }
  finally {
    if (timer) clearTimeout(timer)
    removeAbort?.()
  }
}

function applyOutputLimit(result: ShellObservation, maxLength?: number): ShellObservation {
  const limit = normalizeLimit(maxLength)
  if (limit === undefined) return result
  const stdout = truncateText(result.stdout, limit)
  const stderr = truncateText(result.stderr, limit)
  return {
    command: result.command,
    cwd: result.cwd,
    durationMs: result.durationMs,
    event: result.event,
    exitCode: result.exitCode,
    maxOutputLength: limit,
    outputTruncated: stdout.truncated || stderr.truncated ? true : result.outputTruncated,
    stderr: stderr.content,
    stdout: stdout.content,
    timedOut: result.timedOut,
    workspaceGuardrail: result.workspaceGuardrail,
  }
}

export function normalizeLimit(value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (value === Number.POSITIVE_INFINITY) return undefined
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

function lowerLimit(requested: number | undefined, policy: number | undefined): number | undefined {
  const call = normalizeLimit(requested)
  const bound = normalizeLimit(policy)
  if (call === undefined) return bound
  if (bound === undefined) return call
  return Math.min(call, bound)
}

function limitOutputOptions(options: ShellDriverExecOptions, policy: ShellSessionLimits): ShellDriverExecOptions {
  const maxOutputLength = lowerLimit(options.maxOutputLength, policy.maxOutputLength)
  let stdoutRemaining = maxOutputLength
  let stderrRemaining = maxOutputLength
  const limitedCallback = (callback: ((data: string) => void) | undefined, remaining: () => number | undefined, consume: (value: number) => void) =>
    callback && ((data: string) => {
      const limit = remaining()
      if (limit === undefined) return callback(data)
      if (limit <= 0) return
      const chunk = data.slice(0, limit)
      consume(chunk.length)
      if (chunk) callback(chunk)
    })
  return {
    ...options,
    maxOutputLength,
    timeout: lowerLimit(options.timeout, policy.timeout),
    onStdout: limitedCallback(options.onStdout, () => stdoutRemaining, value => { stdoutRemaining = Math.max(0, (stdoutRemaining ?? 0) - value) }),
    onStderr: limitedCallback(options.onStderr, () => stderrRemaining, value => { stderrRemaining = Math.max(0, (stderrRemaining ?? 0) - value) }),
  }
}

function createTimeoutObservation(command: string, cwd: string | undefined, timeout: number): ShellObservation {
  return {
    command,
    cwd,
    event: "command_timed_out",
    exitCode: null,
    stderr: `[vitehub] Shell command timed out after ${timeout}ms.\n`,
    stdout: "",
    timedOut: true,
  }
}

async function execWithRuntimeTimeout(
  driver: ShellDriver,
  command: string,
  options: ShellDriverExecOptions,
  timeout: number,
): Promise<ShellObservation> {
  return await raceTimeout({
    timeout,
    signal: options.signal,
    run: signal => driver.exec(command, { ...options, signal }),
    onTimeout: () => createTimeoutObservation(command, options.cwd, timeout),
  })
}

function createPolicyObservation(command: string, cwd: string | undefined, message: string): ShellObservation {
  return {
    command,
    cwd,
    event: "policy_denied",
    exitCode: 126,
    stderr: message.endsWith("\n") ? message : `${message}\n`,
    stdout: "",
  }
}

const shellSessionDisposedMessage = "[vitehub] Shell session is closed."

export interface ShellSessionLimits {
  maxOutputLength?: number
  maxShellCalls?: number
  maxProcesses?: number
  timeout?: number
}

export class ShellSessionCore {
  readonly boundary
  readonly capabilities: ShellCapabilities
  readonly policy: ShellSessionLimits
  #disposed = false
  #disposeTask: Promise<void> | undefined
  #processes = new Set<ShellProcess>()
  #starts = new Set<Promise<void>>()
  #cancelStarts = new Set<(error: Error) => void>()
  #shellCalls = 0

  constructor(
    private readonly driver: ShellDriver,
    policy: ShellSessionLimits,
    private readonly env?: Record<string, string>,
  ) {
    this.boundary = driver.boundary
    this.capabilities = driverCapabilities(driver)
    this.policy = policy
  }

  async analyze(command: string, options?: ShellAnalyzeOptions) {
    return await (this.driver.analyze ?? analyzeShellCommand).call(this.driver, command, options)
  }

  async exec(command: string, options: ShellDriverExecOptions = {}) {
    if (this.#disposed) {
      return createPolicyObservation(command, options.cwd, shellSessionDisposedMessage)
    }
    if (!options.budgetCharged) options.budget?.recordToolCall(utf8ByteLength(command))
    if (typeof this.policy.maxShellCalls === "number" && this.#shellCalls >= this.policy.maxShellCalls) {
      return createPolicyObservation(
        command,
        options.cwd,
        `[vitehub] Shell session command budget exhausted after ${this.policy.maxShellCalls} calls. The Shell Session policy limits command calls for this run.`,
      )
    }

    this.#shellCalls += 1
    const started = Date.now()
    options = limitOutputOptions(options, this.policy)
    const maxOutputLength = options.maxOutputLength
    const signal = combineSignals(options.signal, options.budget?.signal)
    const execOptions = {
      ...options,
      env: { ...this.env, ...options.env },
      maxOutputLength,
      signal,
    }
    const result = this.boundary.timeout.enforcedBy === "runtime" && options.timeout !== undefined
      ? await execWithRuntimeTimeout(this.driver, command, execOptions, options.timeout)
      : await this.driver.exec(command, execOptions)
    options.budget?.recordOutputBytes(
      result.untruncatedOutputBytes ?? (utf8ByteLength(result.stdout) + utf8ByteLength(result.stderr)),
    )

    const timedOut = result.timedOut
    return applyOutputLimit({
      command: result.command ?? command,
      cwd: result.cwd ?? options.cwd,
      durationMs: result.durationMs ?? Date.now() - started,
      event: timedOut ? "command_timed_out" : result.event,
      exitCode: result.exitCode,
      maxOutputLength: result.maxOutputLength,
      outputTruncated: result.outputTruncated,
      stderr: result.stderr,
      stdout: result.stdout,
      timedOut,
      workspaceGuardrail: result.workspaceGuardrail,
    }, maxOutputLength)
  }

  async startProcess(command: string, options: ShellDriverExecOptions = {}) {
    if (this.#disposed) throw shellErrorDiagnostics.SHELL_R0008({ message: shellSessionDisposedMessage })
    if (!this.driver.startProcess || !this.capabilities.processes) throw unsupportedOperation("SHELL", this.capabilities, "processes")
    if (!options.budgetCharged) options.budget?.recordToolCall(utf8ByteLength(command))
    const maxProcesses = this.policy.maxProcesses
    if (maxProcesses !== undefined && this.#processes.size + this.#starts.size >= maxProcesses) {
      throw shellErrorDiagnostics.SHELL_R0010({ message: `[vitehub] Shell session process budget exhausted after ${this.policy.maxProcesses} processes.` })
    }
    options = limitOutputOptions(options, this.policy)
    const signal = combineSignals(options.signal, options.budget?.signal)
    let finishStart!: () => void
    const start = new Promise<void>((resolve) => {
      finishStart = resolve
    })
    this.#starts.add(start)
    void start.finally(() => this.#starts.delete(start))

    const timeout = this.boundary.timeout.enforcedBy === "runtime" ? options.timeout : undefined
    const controller = timeout === undefined ? undefined : new AbortController()
    let stop: (() => Promise<ShellObservation>) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancelStart!: (error: Error) => void
    const cancelled = new Promise<never>((_, reject) => {
      cancelStart = (error) => {
        reject(error)
        controller?.abort(error)
      }
    })
    if (timeout !== undefined) {
      timer = setTimeout(() => {
        if (stop) stop().catch(() => {})
        else cancelStart(shellErrorDiagnostics.SHELL_R0024({ message: `[vitehub] Shell process start timed out after ${timeout}ms.` }))
      }, timeout)
      this.#cancelStarts.add(cancelStart)
    }
    let starting: Promise<ShellProcess> | undefined
    let started: ShellProcess
    try {
      starting = this.driver.startProcess(command, {
        ...options,
        signal: combineSignals(signal, controller?.signal),
        env: { ...this.env, ...options.env },
      })
      started = await (controller ? Promise.race([starting, cancelled]) : starting)
    }
    catch (error) {
      clearTimeout(timer)
      finishStart()
      if (controller?.signal.aborted) void starting?.then(late => late.stop()).catch(() => {})
      throw error
    }
    finally {
      this.#cancelStarts.delete(cancelStart)
    }

    let stopTask: Promise<ShellObservation> | undefined
    let trackedProcess: ShellProcess
    stop = () => {
      clearTimeout(timer)
      if (stopTask) return stopTask
      stopTask = Promise.resolve().then(() => started.stop()).then(
        result => {
          this.#processes.delete(trackedProcess)
          return applyOutputLimit(result, options.maxOutputLength)
        },
        error => {
          stopTask = undefined
          throw error
        },
      )
      return stopTask
    }
    trackedProcess = {
      get id() { return started.id },
      get command() { return started.command },
      get cwd() { return started.cwd },
      stop,
    }
    this.#processes.add(trackedProcess)
    finishStart()
    if (this.#disposed) {
      try {
        await trackedProcess.stop()
      }
      catch (error) {
        throw new AggregateError(
          [shellErrorDiagnostics.SHELL_R0011({ message: shellSessionDisposedMessage }), error],
          "[vitehub] Shell session was disposed while starting a background process, and stopping it failed.",
        )
      }
      throw shellErrorDiagnostics.SHELL_R0012({ message: shellSessionDisposedMessage })
    }
    return trackedProcess
  }

  async listProcesses() {
    return [...this.#processes]
  }

  close(): Promise<void> {
    this.#disposed = true
    if (this.#disposeTask) return this.#disposeTask
    this.#disposeTask = (async () => {
      for (const cancel of this.#cancelStarts) cancel(shellErrorDiagnostics.SHELL_R0012({ message: shellSessionDisposedMessage }))
      await Promise.all(this.#starts)
      const failures: unknown[] = []
      for (const process of [...this.#processes].reverse()) {
        try {
          await process.stop()
        }
        catch (error) {
          failures.push(error)
        }
      }
      if (failures.length === 1) throw failures[0]
      if (failures.length > 1) {
        throw new AggregateError(
          failures,
          "[vitehub] Shell session failed to stop multiple background processes.",
        )
      }
    })().catch((error) => {
      this.#disposeTask = undefined
      throw error
    })
    return this.#disposeTask
  }
}

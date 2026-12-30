import type { ExecutionBudget, Result } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime/duration"

export type ShellObservationEvent =
  | "command_finished"
  | "command_timed_out"
  | "policy_denied"

/** The options that the Shell gives to a driver. `timeout` is in milliseconds, the lower of the call and the policy. */
export interface ShellDriverExecOptions {
  budget?: ExecutionBudget
  /** Set when the caller already charged this command against the budget. */
  budgetCharged?: boolean
  cwd?: string
  env?: Record<string, string>
  /** Abort the command and any driver-owned work, such as a Source request. */
  signal?: AbortSignal
  /** A driver may enforce this before buffering output. The runtime always enforces its policy limit. */
  maxOutputLength?: number
  onStderr?: (data: string) => void
  onStdout?: (data: string) => void
  stdin?: string
  timeout?: number
  workspacePaths?: string[]
}

export interface ShellObservation {
  command?: string
  cwd?: string
  durationMs?: number
  event: ShellObservationEvent
  exitCode: number | null
  maxOutputLength?: number
  /** Combined UTF-8 bytes of stdout and stderr before driver truncation, for budget accounting. */
  untruncatedOutputBytes?: number
  outputTruncated?: boolean
  stderr: string
  stdout: string
  timedOut?: boolean
  workspaceGuardrail?: {
    kind: "broad_search" | "missing_path" | "no_match" | "timeout"
    path?: string
  }
}

/** The options of `exec()` and `startProcess()`. `timeout` is a duration, such as `"30s"`. */
export interface ShellExecOptions extends Omit<ShellDriverExecOptions, "timeout"> {
  timeout?: Duration
}

export interface ShellAnalyzeOptions {
  maxInputBytes?: number
  /** Limits the parse, such as `"100ms"`. The first call also loads the WebAssembly parser, which this limit does not include. Defaults to `"100ms"`. */
  timeout?: Duration
}

export interface ShellAnalyzeResult {
  commands?: string[]
  error?: string
  hasCommandSubstitution?: boolean
  hasHeredocs?: boolean
  hasPipelines?: boolean
  hasRedirects?: boolean
  ok: boolean
  parser: "sh-syntax"
}

/** Limits for one Shell. `timeout` is a duration, such as `"30s"`. */
export interface ShellPolicy {
  maxOutputLength?: number
  maxShellCalls?: number
  maxProcesses?: number
  timeout?: Duration
}

/**
 * What one Shell driver can do. Read it from `useShell().capabilities`. `startProcess()` on a driver without
 * `processes` returns `SHELL_OPERATION_UNSUPPORTED`.
 */
export type ShellCapabilities = {
  /** `startProcess()` starts a background process. */
  readonly processes: boolean
  /** `onStdout` and `onStderr` get output while the command runs, not only at the end. */
  readonly streaming: boolean
  /** Commands can change files. */
  readonly write: boolean
}

export interface ShellBoundary {
  cwd: boolean
  env: boolean
  filesystem: {
    mountPoint?: string
    writable: boolean
  }
  network: boolean | "unknown"
  processes: {
    background: boolean
    interactive: boolean
  }
  streaming: boolean
  timeout: {
    enforcedBy: "provider" | "runtime" | "unsupported"
    supported: boolean
  }
  /** Driver execution details that callers can inspect without knowing the host implementation. */
  execution?: {
    isolation: "in_process" | "process" | "provider_managed" | "unknown"
    model: "virtual" | "host" | "unknown"
  }
  /** Resource controls that this driver can enforce before buffering work. */
  resources?: {
    output: {
      enforcedBy: "provider" | "runtime" | "unsupported"
      unit: "characters"
    }
  }
}

export interface ShellProcess {
  readonly id: string
  readonly command: string
  readonly cwd?: string
  stop(): Promise<ShellObservation>
}

export interface ShellDriver {
  analyze?: (command: string, options?: ShellAnalyzeOptions) => Promise<ShellAnalyzeResult>
  boundary: ShellBoundary
  /** From `defineDriverCapabilities()`. Without it, the Shell reads the capabilities from `boundary`. */
  capabilities?: ShellCapabilities
  exec(command: string, options?: ShellDriverExecOptions): Promise<ShellObservation>
  startProcess?: (command: string, options?: ShellDriverExecOptions) => Promise<ShellProcess>
}

/** A Shell. Each command call returns `[error, data]`. `error` is set only when the command did not run. */
export interface Shell {
  readonly boundary: ShellBoundary
  readonly capabilities: ShellCapabilities
  readonly policy: Readonly<ShellPolicy>
  analyze(command: string, options?: ShellAnalyzeOptions): Promise<ShellAnalyzeResult>
  /** Runs a command. A non-zero exit, a timeout, and a policy denial are observations, not errors. */
  exec(command: string, options?: ShellExecOptions): Promise<Result<ShellObservation>>
  /** Starts a background process. Needs `capabilities.processes`. */
  startProcess(command: string, options?: ShellExecOptions): Promise<Result<ShellProcess>>
  listProcesses(): Promise<ShellProcess[]>
  /** Stops the background processes. Calls after it return a `policy_denied` observation. */
  close(): Promise<void>
}

import { isRuntimeDiagnostic, toResultError } from "@vite-hub/runtime"
import { parseDuration } from "@vite-hub/runtime/duration"

import { shellErrors } from "./errors.ts"
import { createJustBashDriver } from "./providers/just-bash.ts"
import { ShellSessionCore } from "./runtime/session.ts"
import { createReadonlyWorkspaceFs, createWritableWorkspaceFs, workspaceMountPoint } from "./workspace/filesystem.ts"

import type { Result, ResultError } from "@vite-hub/runtime"
import type { Duration } from "@vite-hub/runtime/duration"
import type { Shell, ShellDriver, ShellDriverExecOptions, ShellExecOptions, ShellPolicy } from "./runtime/types.ts"
import type { ReadonlyShellWorkspace, ReadonlyShellWorkspaceHandle, WritableShellWorkspace, WritableShellWorkspaceHandle } from "./workspace/types.ts"

/** A Workspace for `useShell()`: `useWorkspace(name)`, or its `fs`. */
export type ShellWorkspaceInput<TWorkspace> = TWorkspace | { fs: TWorkspace }

interface ShellBaseOptions {
  env?: Record<string, string>
  policy?: ShellPolicy
}

interface WorkspaceShellOptions extends ShellBaseOptions {
  commands?: string[]
  cwd?: string
  driver?: never
}

/** The options of `useShell()`: a Workspace that Just Bash mounts at `/workspace`, or a driver, such as `sandboxShell(sandbox)`. */
export type UseShellOptions =
  | (WorkspaceShellOptions & { workspace: ShellWorkspaceInput<ReadonlyShellWorkspaceHandle>, mode?: "read" })
  | (WorkspaceShellOptions & { workspace: ShellWorkspaceInput<WritableShellWorkspaceHandle>, mode: "write" })
  | (ShellBaseOptions & { driver: ShellDriver, workspace?: never, mode?: never })

function workspaceFs<TWorkspace extends object>(input: ShellWorkspaceInput<TWorkspace>): TWorkspace {
  return "fs" in input ? input.fs : input
}

async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const [error, data] = await result
  if (error) throw error
  return data
}

function readonlyWorkspace(fs: ReadonlyShellWorkspaceHandle): ReadonlyShellWorkspace {
  return {
    readFile: async (path, options) => await unwrap(fs.readFile(path, options)),
    exists: async path => await unwrap(fs.exists(path)),
    stat: async path => await unwrap(fs.stat(path)),
    list: async (path, options) => await unwrap(fs.list(path, options)),
  }
}

function writableWorkspace(fs: WritableShellWorkspaceHandle): WritableShellWorkspace {
  return {
    ...readonlyWorkspace(fs),
    writeFile: async (path, content) => await unwrap(fs.writeFile(path, content)),
    mkdir: async (path, options) => await unwrap(fs.mkdir(path, options)),
    rm: async (path, options) => await unwrap(fs.rm(path, options)),
  }
}

function workspaceDriver(options: UseShellOptions): ShellDriver {
  if (options.driver) return options.driver
  const fs = options.mode === "write"
    ? createWritableWorkspaceFs(writableWorkspace(workspaceFs(options.workspace)))
    : createReadonlyWorkspaceFs(readonlyWorkspace(workspaceFs(options.workspace)))
  return createJustBashDriver({ commands: options.commands, cwd: options.cwd ?? workspaceMountPoint, fs })
}

function milliseconds(timeout: Duration | undefined): number | undefined {
  return timeout === undefined ? undefined : parseDuration(timeout, "timeout")
}

function failure(command: string, cause: unknown): [ResultError, undefined] {
  return [isRuntimeDiagnostic(cause) ? toResultError(cause) : shellErrors.SHELL_COMMAND_FAILED({ command, cause }), undefined]
}

function driverOptions(options: ShellExecOptions): ShellDriverExecOptions {
  const { timeout, ...rest } = options
  return { ...rest, timeout: milliseconds(timeout) }
}

/**
 * A Shell over a Workspace or a driver. Just Bash mounts the Workspace at `/workspace`, read-only unless `mode` is
 * `"write"`. `exec()` returns `[error, observation]`, and `error` is set only when the command did not run. A bare
 * number for a duration throws `RUNTIME_DURATION_INVALID`.
 *
 * ```ts
 * const shell = useShell({ workspace: useWorkspace("docs") })
 * const [error, observation] = await shell.exec("rg auth .")
 * ```
 */
export function useShell(options: UseShellOptions): Shell {
  const driver = workspaceDriver(options)
  const policy = { ...options.policy }
  const session = new ShellSessionCore(driver, {
    maxOutputLength: policy.maxOutputLength,
    maxProcesses: policy.maxProcesses,
    maxShellCalls: policy.maxShellCalls,
    timeout: milliseconds(policy.timeout),
  }, options.env)

  return Object.freeze({
    boundary: driver.boundary,
    capabilities: session.capabilities,
    policy: Object.freeze(policy),
    analyze: async (command, analyzeOptions) => await session.analyze(command, analyzeOptions),
    async exec(command, execOptions = {}) {
      try {
        return [undefined, await session.exec(command, driverOptions(execOptions))]
      }
      catch (cause) {
        return failure(command, cause)
      }
    },
    async startProcess(command, execOptions = {}) {
      try {
        return [undefined, await session.startProcess(command, driverOptions(execOptions))]
      }
      catch (cause) {
        return failure(command, cause)
      }
    },
    listProcesses: async () => await session.listProcesses(),
    close: () => session.close(),
  } satisfies Shell)
}

import { sandboxShellCapabilities } from "../internal/capabilities.ts"

import type { CommandRunner } from "@vite-hub/runtime/execution"
import type { ShellDriver, ShellDriverExecOptions, ShellObservation } from "../runtime/types.ts"

/**
 * A Shell driver that runs each command with `sh -c` through `exec()` of a Sandbox, such as `useSandbox()`. The Sandbox
 * gets the timeout, and the Shell also aborts the command when it ends. An error of the Sandbox keeps its code. The
 * boundary reports unknown isolation, because the driver cannot see how the Sandbox runs commands.
 *
 * ```ts
 * const shell = useShell({ driver: sandboxShell(useSandbox()) })
 * ```
 */
export function sandboxShell(sandbox: CommandRunner): ShellDriver {
  return {
    boundary: {
      cwd: true,
      env: true,
      filesystem: { writable: true },
      network: "unknown",
      processes: { background: false, interactive: false },
      streaming: false,
      timeout: { enforcedBy: "runtime", supported: true },
      execution: { isolation: "unknown", model: "unknown" },
    },
    capabilities: sandboxShellCapabilities,
    async exec(command: string, options: ShellDriverExecOptions = {}): Promise<ShellObservation> {
      const [error, result] = await sandbox.exec("sh", ["-c", command], {
        cwd: options.cwd,
        env: options.env,
        signal: options.signal,
        stdin: options.stdin,
        timeout: options.timeout === undefined ? undefined : `${options.timeout}ms`,
      })
      if (error) throw error
      options.onStdout?.(result.stdout)
      options.onStderr?.(result.stderr)
      return { command, cwd: options.cwd, event: "command_finished", exitCode: result.exitCode, stderr: result.stderr, stdout: result.stdout }
    },
  }
}

import { defineErrors } from "@vite-hub/runtime"
import { inspectCapabilities } from "@vite-hub/runtime/capabilities"
import { describe, expect, it } from "vitest"

import { sandboxShell, useShell } from "../src/index.ts"
import { sandboxShell as workspaceSandboxShell } from "../src/workspace/index.ts"

import type { CommandOptions, CommandRunner } from "@vite-hub/runtime/execution"

const errors = defineErrors({
  docs: "https://vitehub.dev/docs/sandbox/diagnostics",
  codes: { SANDBOX_COMMAND_FAILED: { why: "The command did not run.", fix: "Start the Sandbox.", status: 502 } },
})

function recordingSandbox(result: { exitCode: number, stdout: string, stderr: string }) {
  const calls: { command: string, args?: readonly string[], options?: CommandOptions }[] = []
  const sandbox: CommandRunner = {
    async exec(command, args, options) {
      calls.push({ command, args, options })
      return [undefined, result]
    },
  }
  return { calls, sandbox }
}

describe("sandboxShell", () => {
  it("runs the command with sh -c in the Sandbox", async () => {
    const { calls, sandbox } = recordingSandbox({ exitCode: 0, stdout: "ready\n", stderr: "" })
    const shell = useShell({ driver: sandboxShell(sandbox), env: { A: "1" } })
    const stdout: string[] = []

    await expect(shell.exec("cat notes | grep ready", { cwd: "/app", stdin: "x", onStdout: chunk => stdout.push(chunk) })).resolves.toEqual([undefined, expect.objectContaining({
      command: "cat notes | grep ready",
      cwd: "/app",
      event: "command_finished",
      exitCode: 0,
      stdout: "ready\n",
    })])
    expect(calls).toEqual([{ command: "sh", args: ["-c", "cat notes | grep ready"], options: expect.objectContaining({ cwd: "/app", env: { A: "1" }, stdin: "x" }) }])
    expect(stdout).toEqual(["ready\n"])
  })

  it("keeps a non-zero exit as an observation", async () => {
    const { sandbox } = recordingSandbox({ exitCode: 3, stdout: "", stderr: "no\n" })
    await expect(useShell({ driver: sandboxShell(sandbox) }).exec("false")).resolves.toEqual([undefined, expect.objectContaining({ event: "command_finished", exitCode: 3, stderr: "no\n" })])
  })

  it("returns the error code of the Sandbox", async () => {
    const sandbox: CommandRunner = { exec: async () => [errors.SANDBOX_COMMAND_FAILED(), undefined] }
    const [error] = await useShell({ driver: sandboxShell(sandbox) }).exec("ls")
    expect(error).toMatchObject({ code: "SANDBOX_COMMAND_FAILED" })
  })

  it("times out in the Shell and aborts the Sandbox command", async () => {
    let aborted = false
    const sandbox: CommandRunner = {
      exec: (_command, _args, options) => new Promise((resolve) => {
        options?.signal?.addEventListener("abort", () => {
          aborted = true
          resolve([undefined, { exitCode: 143, stdout: "", stderr: "" }])
        })
      }),
    }
    await expect(useShell({ driver: sandboxShell(sandbox) }).exec("sleep 10", { timeout: "20ms" })).resolves.toEqual([undefined, expect.objectContaining({ event: "command_timed_out", timedOut: true })])
    expect(aborted).toBe(true)
  })

  it("gives the Shell timeout to the Sandbox so the provider can stop the command", async () => {
    const { calls, sandbox } = recordingSandbox({ exitCode: 0, stdout: "", stderr: "" })
    await useShell({ driver: sandboxShell(sandbox), policy: { timeout: "5m" } }).exec("ls", { timeout: "90s" })
    expect(calls[0]?.options).toMatchObject({ timeout: "90000ms" })
  })

  it("declares what it can do with a reason for each missing capability", () => {
    const shell = useShell({ driver: sandboxShell(recordingSandbox({ exitCode: 0, stdout: "", stderr: "" }).sandbox) })
    expect(inspectCapabilities(shell.capabilities)).toMatchObject({ driver: "sandbox", flags: { processes: false, streaming: false, write: true } })
    expect(inspectCapabilities(shell.capabilities)?.reasons.processes).toContain("spawn()")
    expect(shell.boundary).toMatchObject({ processes: { background: false }, timeout: { enforcedBy: "runtime", supported: true }, execution: { isolation: "unknown", model: "unknown" } })
  })

  it("is the same driver from the workspace entry", () => {
    expect(workspaceSandboxShell).toBe(sandboxShell)
  })
})

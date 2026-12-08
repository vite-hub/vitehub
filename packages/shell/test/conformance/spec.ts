import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { defineCapabilityConformance, expectDocsMatrix } from "../../../internal/test-utils/conformance.ts"
import { useShell } from "../../src/index.ts"

import type { ShellPolicy } from "../../src/index.ts"
import type { ShellConformanceHost } from "./host.ts"

const configurePage = new URL("../../../../docs/content/docs/shell/configure.md", import.meta.url)
const files = { "notes.md": "draft\nready to ship\n", "docs/intro.md": "intro\n" }

export function defineShellConformance(host: ShellConformanceHost): void {
  const open = (policy?: ShellPolicy, env?: Record<string, string>) => useShell({ driver: host.driver(), policy, env })

  describe(`shell conformance: ${host.name}`, { timeout: 15_000 }, () => {
    beforeAll(async () => {
      await host.setup(files)
    })
    afterAll(async () => {
      await host.teardown()
    })

    it("matches its column of the capability table in the configure page", async () => {
      await expectDocsMatrix(configurePage, { [host.column]: host.capabilities })
    })

    it("runs a pipeline and returns exit code 0 with stdout", async () => {
      await expect(open().exec("cat notes.md | grep ready", { cwd: host.cwd() })).resolves.toEqual([undefined, expect.objectContaining({
        command: "cat notes.md | grep ready",
        event: "command_finished",
        exitCode: 0,
        stdout: "ready to ship\n",
      })])
    })

    it("keeps a non-zero exit code as an observation", async () => {
      await expect(open().exec("cat missing.md", { cwd: host.cwd() })).resolves.toEqual([undefined, expect.objectContaining({
        event: "command_finished",
        stderr: expect.stringContaining("missing.md"),
      })])
      const [, observation] = await open().exec("exit 3", { cwd: host.cwd() })
      expect(observation?.exitCode).toBe(3)
    })

    it("runs in the exec cwd with the Shell and exec env", async () => {
      const [, observation] = await open(undefined, { FROM_SHELL: "shell" }).exec("cat intro.md; echo \"$FROM_SHELL $FROM_EXEC\"", { cwd: `${host.cwd()}/docs`, env: { FROM_EXEC: "exec" } })
      expect(observation).toMatchObject({ exitCode: 0, stdout: "intro\nshell exec\n" })
    })

    it("passes stdin to the command", async () => {
      await expect(open().exec("cat", { cwd: host.cwd(), stdin: "from stdin" })).resolves.toEqual([undefined, expect.objectContaining({ exitCode: 0, stdout: "from stdin" })])
    })

    it("returns command_timed_out when the timeout ends the command", async () => {
      await expect(open({ timeout: "5s" }).exec("sleep 5", { cwd: host.cwd(), timeout: "50ms" })).resolves.toEqual([undefined, expect.objectContaining({
        event: "command_timed_out",
        exitCode: null,
        timedOut: true,
      })])
    })

    it("stops the command when the signal aborts", async () => {
      const started = Date.now()
      const [error, observation] = await open().exec("sleep 5", { cwd: host.cwd(), signal: AbortSignal.timeout(50) })
      expect(Date.now() - started).toBeLessThan(4_000)
      expect(observation).toBeUndefined()
      expect(error).toMatchObject({ code: "SHELL_COMMAND_FAILED", cause: expect.objectContaining({ name: "TimeoutError" }) })
    })

    it("cuts the output to maxOutputLength", async () => {
      await expect(open({ maxOutputLength: 5 }).exec("cat notes.md", { cwd: host.cwd() })).resolves.toEqual([undefined, expect.objectContaining({
        outputTruncated: true,
        stdout: "draft\n[output truncated to 5 characters]\n",
      })])
    })

    it("denies the command after maxShellCalls", async () => {
      const shell = open({ maxShellCalls: 1 })
      await shell.exec("true", { cwd: host.cwd() })
      await expect(shell.exec("true", { cwd: host.cwd() })).resolves.toEqual([undefined, expect.objectContaining({ event: "policy_denied", exitCode: 126 })])
    })

    it("denies exec after close()", async () => {
      const shell = open()
      await shell.close()
      await expect(shell.exec("true", { cwd: host.cwd() })).resolves.toEqual([undefined, expect.objectContaining({ event: "policy_denied", stderr: expect.stringContaining("closed") })])
    })

    it("refuses a number for a duration", async () => {
      const [error] = await open().exec("true", { cwd: host.cwd(), timeout: 5000 as never })
      expect(error).toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    })

    it("uses the capabilities of the driver", () => {
      expect(open().capabilities).toBe(host.capabilities)
    })

    defineCapabilityConformance({
      primitive: "SHELL",
      capabilities: host.capabilities,
      facts: ["streaming", "write"],
      operations: {
        processes: async () => await open().startProcess("sleep 1", { cwd: host.cwd() }),
      },
    })
  })
}

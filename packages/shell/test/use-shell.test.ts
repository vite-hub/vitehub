import { describe, expect, it, vi } from "vitest"

import { inspectCapabilities } from "@vite-hub/runtime/capabilities"

import { analyzeShellCommand, useShell } from "../src/index.ts"
import { MemoryWorkspace, workspaceHandle } from "./workspace-test-utils.ts"

import type { Duration } from "@vite-hub/runtime/duration"
import type { ShellDriver } from "../src/index.ts"

const driver: ShellDriver = {
  boundary: {
    cwd: true,
    env: true,
    filesystem: { writable: false },
    network: false,
    processes: { background: false, interactive: false },
    streaming: false,
    timeout: { enforcedBy: "runtime", supported: true },
  },
  async exec(command) {
    return { command, event: "command_finished", exitCode: 0, stderr: "", stdout: "ok" }
  },
}

describe("useShell", () => {
  it("runs a command over a Workspace in one call", async () => {
    const shell = useShell({ workspace: workspaceHandle(new MemoryWorkspace({ "docs/auth.md": "auth flow\n" })) })
    const [error, observation] = await shell.exec("rg auth .")
    expect(error).toBeUndefined()
    expect(observation).toMatchObject({ event: "command_finished", exitCode: 0, stdout: expect.stringContaining("auth flow") })
    await shell.close()
  })

  it("takes a Workspace handle with fs", async () => {
    const shell = useShell({ workspace: { fs: workspaceHandle(new MemoryWorkspace({ "a.md": "a\n" })) } })
    await expect(shell.exec("cat a.md")).resolves.toMatchObject([undefined, { exitCode: 0, stdout: "a\n" }])
  })

  it("mounts the Workspace read-only unless mode is write", async () => {
    const workspace = new MemoryWorkspace({ "a.md": "a\n" })
    const read = useShell({ workspace: workspaceHandle(workspace) })
    expect(read.capabilities.write).toBe(false)
    expect(inspectCapabilities(read.capabilities)?.reasons.write).toContain("mode: \"write\"")
    const [, denied] = await read.exec("echo b > b.md")
    expect(denied?.exitCode).not.toBe(0)
    await expect(workspace.exists("b.md")).resolves.toBe(false)

    const write = useShell({ workspace: workspaceHandle(workspace), mode: "write" })
    expect(write.capabilities.write).toBe(true)
    await expect(write.exec("echo b > b.md")).resolves.toMatchObject([undefined, { exitCode: 0 }])
    await expect(workspace.readFile("b.md")).resolves.toBe("b\n")
  })

  it("reads live directories for globs without scanning the Workspace after writes", async () => {
    const workspace = new MemoryWorkspace({ "out/old.md": "old" })
    const list = vi.spyOn(workspace, "list")
    const shell = useShell({ workspace: workspaceHandle(workspace), mode: "write" })
    const command = "mkdir out/sub && echo a > out/a.md && echo b >> out/a.md && cp out/a.md out/b.md && mv out/b.md out/c.md && rm out/old.md && echo out/*.md && cat out/c.md"
    await expect(shell.exec(command)).resolves.toMatchObject([undefined, { exitCode: 0, stdout: "out/a.md out/c.md\na\nb\n" }])
    await workspace.writeFile("out/external.md", "external")
    await expect(shell.exec("echo out/*.md")).resolves.toMatchObject([undefined, { stdout: "out/a.md out/c.md out/external.md\n" }])
    expect(list.mock.calls.some(([, options]) => options?.recursive)).toBe(false)
    await shell.close()
  })

  it("reports failed writes and keeps failed paths out of globs", async () => {
    const workspace = new MemoryWorkspace({ "old.md": "old" })
    vi.spyOn(workspace, "writeFile").mockRejectedValueOnce(new Error("write denied"))
    const shell = useShell({ workspace: workspaceHandle(workspace), mode: "write" })
    const [error] = await shell.exec("echo a > new.md")
    expect(error?.message).toContain("write denied")
    await expect(shell.exec("echo *.md")).resolves.toMatchObject([undefined, { stdout: "old.md\n" }])
    await shell.close()
  })

  it("keeps a non-zero exit and a policy denial as an observation", async () => {
    const shell = useShell({ workspace: workspaceHandle(new MemoryWorkspace({})), policy: { maxShellCalls: 1 } })
    await expect(shell.exec("cat missing.md")).resolves.toMatchObject([undefined, { event: "command_finished", exitCode: 1 }])
    await expect(shell.exec("pwd")).resolves.toMatchObject([undefined, { event: "policy_denied", exitCode: 126 }])
  })

  it("returns the error of a driver that fails", async () => {
    const failing: ShellDriver = { ...driver, async exec() { throw new Error("driver crashed") } }
    const [error, observation] = await useShell({ driver: failing }).exec("ls")
    expect(observation).toBeUndefined()
    expect(error).toMatchObject({ code: "SHELL_COMMAND_FAILED", cause: expect.objectContaining({ message: "driver crashed" }) })
  })

  it("returns SHELL_OPERATION_UNSUPPORTED for a process on a driver without processes", async () => {
    const shell = useShell({ workspace: workspaceHandle(new MemoryWorkspace({})) })
    expect(shell.capabilities.processes).toBe(false)
    const [error, process] = await shell.startProcess("sleep 10")
    expect(process).toBeUndefined()
    expect(error).toMatchObject({ code: "SHELL_OPERATION_UNSUPPORTED", data: { driver: "just-bash", operation: "processes", reason: inspectCapabilities(shell.capabilities)?.reasons.processes } })
  })

  it("declares the capabilities of each driver with a reason for each false flag", () => {
    const report = inspectCapabilities(useShell({ workspace: workspaceHandle(new MemoryWorkspace({})) }).capabilities)
    expect(report?.driver).toBe("just-bash")
    for (const [key, value] of Object.entries(report?.flags ?? {})) {
      if (value === false) expect(report?.reasons[key], key).toBeTruthy()
    }
    const custom = inspectCapabilities(useShell({ driver }).capabilities)
    expect(custom).toMatchObject({ driver: "custom", flags: { processes: false, streaming: false, write: false } })
    expect(custom?.reasons.processes).toBeTruthy()
  })

  it("takes durations and refuses a bare number", async () => {
    let timeout: number | undefined
    const shell = useShell({ driver: { ...driver, async exec(command, options) { timeout = options?.timeout; return { command, event: "command_finished", exitCode: 0, stderr: "", stdout: "" } } }, policy: { timeout: "30s" } })
    await expect(shell.exec("ls", { timeout: "2s" })).resolves.toMatchObject([undefined, { exitCode: 0 }])
    expect(timeout).toBe(2000)
    const number: unknown = 5000
    const [error] = await shell.exec("ls", { timeout: number as Duration })
    expect(error).toMatchObject({ code: "RUNTIME_DURATION_INVALID" })
    expect(error?.fix).toContain("\"5s\"")
    expect(() => useShell({ driver, policy: { timeout: number as Duration } })).toThrow(expect.objectContaining({ code: "RUNTIME_DURATION_INVALID" }))
  })

  it("times out with a duration", async () => {
    const hanging: ShellDriver = { ...driver, exec: (_command, options) => new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted")))) }
    await expect(useShell({ driver: hanging, policy: { timeout: "20ms" } }).exec("hang")).resolves.toMatchObject([undefined, { event: "command_timed_out", timedOut: true }])
  })

  it("analyzes with a duration timeout", async () => {
    await expect(analyzeShellCommand("echo ok", { timeout: "1s" })).resolves.toMatchObject({ ok: true, commands: ["echo"] })
    const number: unknown = 100
    await expect(analyzeShellCommand("echo ok", { timeout: number as Duration })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("not a duration") })
  })

  it("closes the session", async () => {
    const shell = useShell({ driver })
    await shell.close()
    await expect(shell.exec("ls")).resolves.toMatchObject([undefined, { event: "policy_denied", stderr: expect.stringContaining("closed") }])
  })
})

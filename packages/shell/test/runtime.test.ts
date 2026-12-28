import { setImmediate } from "node:timers/promises"

import { describe, expect, it, vi } from "vitest"
import { createExecutionBudget } from "@vite-hub/runtime/internal/execution-budget"
import { InMemoryFs } from "just-bash"

import {
  analyzeShellCommand,
  useShell,
} from "../src/index.ts"
import { createJustBashDriver } from "../src/providers/just-bash.ts"
import { useShell as usePackagedShell } from "../dist/index.js"
import { MemoryWorkspace } from "./workspace-test-utils.ts"
import { unwrap } from "./unwrap.ts"
import {
  createReadonlyWorkspaceFs,
  createWritableWorkspaceFs,
  runWorkspaceInspectionCommand,
  workspaceMountPoint,
} from "../src/workspace/index.ts"

import type {
  ShellAnalyzeOptions,
  ShellDriver,
  ShellObservation,
  ShellPolicy,
  ShellProcess,
} from "../src/index.ts"
import type {
  ReadonlyShellWorkspace,
} from "../src/workspace/index.ts"

// @ts-expect-error workspace contracts belong to @vite-hub/shell/workspace.
import type { ReadonlyShellWorkspace as RootReadonlyShellWorkspace } from "../src/index.ts"

type _RootReadonlyShellWorkspace = RootReadonlyShellWorkspace

function createReadonlyRuntime(workspace: ReadonlyShellWorkspace, policy?: ShellPolicy) {
  return useShell({
    policy,
    driver: createJustBashDriver({
      commands: ["pwd", "ls", "find", "cat", "head", "tail", "wc", "rg"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
    }),
  })
}

function stoppedProcessObservation(command: string) {
  return { command, event: "command_finished" as const, exitCode: 0, stderr: "", stdout: "" }
}

const okExec: ShellDriver["exec"] = async command => stoppedProcessObservation(command)

function createTestDriver(options: {
  exec?: ShellDriver["exec"]
  startProcess?: ShellDriver["startProcess"]
  streaming?: boolean
  timeoutEnforcedBy?: "provider" | "runtime"
} = {}): ShellDriver {
  return {
    boundary: {
      cwd: true,
      env: true,
      filesystem: { writable: false },
      network: false,
      processes: { background: Boolean(options.startProcess), interactive: false },
      streaming: options.streaming ?? false,
      timeout: { enforcedBy: options.timeoutEnforcedBy ?? "runtime", supported: true },
    },
    exec: options.exec ?? okExec,
    ...(options.startProcess ? { startProcess: options.startProcess } : {}),
  }
}

function createBackgroundDriver(startProcess: NonNullable<ShellDriver["startProcess"]>): ShellDriver {
  return createTestDriver({ startProcess })
}

function createWritableFs(files: Record<string, string | Uint8Array>, options?: Parameters<typeof createWritableWorkspaceFs>[1]) {
  const workspace = new MemoryWorkspace(files)
  return { fs: createWritableWorkspaceFs(workspace, options), workspace }
}

function createWritableRuntime(files: Record<string, string | Uint8Array>, commands: string[]) {
  const { fs, workspace } = createWritableFs(files)
  const runtime = useShell({
    driver: createJustBashDriver({ commands, cwd: workspaceMountPoint, fs }),
  })
  return { fs, runtime, workspace }
}

type JustBashDriverOptions = Parameters<typeof createJustBashDriver>[0]

function createControlledCurlDriver(
  executeSourceRequest: NonNullable<JustBashDriverOptions["networkGrants"]>["executeSourceRequest"],
  options: Omit<JustBashDriverOptions, "fs" | "networkGrants"> = {},
) {
  return createJustBashDriver({
    ...options,
    fs: createReadonlyWorkspaceFs(new MemoryWorkspace({})),
    networkGrants: { executeSourceRequest },
  })
}

function createControlledCurlRuntime(
  executeSourceRequest: NonNullable<JustBashDriverOptions["networkGrants"]>["executeSourceRequest"],
  options: Omit<JustBashDriverOptions, "fs" | "networkGrants"> = {},
  policy?: ShellPolicy,
) {
  return useShell({
    driver: createControlledCurlDriver(executeSourceRequest, options),
    policy,
  })
}

describe.each([
  ["source", useShell],
  ["packaged", usePackagedShell],
] as const)("%s background output limits", (_entry, createRuntime) => {
  it.each([
    { policyLimit: 4, requested: undefined, limit: 4 },
    { policyLimit: 4, requested: 100, limit: 4 },
    { policyLimit: 4, requested: 2, limit: 2 },
    { policyLimit: 4, requested: 0, limit: 0 },
    { policyLimit: undefined, requested: undefined, limit: undefined },
  ])("enforces policy $policyLimit with requested limit $requested", async ({ policyLimit, requested, limit }) => {
    const stdout: string[] = []
    const stderr: string[] = []
    let driverLimit: number | undefined
    const driver = createBackgroundDriver(async (command, options) => {
      driverLimit = options?.maxOutputLength
      options?.onStdout?.("abc")
      options?.onStderr?.("123")
      return {
        id: "worker", command,
        async stop() {
          options?.onStdout?.("defghi")
          options?.onStderr?.("456789")
          return new class implements ShellObservation {
            get command() { return command }
            get event() { return "command_finished" as const }
            get exitCode() { return 0 }
            get stdout() { return "abcdefghi" }
            get stderr() { return "123456789" }
          }()
        },
      }
    })
    const session = createRuntime({ driver, policy: { maxOutputLength: policyLimit } })
    try {
      const process = await unwrap(session.startProcess("worker", {
        maxOutputLength: requested,
        onStdout: value => stdout.push(value),
        onStderr: value => stderr.push(value),
      }))
      const result = await process.stop()
      expect(stdout.join("")).toBe("abcdefghi".slice(0, limit))
      expect(stderr.join("")).toBe("123456789".slice(0, limit))
      expect(driverLimit).toBe(limit)
      expect(result).toMatchObject({ command: "worker", event: "command_finished", exitCode: 0 })
      const suffix = limit === undefined ? "" : `\n[output truncated to ${limit} characters]\n`
      expect(result.stdout).toBe(`${"abcdefghi".slice(0, limit)}${suffix}`)
      expect(result.stderr).toBe(`${"123456789".slice(0, limit)}${suffix}`)
      expect(result.outputTruncated).toBe(limit === undefined ? undefined : true)
      expect(result.maxOutputLength).toBe(limit)
    }
    finally { await session.close() }
  })
})

describe("@vite-hub/shell just-bash runtime", () => {
  it("exposes stable public package subpaths", async () => {
    await expect(import("@vite-hub/shell")).resolves.toMatchObject({
      analyzeShellCommand: expect.any(Function),
      useShell: expect.any(Function),
    })
    await expect(import("@vite-hub/shell/workspace")).resolves.toMatchObject({
      cleanWorkspaceShellPath: expect.any(Function),
      createReadonlyWorkspaceFs: expect.any(Function),
      runWorkspaceInspectionCommand: expect.any(Function),
    })
    await expect(import("@vite-hub/shell/providers/just-bash")).resolves.toMatchObject({
      createJustBashDriver: expect.any(Function),
    })
  })

  it("preserves the receiver of a custom driver analyzer", async () => {
    class StatefulDriver implements ShellDriver {
      #maxInputBytes = 4
      boundary = createBackgroundDriver(async () => { throw new Error("unused") }).boundary
      async exec(command: string) { return stoppedProcessObservation(command) }
      async analyze(command: string, options?: ShellAnalyzeOptions) {
        return analyzeShellCommand(command, { maxInputBytes: this.#maxInputBytes, ...options })
      }
    }
    const session = useShell({ driver: new StatefulDriver() })
    await expect(session.analyze("echo hello")).resolves.toMatchObject({
      error: "Shell command exceeds 4 bytes.",
      ok: false,
    })
    await expect(session.analyze("echo hello", { maxInputBytes: 32 })).resolves.toMatchObject({
      commands: ["echo"],
      ok: true,
    })
  })

  it("uses the built-in analyzer when the driver has none", async () => {
    const driver = createBackgroundDriver(async () => { throw new Error("unused") })
    const session = useShell({ driver })
    await expect(session.analyze("echo hello", { maxInputBytes: 4 })).resolves.toMatchObject({
      error: "Shell command exceeds 4 bytes.",
      ok: false,
    })
  })

  it("creates stateful shell sessions with boundary metadata and one-shot exec sugar", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
    })
    const runtime = createReadonlyRuntime(workspace)

    expect(runtime.boundary).toMatchObject({
      cwd: true,
      filesystem: {
        mountPoint: "/workspace",
        writable: false,
      },
      processes: {
        background: false,
        interactive: false,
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
    })
    await expect(unwrap(runtime.exec("pwd"))).resolves.toMatchObject({
      command: "pwd",
      event: "command_finished",
      stdout: "/workspace\n",
    })

    const session = createReadonlyRuntime(workspace, { maxShellCalls: 1, maxOutputLength: 4 })
    await expect(unwrap(session.exec("cat README.md", { cwd: workspaceMountPoint }))).resolves.toMatchObject({
      outputTruncated: true,
      stdout: "# Do\n[output truncated to 4 characters]\n",
    })
    await expect(unwrap(session.exec("pwd", { cwd: workspaceMountPoint }))).resolves.toMatchObject({
      event: "policy_denied",
      exitCode: 126,
      stderr: expect.stringContaining("command budget exhausted after 1 calls"),
    })
    await expect(unwrap(session.startProcess("sleep 10"))).rejects.toMatchObject({ code: "SHELL_OPERATION_UNSUPPORTED" })
    await expect(session.close()).resolves.toBeUndefined()
  })

  it("bounds streaming callbacks for limited sessions", async () => {
    const stdout: string[] = []
    const stderr: string[] = []
    const runtime = useShell({
      policy: { maxOutputLength: 4 },
      driver: createTestDriver({
        streaming: true,
        async exec(_command, options) {
          options?.onStdout?.("abcdef")
          options?.onStdout?.("ghi")
          options?.onStderr?.("123456")
          return { event: "command_finished", exitCode: 0, stderr: "123456", stdout: "abcdefghi" }
        },
      }),
    })
    await runtime.exec("echo", {
      onStdout: value => stdout.push(value),
      onStderr: value => stderr.push(value),
    })
    expect(stdout.join("")).toBe("abcd")
    expect(stderr.join("")).toBe("1234")
  })

  it("charges both Just Bash streams once before the driver truncates them", async () => {
    const budget = createExecutionBudget()
    const workspace = new MemoryWorkspace({ "data.txt": "é😀".repeat(50) })
    const runtime = createReadonlyRuntime(workspace, { maxOutputLength: 1 })

    await expect(unwrap(runtime.exec("cat data.txt; cat data.txt >&2", { budget }))).resolves.toMatchObject({
      outputTruncated: true,
      stdout: "é\n[output truncated to 1 characters]\n",
      stderr: "é\n[output truncated to 1 characters]\n",
    })
    expect(budget.snapshot().usage.outputBytes).toBe(600)
  })

  it("charges the full UTF-8 output of both streams before truncation", async () => {
    const budget = createExecutionBudget()
    const runtime = useShell({
      policy: { maxOutputLength: 1 },
      driver: createTestDriver({
        async exec() { return { ...stoppedProcessObservation("é"), stdout: "a😀", stderr: "\uD800" } },
      }),
    })

    await expect(unwrap(runtime.exec("é", { budget }))).resolves.toMatchObject({ outputTruncated: true })
    expect(budget.snapshot().usage).toMatchObject({ inputBytes: 2, outputBytes: 8 })
  })

  it.each([
    { maxOutputLength: undefined, stderr: "error-message", stdout: "output-message", limit: 100 },
    { maxOutputLength: Number.POSITIVE_INFINITY, stderr: "error-message", stdout: "output-message", limit: 100 },
    { maxOutputLength: 0, stderr: "\n[output truncated to 0 characters]\n", stdout: "\n[output truncated to 0 characters]\n", limit: 0 },
    { maxOutputLength: -1, stderr: "\n[output truncated to 0 characters]\n", stdout: "\n[output truncated to 0 characters]\n", limit: 0 },
    { maxOutputLength: Number.NaN, stderr: "\n[output truncated to 0 characters]\n", stdout: "\n[output truncated to 0 characters]\n", limit: 0 },
    { maxOutputLength: 4, stderr: "erro\n[output truncated to 4 characters]\n", stdout: "outp\n[output truncated to 4 characters]\n", limit: 4 },
  ])("retains class-based observations with max output length $maxOutputLength", async ({ maxOutputLength, stderr, stdout, limit }) => {
    class DriverObservation implements ShellObservation {
      get command() { return "report" }
      get cwd() { return "/workspace" }
      get durationMs() { return 12 }
      get event() { return "command_finished" as const }
      get exitCode() { return 3 }
      get stderr() { return "error-message" }
      get stdout() { return "output-message" }
      get timedOut() { return false }
      get maxOutputLength() { return 100 }
      get outputTruncated() { return true }
      get workspaceGuardrail() { return { kind: "no_match" as const, path: "docs" } }
    }
    const runtime = useShell({
      policy: { maxOutputLength },
      driver: createTestDriver({
        async exec() { return new DriverObservation() },
      }),
    })

    await expect(unwrap(runtime.exec("run-report"))).resolves.toMatchObject({
      command: "report",
      cwd: "/workspace",
      durationMs: 12,
      event: "command_finished",
      exitCode: 3,
      stderr,
      stdout,
      timedOut: false,
      maxOutputLength: limit,
      outputTruncated: true,
      workspaceGuardrail: { kind: "no_match", path: "docs" },
    })
  })

  it("retains class-based background process metadata for inspection", async () => {
    class BackgroundProcess implements ShellProcess {
      #command = "worker"
      get id() { return "process-1" }
      get command() { return this.#command }
      get cwd() { return "/workspace" }
      async stop() { return stoppedProcessObservation(this.#command) }
    }
    const process = new BackgroundProcess()
    const stop = vi.spyOn(process, "stop")
    const session = useShell({ driver: createBackgroundDriver(async () => process) })

    const tracked = await unwrap(session.startProcess("worker"))

    expect(tracked).toMatchObject({ id: "process-1", command: "worker", cwd: "/workspace" })
    expect(await session.listProcesses()).toEqual([tracked])
    await session.close()
    expect(stop).toHaveBeenCalledOnce()
  })

  it("keeps process cleanup available when a metadata getter throws", async () => {
    const metadataError = new Error("process metadata unavailable")
    const stop = vi.fn(async () => stoppedProcessObservation("worker"))
    const process: ShellProcess = {
      get id(): string { throw metadataError },
      command: "worker",
      stop,
    }
    const session = useShell({ driver: createBackgroundDriver(async () => process) })

    const tracked = await unwrap(session.startProcess("worker"))

    expect(() => tracked.id).toThrow(metadataError)
    expect((await session.listProcesses())[0]).toBe(tracked)
    await expect(session.close()).resolves.toBeUndefined()
    expect(stop).toHaveBeenCalledOnce()
    expect(await session.listProcesses()).toHaveLength(0)
  })

  it("disposes a pending process without reading its metadata", async () => {
    let release!: (process: ShellProcess) => void
    const stop = vi.fn(async () => stoppedProcessObservation("worker"))
    const process: ShellProcess = {
      get id(): string { throw new Error("process metadata unavailable") },
      command: "worker",
      stop,
    }
    const driver = createBackgroundDriver(() => new Promise(resolve => { release = resolve }))
    const session = useShell({ driver })
    const starting = unwrap(session.startProcess("worker"))
    const disposing = session.close()
    const rejected = expect(starting).rejects.toThrow("Shell session is closed")

    release(process)

    await expect(disposing).resolves.toBeUndefined()
    await rejected
    expect(stop).toHaveBeenCalledOnce()
  })

  it("applies Just Bash execution limits copied at driver creation", async () => {
    const loop = "i=0; while [ $i -lt 100 ]; do i=$((i+1)); done; echo $i"
    const fs = createReadonlyWorkspaceFs(new MemoryWorkspace({}))
    const executionLimits = { maxLoopIterations: 10 }
    const limited = useShell({ driver: createJustBashDriver({ executionLimits, fs }) })
    executionLimits.maxLoopIterations = 1_000

    await expect(unwrap(limited.exec(loop))).resolves.toMatchObject({
      exitCode: 126,
      stderr: expect.stringContaining("too many iterations (10)"),
    })
    await expect(unwrap(useShell({ driver: createJustBashDriver({ fs }) }).exec(loop))).resolves.toMatchObject({
      exitCode: 0,
      stdout: "100\n",
    })
  })

  it("passes exec stdin to Just Bash commands", async () => {
    const runtime = useShell({
      driver: createJustBashDriver({ fs: createReadonlyWorkspaceFs(new MemoryWorkspace({})) }),
    })

    await expect(unwrap(runtime.exec("jq -r .name", { stdin: "{\"name\":\"vitehub\"}" }))).resolves.toMatchObject({
      exitCode: 0,
      stdout: "vitehub\n",
    })
    await expect(unwrap(runtime.exec("wc -l", { stdin: "a\nb\n" }))).resolves.toMatchObject({
      exitCode: 0,
      stdout: expect.stringMatching(/^\s*2\n$/),
    })
  })

  it.each([{ commands: ["curl"] }, { commands: undefined }])("runs controlled curl through the just-bash driver network boundary with commands $commands", async ({ commands }) => {
    const executeSourceRequest = vi.fn(async () => ({ content: "ok\n" }))
    const runtime = createControlledCurlRuntime(executeSourceRequest, { commands })

    expect(runtime.boundary.network).toBe(true)
    await expect(unwrap(runtime.exec("curl -d '{\"region\":\"eu\"}' https://portal.example.com/runtime/inventory-health"))).resolves.toMatchObject({
      cwd: workspaceMountPoint,
      event: "command_finished",
      exitCode: 0,
      stdout: "ok\n",
    })
    expect(executeSourceRequest).toHaveBeenCalledWith({
      body: { region: "eu" },
      method: "POST",
      url: "https://portal.example.com/runtime/inventory-health",
    })
  })

  it.each([
    {
      name: "without Shell limits",
      executionLimits: {},
      execOptions: {},
      expected: { event: "command_finished", exitCode: 0, outputTruncated: false, stdout: "éé" },
    },
    {
      name: "with a Shell character limit",
      executionLimits: {},
      execOptions: { maxOutputLength: 1, timeout: 20 },
      expected: { event: "command_finished", exitCode: 0, outputTruncated: true, stdout: "é\n[output truncated to 1 characters]\n" },
    },
    {
      name: "with a Shell timeout",
      executionLimits: {},
      execOptions: { timeout: 5 },
      expected: { event: "command_timed_out", exitCode: null, timedOut: true, stdout: "" },
    },
    {
      name: "with an expired Shell deadline",
      executionLimits: {},
      execOptions: { timeout: -1 },
      expected: { event: "command_timed_out", exitCode: null, timedOut: true, stdout: "" },
    },
    {
      name: "with an interpreter byte limit",
      executionLimits: { maxOutputSize: 1 },
      execOptions: {},
      expected: { event: "command_finished", exitCode: 126, stderr: expect.stringContaining("executionLimits.maxOutputSize"), stdout: "" },
    },
    {
      name: "with an interpreter deadline",
      executionLimits: { maxExecutionTimeMs: 1 },
      execOptions: {},
      expected: { event: "command_finished", exitCode: 124, stderr: expect.stringContaining("execution deadline"), stdout: "" },
    },
  ])("applies interpreter and Shell controls to controlled curl $name", async ({ executionLimits, execOptions, expected }) => {
    await import("just-bash/browser")
    vi.useFakeTimers()
    try {
      const executeSourceRequest = vi.fn(async (input: { signal?: AbortSignal }) => {
        await new Promise(resolve => setTimeout(resolve, 10))
        input.signal?.throwIfAborted()
        return { content: "éé" }
      })
      const driver = createControlledCurlDriver(executeSourceRequest, {
        executionLimitProfile: "hardened",
        executionLimits,
      })

      const pending = driver.exec("curl https://portal.example.com/action", execOptions)
      await vi.advanceTimersByTimeAsync(10)

      await expect(pending).resolves.toMatchObject(expected)
      expect(executeSourceRequest).toHaveBeenCalledOnce()
      if (execOptions.timeout === 5 || execOptions.timeout === -1 || executionLimits.maxExecutionTimeMs !== undefined) {
        expect(executeSourceRequest.mock.calls[0]![0].signal?.aborted).toBe(true)
      }
    }
    finally {
      vi.useRealTimers()
    }
  })

  it("bounds controlled Source output before it reaches the Shell observation", async () => {
    const executeSourceRequest = vi.fn(async () => ({ content: "0123456789" }))
    const driver = createControlledCurlDriver(executeSourceRequest, { commands: ["curl"] })
    const runtime = useShell({
      policy: { maxOutputLength: 4 },
      driver,
    })

    await expect(unwrap(runtime.exec("curl https://portal.example.com/action"))).resolves.toMatchObject({
      event: "command_finished",
      outputTruncated: true,
      stdout: "0123\n[output truncated to 4 characters]\n",
    })
    await expect(driver.exec("curl https://portal.example.com/action", { maxOutputLength: 4 })).resolves.toMatchObject({
      maxOutputLength: 4,
      outputTruncated: true,
    })
  })

  it("forwards Shell cancellation to a controlled Source request", async () => {
    const controller = new AbortController()
    const executeSourceRequest = vi.fn(async (input: { signal?: AbortSignal }) => {
      await new Promise<void>((resolve, reject) => {
        input.signal?.addEventListener("abort", () => reject(input.signal?.reason), { once: true })
        if (input.signal?.aborted) reject(input.signal.reason)
      })
      return { content: "never" }
    })
    const runtime = createControlledCurlRuntime(executeSourceRequest, { commands: ["curl"] })

    const pending = unwrap(runtime.exec("curl https://portal.example.com/action", { signal: controller.signal }))
    await vi.waitFor(() => expect(executeSourceRequest).toHaveBeenCalledOnce())
    controller.abort(new Error("request disconnected"))
    await expect(pending).rejects.toThrow("request disconnected")
  })

  it("preserves cancellation during Source request startup", async () => {
    const controller = new AbortController()
    const reason = new Error("cancelled during startup")
    const driver = createControlledCurlDriver(
      () => {
        controller.abort(reason)
        return new Promise(() => {})
      },
      { commands: ["curl"] },
    )

    await expect(driver.exec("curl https://portal.example.com/action", {
      signal: controller.signal,
      timeout: 100,
    })).rejects.toBe(reason)
  })

  it("runs controlled curl inside pipelines and command substitution", async () => {
    const executeSourceRequest = vi.fn(async () => ({ content: "{\"status\":\"green\"}\n" }))
    const runtime = createControlledCurlRuntime(executeSourceRequest, { cwd: workspaceMountPoint })

    await expect(unwrap(runtime.exec("curl -s https://portal.example.com/runtime/health | jq -r .status"))).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "green\n",
    })
    await expect(unwrap(runtime.exec("echo \"status=$(curl https://portal.example.com/runtime/health | jq -r .status)\""))).resolves.toMatchObject({
      event: "command_finished",
      exitCode: 0,
      stdout: "status=green\n",
    })
    expect(executeSourceRequest).toHaveBeenCalledTimes(2)
  })

  it("reports a denied controlled curl inside a pipeline as a policy denial", async () => {
    const executeSourceRequest = vi.fn(async () => ({ content: "private" }))
    const runtime = createControlledCurlRuntime(executeSourceRequest)

    await expect(unwrap(runtime.exec("curl -H 'Authorization: x' https://portal.example.com/action | cat"))).resolves.toMatchObject({
      event: "policy_denied",
      stdout: expect.stringContaining("Controlled curl request was not run"),
    })
    expect(executeSourceRequest).not.toHaveBeenCalled()
  })

  it.each([{ commands: [] }, { commands: ["cat"] }])("rejects controlled curl when commands $commands do not permit it", async ({ commands }) => {
    const executeSourceRequest = vi.fn(async () => ({ content: "private" }))
    const runtime = createControlledCurlRuntime(executeSourceRequest, { commands })

    expect(runtime.boundary.network).toBe(false)
    await expect(unwrap(runtime.exec("curl -X POST https://portal.example.com/action"))).resolves.toMatchObject({
      cwd: workspaceMountPoint,
      event: "policy_denied",
      exitCode: 126,
      stderr: expect.stringContaining("not in the permitted commands"),
    })
    expect(executeSourceRequest).not.toHaveBeenCalled()
  })

  it.each([true, false])("preserves the command policy after caller mutation when curl is permitted: %s", async (permitted) => {
    const commands = permitted ? ["curl", "echo"] : ["cat"]
    const executeSourceRequest = vi.fn(async () => ({ content: "ok\n" }))
    const options = {
      commands,
      fs: createReadonlyWorkspaceFs(new MemoryWorkspace({})),
      networkGrants: { executeSourceRequest },
    }
    const runtime = useShell({ driver: createJustBashDriver(options) })

    commands.splice(0, commands.length, ...(permitted ? ["cat"] : ["curl", "echo"]))
    options.commands = commands.slice()

    expect(runtime.boundary.network).toBe(permitted)
    await expect(unwrap(runtime.exec("curl https://portal.example.com/action"))).resolves.toMatchObject({
      event: permitted ? "command_finished" : "policy_denied",
      exitCode: permitted ? 0 : 126,
    })
    expect(executeSourceRequest).toHaveBeenCalledTimes(permitted ? 1 : 0)
    const echo = await unwrap(runtime.exec("echo hello"))
    if (permitted) expect(echo).toMatchObject({ exitCode: 0, stdout: "hello\n" })
    else expect(echo.exitCode).not.toBe(0)
  })

  it("unregisters stopped long-running processes from session state", async () => {
    const stops = new Map<string, ReturnType<typeof vi.fn>>()
    const driver = createBackgroundDriver(async (command: string): Promise<ShellProcess> => {
      const stop = vi.fn(async () => stoppedProcessObservation(command))
      stops.set(command, stop)
      return { command, id: command, stop }
    })
    const session = useShell({ driver, policy: { maxProcesses: 1 } })

    const first = await unwrap(session.startProcess("one"))
    expect(await session.listProcesses()).toHaveLength(1)
    await expect(unwrap(session.startProcess("two"))).rejects.toThrow("process budget exhausted after 1 processes")

    await expect(first.stop()).resolves.toMatchObject({ exitCode: 0 })
    await expect(first.stop()).resolves.toMatchObject({ exitCode: 0 })
    expect(stops.get("one")).toHaveBeenCalledOnce()
    expect(await session.listProcesses()).toHaveLength(0)
    await expect(unwrap(session.startProcess("two"))).resolves.toMatchObject({ id: "two" })
    await expect(session.close()).resolves.toBeUndefined()
    await expect(session.close()).resolves.toBeUndefined()
    expect(stops.get("two")).toHaveBeenCalledOnce()
    expect(await session.listProcesses()).toHaveLength(0)
    await expect(unwrap(session.startProcess("three"))).rejects.toThrow("Shell session is closed")
  })

  it("reserves process budget while starts are pending", async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const driver = createBackgroundDriver(async (command: string): Promise<ShellProcess> => {
      await gate
      return { command, id: command, async stop() { return stoppedProcessObservation(command) } }
    })
    const session = useShell({ driver, policy: { maxProcesses: 1 } })
    const first = unwrap(session.startProcess("one"))
    await expect(unwrap(session.startProcess("two"))).rejects.toThrow("process budget exhausted after 1 processes")
    release()
    await expect(first).resolves.toMatchObject({ id: "one" })
    await session.close()
  })

  it("returns background-process cleanup failures without FiberFailure", async () => {
    const firstError = new Error("first stop failed")
    const secondError = new Error("second stop failed")
    const driver = createBackgroundDriver(async (command: string): Promise<ShellProcess> => ({
      command,
      id: command,
      async stop() {
        if (command === "one") throw firstError
        if (command === "two") throw secondError
        return stoppedProcessObservation(command)
      },
    }))
    const session = useShell({ driver })

    await unwrap(session.startProcess("one"))
    await unwrap(session.startProcess("two"))
    const failure = await session.close().catch(error => error) as AggregateError

    expect(failure).toBeInstanceOf(AggregateError)
    expect(failure.errors).toEqual([secondError, firstError])
    expect(failure.name).not.toBe("FiberFailure")
    expect(await session.listProcesses()).toHaveLength(2)
  })

  it("keeps failed process cleanup retryable while coalescing each attempt", async () => {
    const firstError = new Error("first stop failed")
    const secondError = new Error("second stop failed")
    const stop = vi.fn()
      .mockRejectedValueOnce(firstError)
      .mockRejectedValueOnce(secondError)
      .mockResolvedValue(stoppedProcessObservation("retryable"))
    const driver = createBackgroundDriver(async (): Promise<ShellProcess> => ({
      command: "retryable",
      id: "retryable",
      stop,
    }))
    const session = useShell({ driver })
    const process = await unwrap(session.startProcess("retryable"))

    const firstStop = process.stop()
    const concurrentStop = process.stop()
    expect(firstStop).toBe(concurrentStop)
    await expect(firstStop).rejects.toBe(firstError)
    await expect(concurrentStop).rejects.toBe(firstError)
    expect(stop).toHaveBeenCalledOnce()
    expect(await session.listProcesses()).toEqual([process])

    const firstDispose = session.close()
    const concurrentDispose = session.close()
    expect(firstDispose).toBe(concurrentDispose)
    await expect(firstDispose).rejects.toBe(secondError)
    await expect(concurrentDispose).rejects.toBe(secondError)
    expect(stop).toHaveBeenCalledTimes(2)
    expect(await session.listProcesses()).toEqual([process])

    await expect(session.close()).resolves.toBeUndefined()
    expect(stop).toHaveBeenCalledTimes(3)
    expect(await session.listProcesses()).toHaveLength(0)
  })

  it("waits for a process that resolves after disposal and stops it once", async () => {
    let resolveProcess: ((process: ShellProcess) => void) | undefined
    let resolveStop: (() => void) | undefined
    const stop = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        resolveStop = resolve
      })
      return stoppedProcessObservation("late")
    })
    const driver = createBackgroundDriver(() => new Promise(resolve => {
      resolveProcess = resolve
    }))
    const session = useShell({ driver })
    const starting = unwrap(session.startProcess("late"))
    const disposing = session.close()

    resolveProcess?.({ command: "late", id: "late", stop })
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce())
    let disposed = false
    void disposing.then(() => {
      disposed = true
    })
    await Promise.resolve()
    expect(disposed).toBe(false)
    resolveStop?.()

    await expect(disposing).resolves.toBeUndefined()
    await expect(starting).rejects.toThrow("Shell session is closed")
    expect(stop).toHaveBeenCalledOnce()
  })

  it("executes workspace inspection commands", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
      "models/customers.sql": "select * from customers\n",
      "models/orders.sql": "select * from orders\nwhere id is not null\n",
    })
    const runtime = createReadonlyRuntime(workspace)

    await expect(unwrap(runtime.exec("pwd"))).resolves.toMatchObject({ exitCode: 0, stdout: "/workspace\n" })
    await expect(unwrap(runtime.exec("ls models"))).resolves.toMatchObject({ exitCode: 0, stdout: "customers.sql\norders.sql\n" })
    await expect(unwrap(runtime.exec("find . -name '*.sql'"))).resolves.toMatchObject({
      exitCode: 0,
      stdout: "./models/customers.sql\n./models/orders.sql\n",
    })
    await expect(unwrap(runtime.exec("cat README.md"))).resolves.toMatchObject({ exitCode: 0, stdout: "# Docs\n" })
    await expect(unwrap(runtime.exec("head -n 1 models/orders.sql"))).resolves.toMatchObject({ exitCode: 0, stdout: "select * from orders\n" })
    await expect(unwrap(runtime.exec("tail -n 1 models/orders.sql"))).resolves.toMatchObject({ exitCode: 0, stdout: "where id is not null\n" })
    await expect(unwrap(runtime.exec("wc -l models/orders.sql"))).resolves.toMatchObject({ exitCode: 0, stdout: "2 models/orders.sql\n" })
    await expect(unwrap(runtime.exec("rg orders models"))).resolves.toMatchObject({ exitCode: 0, stdout: "models/orders.sql:1:select * from orders\n" })
  })

  it.each([
    { maxOutputLength: undefined, stdout: "# Docs\n" },
    { maxOutputLength: Number.POSITIVE_INFINITY, stdout: "# Docs\n" },
    { maxOutputLength: Number.NaN, stdout: "\n[output truncated to 0 characters]\n" },
    { maxOutputLength: -1, stdout: "\n[output truncated to 0 characters]\n" },
    { maxOutputLength: 4.9, stdout: "# Do\n[output truncated to 4 characters]\n" },
  ])("bounds workspace inspection output with max output length $maxOutputLength", async ({ maxOutputLength, stdout }) => {
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n" })

    await expect(runWorkspaceInspectionCommand(workspace, "cat README.md", {
      commands: ["cat"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
      maxOutputLength,
    })).resolves.toMatchObject({ exitCode: 0, stdout })
  })

  it("rejects broad root searches before they can time out", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
      "models/customers.sql": "select * from customers\n",
    })
    const fs = createReadonlyWorkspaceFs(workspace)

    await expect(runWorkspaceInspectionCommand(workspace, "rg customers .", {
      commands: ["rg"],
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({
      event: "policy_denied",
      exitCode: 126,
      stderr: expect.stringContaining("Workspace root search is too broad"),
      stdout: expect.stringContaining("Workspace search is too broad"),
      workspaceGuardrail: { kind: "broad_search" },
    })
    await expect(runWorkspaceInspectionCommand(workspace, "rg customers models", {
      commands: ["rg"],
      cwd: workspaceMountPoint,
      fs,
    })).resolves.toMatchObject({
      exitCode: 0,
      stdout: "models/customers.sql:1:select * from customers\n",
    })
  })

  it("rejects traversal and mutations on the read-only filesystem", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
    })
    const runtime = createReadonlyRuntime(workspace)

    await expect(unwrap(runtime.exec("cat ../README.md"))).resolves.toMatchObject({
      exitCode: 1,
      stderr: "cat: ../README.md: No such file or directory\n",
    })
    await expect(unwrap(runtime.exec("rm README.md"))).resolves.toMatchObject({
      exitCode: 127,
      stderr: "bash: rm: command not found\n",
    })
  })

  it("keeps resolved paths inside the workspace mount after normalization", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
    })
    const fs = createReadonlyWorkspaceFs(workspace)

    expect(fs.resolvePath("/workspace/models", "../README.md")).toBe("/workspace/README.md")
    expect(() => fs.resolvePath("/workspace/../outside", ".")).toThrow("[vitehub] Workspace path escapes the workspace root")
    expect(() => fs.resolvePath("/workspace/models", "../../outside")).toThrow("[vitehub] Workspace path escapes the workspace root")
  })

  it("executes real shell pipelines, redirects, chaining, and multiline scripts", async () => {
    const { runtime } = createWritableRuntime(
      { "README.md": "# Docs\n" },
      ["cat", "echo", "grep", "head", "mkdir", "printf", "test", "tr"],
    )

    await expect(unwrap(runtime.exec("echo hello | tr a-z A-Z"))).resolves.toMatchObject({ exitCode: 0, stdout: "HELLO\n" })
    await expect(unwrap(runtime.exec("printf 'a\\nb\\n' | grep b"))).resolves.toMatchObject({ exitCode: 0, stdout: "b\n" })
    await expect(unwrap(runtime.exec("mkdir -p tmp && echo ok > tmp/out && cat tmp/out"))).resolves.toMatchObject({ exitCode: 0, stdout: "ok\n" })
    await expect(unwrap(runtime.exec("if test -f tmp/out\nthen\ncat tmp/out\nfi"))).resolves.toMatchObject({ exitCode: 0, stdout: "ok\n" })
  })

  it("copies and moves files and directories to new Workspace paths with cp and mv", async () => {
    const { runtime, workspace } = createWritableRuntime(
      { "a.txt": "a", "dir/x.txt": "x", "dir2/y.txt": "y" },
      ["cp", "mv"],
    )

    for (const command of ["cp a.txt b.txt", "mv b.txt c.txt", "cp -r dir copy", "mv dir2 moved", "cp a.txt dir", "mv c.txt dir/"]) {
      await expect(unwrap(runtime.exec(command)), command).resolves.toMatchObject({ exitCode: 0, stderr: "" })
    }
    expect((await workspace.list("", { recursive: true })).map(entry => entry.path).sort()).toEqual(["a.txt", "copy", "copy/x.txt", "dir", "dir/a.txt", "dir/c.txt", "dir/x.txt", "moved", "moved/y.txt"])
    await expect(unwrap(runtime.exec("cp -r dir dir/inner"))).resolves.toMatchObject({ exitCode: 1, stderr: expect.stringContaining("into itself") })
    await expect(unwrap(runtime.exec("cp missing.txt other.txt"))).resolves.toMatchObject({ exitCode: 1, stderr: "cp: cannot stat 'missing.txt': No such file or directory\n" })
    await expect(workspace.exists("dir/inner")).resolves.toBe(false)
    await expect(workspace.exists("other.txt")).resolves.toBe(false)
  })

  it("rejects cp and mv of a file into a missing directory without changing the Workspace", async () => {
    const { runtime, workspace } = createWritableRuntime(
      { "a.txt": "a", "dir/x.txt": "x", "dir2/y.txt": "y" },
      ["cp", "mv"],
    )

    for (const command of ["cp a.txt missing/", "mv a.txt gone/"]) {
      await expect(unwrap(runtime.exec(command)), command).resolves.toMatchObject({ exitCode: 1, stderr: expect.stringContaining("not a directory") })
    }
    for (const command of ["cp -r dir newdir/", "mv dir2 moved/"]) {
      await expect(unwrap(runtime.exec(command)), command).resolves.toMatchObject({ exitCode: 0, stderr: "" })
    }
    expect((await workspace.list("", { recursive: true })).map(entry => entry.path).sort()).toEqual(["a.txt", "dir", "dir/x.txt", "moved", "moved/y.txt", "newdir", "newdir/x.txt"])
  })

  it("keeps a Workspace registration failure instead of reporting a missing path", async () => {
    const workspace = new MemoryWorkspace({ "a.txt": "a" })
    vi.spyOn(workspace, "stat").mockRejectedValueOnce(Object.assign(new Error("[vitehub] Workspace \"docs\" is not registered."), { code: "WORKSPACE_NOT_FOUND" }))
    vi.spyOn(workspace, "exists").mockResolvedValueOnce(false)
    await expect(createWritableWorkspaceFs(workspace).stat("/workspace/a.txt")).rejects.toThrow("is not registered")
  })

  it("keeps a Workspace stat failure for a path that exists", async () => {
    const workspace = new MemoryWorkspace({ "a.txt": "a" })
    vi.spyOn(workspace, "stat").mockRejectedValueOnce(new Error("store offline"))
    await expect(createWritableWorkspaceFs(workspace).stat("/workspace/a.txt")).rejects.toThrow("store offline")
  })

  it("keeps yq XML conversion unavailable in the portable driver", async () => {
    const workspace = new MemoryWorkspace({
      "input.xml": `<?xml version="1.0"?>
<!DOCTYPE root [<!ENTITY a "x">]>
<!DOCTYPE root [<!ENTITY b "&a;&a;">]>
<root>&b;</root>
`,
    })
    const runtime = useShell({
      driver: createJustBashDriver({
        commands: ["yq"],
        cwd: workspaceMountPoint,
        fs: createReadonlyWorkspaceFs(workspace),
      }),
    })

    await expect(unwrap(runtime.exec("yq -p xml -o json '.' input.xml"))).resolves.toMatchObject({
      exitCode: 127,
      stderr: expect.stringContaining("yq: command not available in browser environments"),
      stdout: "",
    })
  })

  it("refreshes paths again when mutations finish during a listing", async () => {
    const workspace = new MemoryWorkspace({ "old.md": "old" })
    const fs = createWritableWorkspaceFs(workspace)
    let startListing!: () => void
    let releaseListing!: () => void
    const started = new Promise<void>((resolve) => { startListing = resolve })
    const release = new Promise<void>((resolve) => { releaseListing = resolve })
    const list = workspace.list.bind(workspace)
    vi.spyOn(workspace, "list").mockImplementationOnce(async (...args) => {
      const snapshot = await list(...args)
      startListing()
      await release
      return snapshot
    })

    const first = fs.writeFile("/workspace/first.md", "first")
    await started
    const second = fs.writeFile("/workspace/second.md", "second")
    const removal = fs.rm("/workspace/old.md")
    await expect(workspace.exists("second.md")).resolves.toBe(true)
    await expect(workspace.exists("old.md")).resolves.toBe(false)
    releaseListing()
    await Promise.all([first, second, removal])

    expect(fs.getAllPaths()).toEqual(["/workspace", "/workspace/first.md", "/workspace/second.md"])
    expect(await fs.readdir("/workspace")).toEqual(["first.md", "second.md"])
  })

  it("can refresh paths after a listing fails", async () => {
    const workspace = new MemoryWorkspace({})
    const fs = createWritableWorkspaceFs(workspace)
    vi.spyOn(workspace, "list").mockRejectedValueOnce(new Error("listing failed"))
    await expect(fs.writeFile("/workspace/first.md", "first")).rejects.toThrow("listing failed")
    await fs.writeFile("/workspace/second.md", "second")
    expect(fs.getAllPaths()).toEqual(["/workspace", "/workspace/first.md", "/workspace/second.md"])
  })

  it("rebuilds the incremental index after a failed refresh", async () => {
    const workspace = new MemoryWorkspace({ "old.md": "old" })
    const fs = createWritableWorkspaceFs(workspace, { incrementalPathIndex: true })
    vi.spyOn(workspace, "list").mockRejectedValueOnce(new Error("listing failed"))
    await expect(fs.rm("/workspace/old.md")).rejects.toThrow("listing failed")
    await fs.writeFile("/workspace/first.md", "first")
    await fs.writeFile("/workspace/second.md", "second")
    expect(fs.getAllPaths()).toEqual(["/workspace", "/workspace/first.md", "/workspace/second.md"])
  })

  it("keeps files recreated during removal when indexing incrementally", async () => {
    const workspace = new MemoryWorkspace({})
    const fs = createWritableWorkspaceFs(workspace, { incrementalPathIndex: true })
    await fs.writeFile("/workspace/file.txt", "old")
    const remove = workspace.rm.bind(workspace)
    vi.spyOn(workspace, "rm").mockImplementationOnce(async path => {
      await remove(path)
      await fs.writeFile("/workspace/file.txt", "new")
    })
    await fs.rm("/workspace/file.txt")
    expect(fs.getAllPaths()).toContain("/workspace/file.txt")
    expect(await fs.readFile("/workspace/file.txt")).toBe("new")
  })

  it("keeps removals during a copy when indexing incrementally", async () => {
    const workspace = new MemoryWorkspace({ "src/file.txt": "copy" })
    const fs = createWritableWorkspaceFs(workspace, { incrementalPathIndex: true })
    await fs.writeFile("/workspace/warm.txt", "warm")
    const write = workspace.writeFile.bind(workspace)
    vi.spyOn(workspace, "writeFile").mockImplementationOnce(async (path, content) => {
      await write(path, content)
      await fs.rm(`/workspace/${path}`)
    })
    await fs.cp("/workspace/src", "/workspace/dest", { recursive: true })
    expect(fs.getAllPaths()).not.toContain("/workspace/dest/file.txt")
    expect(fs.getAllPaths()).toContain("/workspace/dest")
  })

  it("updates the path index incrementally across rm, cp, and mv without full workspace rescans", async () => {
    const initial: Record<string, string> = {
      "nested/a/file-1.txt": "one",
      "nested/a/sub/file-2.txt": "two",
      "nested-keep/stay.txt": "stay",
      "ancestor/b/b/file.txt": "overlap",
    }
    for (let index = 0; index < 200; index++) {
      initial[`bulk/dir-${index % 10}/item-${index}.txt`] = `item-${index}`
    }
    const workspace = new MemoryWorkspace(initial)
    const listSpy = vi.spyOn(workspace, "list")
    const fs = createWritableWorkspaceFs(workspace, { incrementalPathIndex: true })

    await fs.writeFile("/workspace/warm.txt", "warm")
    listSpy.mockClear()

    await fs.cp("/workspace/nested/a/file-1.txt", "/workspace/copied-single.txt")
    await fs.mv("/workspace/copied-single.txt", "/workspace/moved/single.txt")
    await fs.rm("/workspace/moved/single.txt")
    expect(listSpy).not.toHaveBeenCalled()

    await fs.cp("/workspace/nested", "/workspace/copied-tree", { recursive: true })
    await fs.mv("/workspace/copied-tree", "/workspace/moved-tree")
    await fs.rm("/workspace/nested", { recursive: true })
    await expect(fs.mv("/workspace/ancestor/b", "/workspace/ancestor")).rejects.toThrow("ancestor")
    expect(await fs.readFile("/workspace/ancestor/b/b/file.txt")).toBe("overlap")
    expect(fs.getAllPaths()).toContain("/workspace/ancestor/b/b/file.txt")
    expect(fs.getAllPaths()).not.toContain("/workspace/ancestor/b/file.txt")
    const fullScans = listSpy.mock.calls.filter(([path, options]) => path === "" && options?.recursive === true)
    expect(fullScans).toHaveLength(0)

    const expectedEntries = await workspace.list("", { recursive: true })
    const expectedPaths = [
      "/workspace",
      ...expectedEntries.map(entry => `/workspace/${entry.path}`).sort((left, right) => left.localeCompare(right)),
    ]
    expect(fs.getAllPaths()).toEqual(expectedPaths)
    expect(fs.getAllPaths()).toContain("/workspace/nested-keep/stay.txt")
    expect(fs.getAllPaths()).toContain("/workspace/moved-tree/a/sub/file-2.txt")
    expect(fs.getAllPaths()).not.toContain("/workspace/nested")
    expect(fs.getAllPaths()).not.toContain("/workspace/nested/a/file-1.txt")
  })

  it("updates the path index incrementally across serial writes and appends without re-listing", async () => {
    const workspace = new MemoryWorkspace({ "seed/existing.txt": "hello" })
    const listSpy = vi.spyOn(workspace, "list")
    const fs = createWritableWorkspaceFs(workspace, { incrementalPathIndex: true })
    for (let index = 0; index < 100; index++) {
      await fs.writeFile(`/workspace/logs/dir-${index % 10}/file-${index}.txt`, `line ${index}\n`)
    }
    await fs.appendFile("/workspace/logs/dir-0/file-0.txt", "extra\n")
    await fs.appendFile("/workspace/notes/new.txt", "created\n")
    await fs.mkdir("/workspace/drafts/empty", { recursive: true })
    expect(listSpy).toHaveBeenCalledTimes(1)
    const expectedEntries = await workspace.list("", { recursive: true })
    const expectedPaths = [
      "/workspace",
      ...expectedEntries.map(entry => `/workspace/${entry.path}`).sort((left, right) => left.localeCompare(right)),
    ]
    expect(fs.getAllPaths()).toEqual(expectedPaths)
  })

  it("exposes writable filesystem adapters", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
      "models/orders.sql": "select * from orders\n",
    })
    const fs = createWritableWorkspaceFs(workspace)

    await fs.writeFile("/workspace/notes.md", "notes\n")
    await fs.appendFile("/workspace/notes.md", "more\n")
    await expect(fs.readFile("/workspace/notes.md")).resolves.toBe("notes\nmore\n")

    await fs.cp("/workspace", "/workspace/copy")
    await expect(fs.readFile("/workspace/copy/README.md")).resolves.toBe("# Docs\n")
    await expect(fs.readFile("/workspace/copy/models/orders.sql")).resolves.toBe("select * from orders\n")
    await expect(workspace.exists("copy/opy")).resolves.toBe(false)
  })

  it.each([
    { source: "/workspace/README.md", destination: "/workspace/models/../README.md" },
    { source: "/workspace/models", destination: "/workspace/models/./" },
    { source: "/workspace/models/", destination: "/workspace/models" },
  ])("preserves Workspace content when moving $source to the same path", async ({ source, destination }) => {
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n", "models/orders.sql": "select * from orders\n" })
    const fs = createWritableWorkspaceFs(workspace)

    await fs.mv(source, destination)

    await expect(workspace.readFile("README.md")).resolves.toBe("# Docs\n")
    await expect(workspace.readFile("models/orders.sql")).resolves.toBe("select * from orders\n")
  })

  it.each(["/workspace/models", "/workspace/models/", "/workspace", "/workspace/"])("rejects moving %s into a descendant before changing content", async (source) => {
    const workspace = new MemoryWorkspace({ "README.md": "# Docs\n", "models/orders.sql": "select * from orders\n" })
    const fs = createWritableWorkspaceFs(workspace)

    await expect(fs.mv(source, "/workspace/models/archive")).rejects.toThrow("into itself")

    await expect(workspace.readFile("README.md")).resolves.toBe("# Docs\n")
    await expect(workspace.readFile("models/orders.sql")).resolves.toBe("select * from orders\n")
    await expect(workspace.exists("models/archive")).resolves.toBe(false)
  })

  it("rejects moving a missing Workspace source to the same path", async () => {
    const fs = createWritableWorkspaceFs(new MemoryWorkspace({}))

    await expect(fs.mv("/workspace/missing", "/workspace/missing")).rejects.toThrow("does not exist")
  })

  it("moves Workspace directories to a sibling with a shared name prefix", async () => {
    const workspace = new MemoryWorkspace({ "models/orders.sql": "select * from orders\n" })
    const fs = createWritableWorkspaceFs(workspace)

    await fs.mv("/workspace/models", "/workspace/models-copy")

    await expect(workspace.exists("models")).resolves.toBe(false)
    await expect(workspace.readFile("models-copy/orders.sql")).resolves.toBe("select * from orders\n")
  })

  it("preserves existing Workspace content when an append read fails", async () => {
    const workspace = new MemoryWorkspace({ "notes.md": "saved content\n" })
    const readFile = workspace.readFile.bind(workspace)
    const failure = new Error("Remote read failed.")
    vi.spyOn(workspace, "readFile").mockRejectedValue(failure)
    const writeFile = vi.spyOn(workspace, "writeFile")

    await expect(createWritableWorkspaceFs(workspace).appendFile("/workspace/notes.md", "new content\n")).rejects.toBe(failure)

    expect(writeFile).not.toHaveBeenCalled()
    await expect(readFile("notes.md")).resolves.toBe("saved content\n")
  })

  it("propagates a redirected append read failure without changing Workspace content", async () => {
    const { runtime: shell, workspace } = createWritableRuntime({ "notes.md": "saved content\n" }, ["printf"])
    const readFile = workspace.readFile.bind(workspace)
    const failure = new Error("EIO: temporary read failure")
    vi.spyOn(workspace, "readFile").mockRejectedValue(failure)

    await expect(unwrap(shell.exec("printf 'new content\\n' >> notes.md"))).rejects.toMatchObject({ code: "SHELL_COMMAND_FAILED", cause: failure })
    await expect(readFile("notes.md")).resolves.toBe("saved content\n")
  })

  it("creates an absent Workspace file on append", async () => {
    const workspace = new MemoryWorkspace({})

    await createWritableWorkspaceFs(workspace).appendFile("/workspace/notes.md", "new content\n")

    await expect(workspace.readFile("notes.md")).resolves.toBe("new content\n")
  })

  it.each([
    { encoding: "binary", content: "\u0000\u0080\u00ff" },
    { encoding: "latin1", content: "\u0000\u0080\u00ff" },
    { encoding: "hex", content: "0080ff" },
    { encoding: "base64", content: "AID/" },
  ] as const)("honors $encoding encoding in Workspace file writes and appends", async ({ encoding, content }) => {
    const fs = createWritableWorkspaceFs(new MemoryWorkspace({}))

    await fs.writeFile("/workspace/data.bin", content, encoding)
    await fs.appendFile("/workspace/data.bin", content, { encoding })

    expect(Array.from(await fs.readFileBuffer("/workspace/data.bin"))).toEqual([0, 128, 255, 0, 128, 255])
  })

  it.each([
    { encoding: "ascii", content: "\u0080é" },
    { encoding: "utf8", content: "\u0080é" },
    { encoding: "utf-8", content: "\u0080é" },
    { encoding: "binary", content: "\u0000\u0080\u00ff" },
    { encoding: "latin1", content: "\u0000\u0080\u00ff" },
    { encoding: "binary", content: "x".repeat(65536) + "🙂" },
    { encoding: "latin1", content: "x".repeat(65536) + "🙂" },
    { encoding: "hex", content: "0080ff" },
    { encoding: "hex", content: "ff0" },
    { encoding: "hex", content: "fgzz80" },
    { encoding: "base64", content: "AID/" },
    { encoding: "base64", content: " AID/\n" },
    { encoding: "base64", content: "A" },
    { encoding: "base64", content: "AA!=" },
    { encoding: "base64", content: "__8=" },
  ] as const)("matches Just Bash writes for $encoding case %#", async ({ encoding, content }) => {
    for (const method of ["writeFile", "appendFile"] as const) {
      const path = "/workspace/data.bin"
      const fs = createWritableWorkspaceFs(new MemoryWorkspace({ "data.bin": "prefix" }))
      const reference = new InMemoryFs({ [path]: "prefix" })
      const options = method === "writeFile" ? encoding : { encoding }
      const results = await Promise.allSettled([
        reference[method](path, content, options),
        fs[method](path, content, options),
      ])
      expect(results[1]).toEqual(results[0])
      expect(Array.from(await fs.readFileBuffer(path))).toEqual(Array.from(await reference.readFileBuffer(path)))
    }
  })

  it.each(["utf8", "utf-8", "ascii", "binary", "latin1", "hex", "base64"] as const)("matches Just Bash %s reads", async (encoding) => {
    const bytes = new Uint8Array([0, 128, 255, 195, 169])
    const fs = createWritableWorkspaceFs(new MemoryWorkspace({ "data.bin": bytes }))
    const reference = new InMemoryFs({ "/workspace/data.bin": bytes })

    expect(await fs.readFile("/workspace/data.bin", { encoding })).toBe(await reference.readFile("/workspace/data.bin", { encoding }))
  })

  it.each(["binary", "latin1"] as const)("reads Workspace bytes with %s encoding", async (encoding) => {
    const fs = createWritableWorkspaceFs(new MemoryWorkspace({ "data.bin": new Uint8Array([0, 128, 255]) }))

    await expect(fs.readFile("/workspace/data.bin", { encoding })).resolves.toBe("\u0000\u0080\u00ff")
  })

  it.each(["> data.bin", ">> data.bin", "| tee data.bin"])("preserves binary command bytes through %s", async (destination) => {
    const { runtime: shell, workspace } = createWritableRuntime({}, ["printf", "base64", "tee"])

    const result = await unwrap(shell.exec(`printf '%s' 'AID/' | base64 -d ${destination}`))

    expect(result.exitCode).toBe(0)
    expect(Array.from(await workspace.readFile("data.bin", { encoding: "binary" }) as Uint8Array)).toEqual([0, 128, 255])
  })

  it("does not refresh workspace paths when creating a shell filesystem", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
    })
    const list = vi.spyOn(workspace, "list")

    createReadonlyWorkspaceFs(workspace)
    await setImmediate()

    expect(list).not.toHaveBeenCalled()
  })

  it("returns a structured result when workspace inspection times out", async () => {
    const workspace = new MemoryWorkspace({
      "README.md": "# Docs\n",
    })

    await expect(runWorkspaceInspectionCommand(workspace, "sleep 1", {
      commands: ["sleep"],
      cwd: workspaceMountPoint,
      fs: createReadonlyWorkspaceFs(workspace),
      timeout: 5,
    })).resolves.toMatchObject({
      cwd: workspaceMountPoint,
      event: "command_timed_out",
      exitCode: null,
      maxOutputLength: 30_000,
      outputTruncated: false,
      stderr: "[vitehub] Workspace shell command timed out after 5ms.",
      stdout: "",
      timedOut: true,
    })
  })
})

describe("@vite-hub/shell analyzer", () => {
  it("ignores pipeline operators inside shell comments", async () => {
    await expect(analyzeShellCommand("echo hi # | cat")).resolves.toMatchObject({
      commands: ["echo"],
      hasPipelines: false,
      ok: true,
    })
  })

  it.each([
    ["echo foo\\ #bar", ["echo"]],
    ["echo foo\\|#bar | cat", ["echo", "cat"]],
  ] as const)("preserves hashes after escaped shell separators in %s", async (command, commands) => {
    await expect(analyzeShellCommand(command)).resolves.toMatchObject({
      commands,
      hasPipelines: command.includes(" | "),
      ok: true,
    })
  })

  it.each([
    ["echo 'a|b'", ["echo"], false],
    ["echo a\\|b", ["echo"], false],
    ["cat file | head", ["cat", "head"], true],
    ["cat missing || echo fallback", ["cat", "echo"], true],
    ["echo first && echo second; pwd", ["echo", "pwd"], false],
  ] as const)("preserves command and pipeline metadata for %s", async (command, commands, hasPipelines) => {
    await expect(analyzeShellCommand(command)).resolves.toMatchObject({ commands, hasPipelines, ok: true })
  })

  it("reports commands nested in compound statements", async () => {
    await expect(analyzeShellCommand("if true; then rm x; fi")).resolves.toMatchObject({ commands: ["true", "rm"] })
    await expect(analyzeShellCommand("f() { rm x; }")).resolves.toMatchObject({ commands: ["rm"] })
  })

  it("keeps declaration and let builtins in analyzed commands", async () => {
    await expect(analyzeShellCommand("export FOO=bar")).resolves.toMatchObject({
      commands: ["export"],
      ok: true,
    })
    await expect(analyzeShellCommand("let n+=1")).resolves.toMatchObject({
      commands: ["let"],
      ok: true,
    })
  })

  it("parses shell commands with sh-syntax and returns conservative metadata", async () => {
    await expect(analyzeShellCommand("FOO=bar echo $(pwd) | tr a-z A-Z > out")).resolves.toMatchObject({
      commands: ["echo", "pwd", "tr"],
      hasCommandSubstitution: true,
      hasPipelines: true,
      hasRedirects: true,
      ok: true,
      parser: "sh-syntax",
    })
  })

  it("reports malformed shell and input limits without throwing", async () => {
    await expect(analyzeShellCommand("if then")).resolves.toMatchObject({
      ok: false,
      parser: "sh-syntax",
    })
    await expect(analyzeShellCommand("x".repeat(12), { maxInputBytes: 8 })).resolves.toMatchObject({
      error: "Shell command exceeds 8 bytes.",
      ok: false,
      parser: "sh-syntax",
    })
  })

  it("detects heredocs and parser timeouts as structured analysis failures", async () => {
    await expect(analyzeShellCommand("cat <<EOF\nhello\nEOF")).resolves.toMatchObject({
      hasHeredocs: true,
      ok: true,
    })
    await expect(analyzeShellCommand("cat <<EOF\nEOF")).resolves.toMatchObject({
      hasHeredocs: true,
      ok: true,
    })
    await expect(analyzeShellCommand("echo ok", { timeout: "0ms" })).resolves.toMatchObject({
      ok: false,
      parser: "sh-syntax",
    })
  })
})

describe("shell timeout policy", () => {
  function timeoutDriver(
    timeoutEnforcedBy: "provider" | "runtime",
    exec: ShellDriver["exec"] = okExec,
    startProcess?: ShellDriver["startProcess"],
  ): ShellDriver {
    return createTestDriver({ exec, startProcess, timeoutEnforcedBy })
  }

  function workerProcess(command: string, onStop?: () => void): ShellProcess {
    return {
      id: "worker",
      command,
      async stop() {
        onStop?.()
        return stoppedProcessObservation(command)
      },
    }
  }

  it.each([
    { policy: "1s", requested: undefined, timeout: 1_000 },
    { policy: "1s", requested: "1m", timeout: 1_000 },
    { policy: "1s", requested: "200ms", timeout: 200 },
    { policy: undefined, requested: "200ms", timeout: 200 },
    { policy: undefined, requested: undefined, timeout: undefined },
  ] as const)("passes the lower of policy $policy and exec $requested to the driver", async ({ policy, requested, timeout }) => {
    let execTimeout: number | undefined
    let processTimeout: number | undefined
    const driver = timeoutDriver("provider", async (command, options) => {
      execTimeout = options?.timeout
      return stoppedProcessObservation(command)
    }, async (command, options) => {
      processTimeout = options?.timeout
      return workerProcess(command)
    })
    const session = useShell({ driver, policy: { timeout: policy } })
    try {
      await unwrap(session.exec("run", { timeout: requested }))
      await unwrap(session.startProcess("worker", { timeout: requested }))
      expect(execTimeout).toBe(timeout)
      expect(processTimeout).toBe(timeout)
    }
    finally { await session.close() }
  })

  it("enforces the timeout when the driver declares runtime enforcement", async () => {
    let aborted = false
    const driver = timeoutDriver("runtime", (command, options) => new Promise((resolve) => {
      options?.signal?.addEventListener("abort", () => {
        aborted = true
        resolve({ command, event: "command_finished", exitCode: 0, stderr: "", stdout: "late" })
      })
    }))
    const runtime = useShell({ driver, policy: { timeout: "20ms" } })
    await expect(unwrap(runtime.exec("hang", { cwd: "/workspace", timeout: "1m" }))).resolves.toMatchObject({
      command: "hang",
      cwd: "/workspace",
      event: "command_timed_out",
      exitCode: null,
      stderr: "[vitehub] Shell command timed out after 20ms.\n",
      stdout: "",
      timedOut: true,
    })
    expect(aborted).toBe(true)
  })

  it("reports the timeout when the driver rejects after the runtime aborts it", async () => {
    const driver = timeoutDriver("runtime", (_command, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(new DOMException("Driver aborted", "AbortError")), { once: true })
    }))
    const runtime = useShell({ driver, policy: { timeout: "20ms" } })
    await expect(unwrap(runtime.exec("hang"))).resolves.toMatchObject({ event: "command_timed_out", timedOut: true })
    await new Promise(resolve => setTimeout(resolve, 0))
  })

  it("stops a background process when the runtime enforces the timeout", async () => {
    let stopped = 0
    const driver = timeoutDriver("runtime", okExec, async command => workerProcess(command, () => { stopped += 1 }))
    const session = useShell({ driver, policy: { timeout: "20ms" } })
    await unwrap(session.startProcess("worker", { timeout: "1m" }))
    await vi.waitFor(() => expect(stopped).toBe(1))
    await expect(session.listProcesses()).resolves.toEqual([])
    await session.close()
    expect(stopped).toBe(1)
  })

  it.each(["timeout", "dispose"] as const)("keeps %s cancellation authoritative when the driver settles on abort", async (cancellation) => {
    for (const settlement of ["resolve", "reject"] as const) {
      let stopped = 0
      const driver = timeoutDriver("runtime", okExec, (command, options) => new Promise((resolve, reject) => {
        options?.signal?.addEventListener("abort", () => {
          if (settlement === "reject") reject(new DOMException("Driver aborted", "AbortError"))
          else resolve(workerProcess(command, () => { stopped += 1 }))
        }, { once: true })
      }))
      const session = useShell({ driver, policy: { timeout: cancellation === "timeout" ? "10ms" : "1m" } })
      const rejected = expect(unwrap(session.startProcess("worker"))).rejects.toThrow(cancellation === "timeout" ? "Shell process start timed out after 10ms" : "Shell session is closed")
      if (cancellation === "dispose") await session.close()
      await rejected
      if (settlement === "resolve") await vi.waitFor(() => expect(stopped).toBe(1))
      else expect(stopped).toBe(0)
      await expect(session.listProcesses()).resolves.toEqual([])
      await session.close()
    }
  })

  it("counts process startup time against the runtime timeout", async () => {
    let stopped = 0
    let startSignal: AbortSignal | undefined
    const driver = timeoutDriver("runtime", okExec, async (command, options) => {
      startSignal = options?.signal
      await new Promise(resolve => setTimeout(resolve, 70))
      return workerProcess(command, () => { stopped += 1 })
    })
    const session = useShell({ driver, policy: { timeout: "20ms" } })
    const started = Date.now()
    await expect(unwrap(session.startProcess("worker", { timeout: "1m" }))).rejects.toThrow("[vitehub] Shell process start timed out after 20ms.")
    expect(Date.now() - started).toBeLessThan(60)
    expect(startSignal?.aborted).toBe(true)
    await vi.waitFor(() => expect(stopped).toBe(1))
    await expect(session.listProcesses()).resolves.toEqual([])
    await session.close()
    expect(stopped).toBe(1)
  })

  it("bounds a process startup that never resolves", async () => {
    const driver = timeoutDriver("runtime", okExec, () => new Promise(() => {}))
    const session = useShell({ driver, policy: { timeout: "20ms" } })
    await expect(unwrap(session.startProcess("worker"))).rejects.toThrow("[vitehub] Shell process start timed out after 20ms.")
    await expect(session.close()).resolves.toBeUndefined()
  })

  it("does not block disposal on a pending runtime-timed startup", async () => {
    let startSignal: AbortSignal | undefined
    const driver = timeoutDriver("runtime", okExec, (_command, options) => {
      startSignal = options?.signal
      return new Promise(() => {})
    })
    const session = useShell({ driver, policy: { timeout: "1m" } })
    const starting = unwrap(session.startProcess("worker"))
    const rejected = expect(starting).rejects.toThrow("Shell session is closed")
    const started = Date.now()
    await expect(session.close()).resolves.toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1_000)
    await rejected
    expect(startSignal?.aborted).toBe(true)
  })

  it("snapshots own policy properties without inheriting prototype limits", async () => {
    const driver: ShellDriver = {
      boundary: {
        cwd: true,
        env: true,
        filesystem: { writable: false },
        network: false,
        processes: { background: false, interactive: false },
        streaming: false,
        timeout: { enforcedBy: "provider", supported: true },
      },
      async exec(command) {
        return { command, event: "command_finished", exitCode: 0, stderr: "", stdout: "ok" }
      },
    }
    const inherited = Object.create({ maxShellCalls: 0 }) as ShellPolicy
    await expect(unwrap(useShell({ driver, policy: inherited }).exec("echo ok"))).resolves.toMatchObject({ event: "command_finished", stdout: "ok" })

    const mutable: ShellPolicy = { maxShellCalls: 1 }
    const runtime = useShell({ driver, policy: mutable })
    mutable.maxShellCalls = 0
    await expect(unwrap(runtime.exec("echo ok"))).resolves.toMatchObject({ event: "command_finished", stdout: "ok" })
  })

  it("handles empty and missing controlled curl request bodies", async () => {
    const createCurlRuntime = () => {
      const executeSourceRequest = vi.fn(async () => ({ content: "ok" }))
      const runtime = useShell({
        driver: createJustBashDriver({
          commands: ["curl"],
          fs: createReadonlyWorkspaceFs(new MemoryWorkspace({})),
          networkGrants: { executeSourceRequest },
        }),
      })
      return { runtime, executeSourceRequest }
    }
    for (const option of ["-d ''", '--data ""', "--data-raw ''", '--data-binary ""', "--data=", "--data-raw=", "--data-binary="]) {
      const { runtime, executeSourceRequest } = createCurlRuntime()
      await expect(unwrap(runtime.exec(`curl ${option} https://example.com/action`))).resolves.toMatchObject({ event: "command_finished", exitCode: 0, stdout: "ok" })
      expect(executeSourceRequest).toHaveBeenCalledExactlyOnceWith({ body: "", method: "POST", url: "https://example.com/action" })
    }
    for (const option of ["-d", "--data", "--data-raw", "--data-binary"]) {
      const { runtime, executeSourceRequest } = createCurlRuntime()
      await expect(unwrap(runtime.exec(`curl https://example.com/action ${option}`))).resolves.toMatchObject({
        event: "policy_denied",
        exitCode: 126,
        stderr: expect.stringContaining("requires a body"),
      })
      expect(executeSourceRequest).not.toHaveBeenCalled()
    }
  })
})

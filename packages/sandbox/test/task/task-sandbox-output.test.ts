import { describe, expect, it, vi } from "vitest"
import { unknownExecutionAuthority } from "@vite-hub/runtime"
import type { SandboxProcess, SandboxSession } from "@vite-hub/sandbox"

import { EXEC_STDIO_OUTPUT_MARKER } from "../../src/task/runtime/entry-script.injected.ts"
import { createTaskSandbox } from "../../src/task/runtime/task-sandbox.ts"
import type { SandboxTaskOutputLine } from "../../src/task/module-types.ts"

function streamOf(chunks: string[]) {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
}

function sessionWith(overrides: Partial<SandboxSession>) {
  return {
    cwd: "/workspace",
    executionAuthority: unknownExecutionAuthority,
    files: {} as SandboxSession["files"],
    id: "output",
    close: async () => {},
    exec: vi.fn(async () => ({ code: 0, ok: true, stderr: "", stdout: "" })),
    ...overrides,
  } satisfies SandboxSession
}

function processOf(stdout: string[], stderr: string[], code = 0): SandboxProcess & { kill: ReturnType<typeof vi.fn> } {
  return { kill: vi.fn(async () => {}), stderr: streamOf(stderr), stdout: streamOf(stdout), wait: async () => ({ code }) }
}

describe("Sandbox Task output lines", () => {
  it("emits whole lines from both streams and returns the full output", async () => {
    const process = processOf(["one\ntw", "o\r\n", `${EXEC_STDIO_OUTPUT_MARKER}{"ok":true}\n`, "last", `${EXEC_STDIO_OUTPUT_MARKER}{}`], ["warn\n"], 3)
    const spawn = vi.fn(async () => process)
    const sandbox = createTaskSandbox(sessionWith({ spawn }), "container", false)
    const lines: SandboxTaskOutputLine[] = []

    const result = await sandbox.exec("node", ["entry.mjs"], { cwd: "/w", onOutput: line => lines.push(line), timeout: 1_000 })

    expect(spawn).toHaveBeenCalledWith("node", ["entry.mjs"], { cwd: "/w", timeout: 1_000 })
    expect(lines).toEqual(expect.arrayContaining([
      { stream: "stdout", text: "one" },
      { stream: "stdout", text: "two" },
      { stream: "stdout", text: `${EXEC_STDIO_OUTPUT_MARKER}{"ok":true}` },
      { stream: "stdout", text: `last${EXEC_STDIO_OUTPUT_MARKER}{}` },
      { stream: "stderr", text: "warn" },
    ]))
    expect(lines).toHaveLength(5)
    expect(result).toEqual({ code: 3, ok: false, stderr: "warn\n", stdout: `one\ntwo\r\n${EXEC_STDIO_OUTPUT_MARKER}{"ok":true}\nlast${EXEC_STDIO_OUTPUT_MARKER}{}` })
  })

  it("uses exec and emits the lines after exit when the runtime cannot spawn", async () => {
    const exec = vi.fn(async () => ({ code: 0, ok: true, stderr: "", stdout: "a\nb\n" }))
    const lines: SandboxTaskOutputLine[] = []
    await createTaskSandbox(sessionWith({ exec }), "cloudflare", false).exec("node", [], { onOutput: line => lines.push(line) })
    expect(lines).toEqual([{ stream: "stdout", text: "a" }, { stream: "stdout", text: "b" }])
  })

  it("does not spawn without onOutput", async () => {
    const spawn = vi.fn()
    const session = sessionWith({ spawn })
    await createTaskSandbox(session, "container", false).exec("node", [])
    expect(spawn).not.toHaveBeenCalled()
    expect(session.exec).toHaveBeenCalledOnce()
  })

  it.each([false, true])("propagates an async listener rejection (spawn = %s)", async (canSpawn) => {
    const process = processOf(["a\nb\n"], [])
    const exec = async () => ({ code: 0, ok: true, stderr: "", stdout: "a\nb\n" })
    const sandbox = createTaskSandbox(sessionWith({ exec, ...(canSpawn ? { spawn: async () => process } : {}) }), "cloudflare", true)
    const failure = new Error("async listener failed")
    const onOutput = vi.fn(async () => { throw failure })
    await expect(sandbox.exec("node", [], { onOutput })).rejects.toMatchObject({ cause: failure })
    expect(onOutput).toHaveBeenCalledOnce()
    if (canSpawn) expect(process.kill).toHaveBeenCalledWith("KILL")
  })

  it("cancels the other stream and waits for command exit when a stream fails", async () => {
    const failure = new Error("stdout failed")
    let finish!: (exit: { code: number }) => void
    const exit = new Promise<{ code: number }>((resolve) => { finish = resolve })
    const cancel = vi.fn()
    const kill = vi.fn(async () => { throw new Error("kill failed") })
    const process = {
      kill,
      stderr: new ReadableStream<Uint8Array>({ cancel }),
      stdout: new ReadableStream<Uint8Array>({ start: controller => controller.error(failure) }),
      wait: () => exit,
    }
    const sandbox = createTaskSandbox(sessionWith({ spawn: async () => process }), "cloudflare", true)
    const settled = vi.fn()
    const run = sandbox.exec("node", [], { onOutput: () => {} }).catch(settled)
    try {
      await vi.waitFor(() => expect(kill).toHaveBeenCalledWith("KILL"))
      expect(cancel).toHaveBeenCalledOnce()
      expect(settled).not.toHaveBeenCalled()
    }
    finally {
      finish({ code: 137 })
      await run
    }
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ cause: failure }))
  })

  it("stops the process and throws when onOutput throws", async () => {
    const process = processOf(["a\nb\n"], [])
    const sandbox = createTaskSandbox(sessionWith({ spawn: async () => process }), "container", false)
    const failure = new Error("listener failed")
    const onOutput = vi.fn(() => { throw failure })
    await expect(sandbox.exec("node", [], { onOutput })).rejects.toMatchObject({ cause: failure })
    expect(onOutput).toHaveBeenCalledOnce()
    expect(process.kill).toHaveBeenCalledWith("KILL")
  })

  it("stops the process when the signal aborts", async () => {
    let finish!: () => void
    const process = { ...processOf(["a\nb\n"], []), wait: () => new Promise<{ code: number }>((resolve) => { finish = () => resolve({ code: 137 }) }) }
    process.kill.mockImplementation(async () => finish())
    const onOutput = vi.fn(() => new Promise<void>(() => {}))
    const controller = new AbortController()
    const run = createTaskSandbox(sessionWith({ spawn: async () => process }), "container", false)
      .exec("node", [], { onOutput, signal: controller.signal })
    await vi.waitFor(() => expect(onOutput).toHaveBeenCalledOnce())
    const reason = new Error("aborted")
    controller.abort(reason)
    await expect(run).rejects.toBe(reason)
    expect(process.kill).toHaveBeenCalledWith("KILL")
    expect(onOutput).toHaveBeenCalledOnce()
  })
})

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
  it("emits whole lines from both streams, hides the result marker, and returns the full output", async () => {
    const process = processOf(["one\ntw", "o\r\n", `${EXEC_STDIO_OUTPUT_MARKER}{"ok":true}\n`, "last", `${EXEC_STDIO_OUTPUT_MARKER}{}`], ["warn\n"], 3)
    const spawn = vi.fn(async () => process)
    const sandbox = createTaskSandbox(sessionWith({ spawn }), "container", true)
    const lines: SandboxTaskOutputLine[] = []

    const result = await sandbox.exec("node", ["entry.mjs"], { cwd: "/w", onOutput: line => lines.push(line), timeout: 1_000 })

    expect(spawn).toHaveBeenCalledWith("node", ["entry.mjs"], { cwd: "/w", timeout: 1_000 })
    expect(lines).toEqual(expect.arrayContaining([
      { stream: "stdout", text: "one" },
      { stream: "stdout", text: "two" },
      { stream: "stdout", text: "last" },
      { stream: "stderr", text: "warn" },
    ]))
    expect(lines).toHaveLength(4)
    expect(result).toEqual({ code: 3, ok: false, stderr: "warn\n", stdout: `one\ntwo\r\n${EXEC_STDIO_OUTPUT_MARKER}{"ok":true}\nlast${EXEC_STDIO_OUTPUT_MARKER}{}` })
  })

  it("uses exec and emits the lines after exit when the runtime cannot spawn", async () => {
    const exec = vi.fn(async () => ({ code: 0, ok: true, stderr: "", stdout: "a\nb\n" }))
    const lines: SandboxTaskOutputLine[] = []
    await createTaskSandbox(sessionWith({ exec }), "cloudflare", true).exec("node", [], { onOutput: line => lines.push(line) })
    expect(lines).toEqual([{ stream: "stdout", text: "a" }, { stream: "stdout", text: "b" }])
  })

  it("does not spawn without onOutput", async () => {
    const spawn = vi.fn()
    const session = sessionWith({ spawn })
    await createTaskSandbox(session, "container", true).exec("node", [])
    expect(spawn).not.toHaveBeenCalled()
    expect(session.exec).toHaveBeenCalledOnce()
  })

  it("stops the process and throws when onOutput throws", async () => {
    const process = processOf(["a\nb\n"], [])
    const sandbox = createTaskSandbox(sessionWith({ spawn: async () => process }), "container", true)
    const failure = new Error("listener failed")
    const onOutput = vi.fn(() => { throw failure })
    await expect(sandbox.exec("node", [], { onOutput })).rejects.toBe(failure)
    expect(onOutput).toHaveBeenCalledOnce()
    expect(process.kill).toHaveBeenCalled()
  })

  it("stops the process when the signal aborts", async () => {
    let finish!: () => void
    const process = { ...processOf([], []), wait: () => new Promise<{ code: number }>((resolve) => { finish = () => resolve({ code: 143 }) }) }
    process.kill.mockImplementation(async () => finish())
    const controller = new AbortController()
    const run = createTaskSandbox(sessionWith({ spawn: async () => process }), "container", true)
      .exec("node", [], { onOutput: () => {}, signal: controller.signal })
    await vi.waitFor(() => expect(finish).toBeDefined())
    controller.abort()
    expect(await run).toMatchObject({ code: 143 })
    expect(process.kill).toHaveBeenCalled()
  })
})

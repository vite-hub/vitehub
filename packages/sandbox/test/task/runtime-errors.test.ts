import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Diagnostic } from "nostics"
import { unknownExecutionAuthority } from "@vite-hub/runtime"
import { toResponse } from "@vite-hub/runtime/internal/response"
import type { SandboxExecOptions, SandboxSession } from "@vite-hub/sandbox"

const providerMocks = vi.hoisted(() => ({ check: vi.fn(), open: vi.fn() }))

vi.mock("#vitehub-sandbox-task-provider-loader", () => ({
  loadSandboxTaskRuntimeProvider: async () => ({
    resolveTaskSandbox: async ({ provider }: { provider: { driver: "cloudflare" | "vercel", keepAlive?: boolean, sandboxId?: string } }) => ({
      capabilities: (await import("../../src/task/capabilities.ts"))[provider.driver === "cloudflare" ? "cloudflareTaskCapabilities" : "vercelTaskCapabilities"],
      provider: provider.driver,
      sandboxId: provider.sandboxId,
      check: providerMocks.check,
      resolveSandbox: async () => ({
        plan: { executionAuthority: unknownExecutionAuthority },
        open: providerMocks.open,
      }),
    }),
  }),
}))

import { useSandboxTask } from "../../src/task/runtime/runtime.ts"
import type { SandboxTaskError, SandboxTaskRunResult } from "../../src/task/module-types.ts"
import { toSandboxTaskError } from "../../src/task/runtime/error-normalization.ts"
import { resetSandboxTaskRuntimeState, setSandboxTaskRuntimeConfig, setSandboxTaskRuntimeRegistry } from "../../src/task/runtime/state.ts"

function createSession() {
  const files = new Map<string, Uint8Array>()
  const cleanup = vi.fn(async () => ({ ok: true, code: 0, stdout: "", stderr: "" }))
  const execute = vi.fn(async (_signal?: AbortSignal): Promise<unknown> => ({ ok: true, result: { answer: 42 } }))
  const session = {
    id: "shared-errors",
    cwd: "/workspace",
    executionAuthority: unknownExecutionAuthority,
    files: {
      exists: async (path: string) => files.has(path),
      list: async () => [],
      mkdir: async () => {},
      readFile: async (path: string) => files.get(path) ?? null,
      writeFile: async (path: string, value: Uint8Array) => { files.set(path, value) },
      rm: async (path: string) => {
        for (const key of files.keys()) {
          if (key === path || key.startsWith(`${path}/`)) files.delete(key)
        }
      },
    },
    close: vi.fn(async () => {}),
    exec: vi.fn(async (command: string, args: readonly string[] = [], options?: SandboxExecOptions) => {
      if (command === "rm") {
        const result = await cleanup()
        if (result.ok && result.code === 0) await session.files.rm(args.at(-1)!)
        return result
      }
      expect(command).toBe("node")
      files.set(args.at(-1)!, new TextEncoder().encode(JSON.stringify(await execute(options?.signal))))
      return { ok: true, code: 0, stdout: "", stderr: "" }
    }),
  } satisfies SandboxSession
  providerMocks.open.mockResolvedValue(session)
  return { session, files, cleanup, execute }
}

function providerError() {
  return new Diagnostic({
    code: "TEST_PROVIDER_FAILURE",
    why: "Provider operation failed.",
    fix: "Restore filesystem access.",
    docs: "https://example.test/provider-failure",
    sources: ["private/provider.ts:12:3"],
    cause: new Error("private nested failure"),
  })
}

beforeEach(() => {
  providerMocks.check.mockReset()
  providerMocks.open.mockReset()
  setSandboxTaskRuntimeConfig({ driver: "cloudflare", sandboxId: "shared-errors" })
  setSandboxTaskRuntimeRegistry({ example: {
    bundle: {
      entry: "index.mjs",
      modules: { "index.mjs": "export default async () => ({ answer: 42 })" },
    },
  } })
})

afterEach(() => {
  resetSandboxTaskRuntimeState()
  vi.useRealTimers()
})


async function failedRun(payload?: unknown) {
  const [error, data] = await useSandboxTask("example").run(payload)
  expect(data).toBeUndefined()
  if (!error) throw new Error("Expected the Sandbox Task to fail.")
  const response = toResponse(error)
  return { error, status: response.status, body: await response.text() }
}

describe("Sandbox Task error preservation", () => {
  it("keeps provider diagnostics out of check responses and JSON", async () => {
    const original = new Error("Cannot access /private/sandbox: private stderr")
    providerMocks.check.mockRejectedValueOnce(original)

    const [error] = await useSandboxTask("example").check()
    const response = toResponse(error)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      code: "SANDBOX_TASK_RUNTIME_ERROR",
      why: "The Sandbox Task operation failed.",
      fix: error?.fix,
    })
    expect(JSON.stringify(error)).not.toContain("private")
    expect(error?.details?.message).toBe(original.message)
    expect(error?.cause).toBe(original)
  })

  it("defaults to HTTP 500 for an unknown task in an enabled registry", async () => {
    const [error, data] = await useSandboxTask("unknown").run()

    expect(data).toBeUndefined()
    expect(error?.code).toBe("SANDBOX_TASK_R0053")
    expect(toResponse(error).status).toBe(500)
  })

  it("keeps the startup diagnostic and its nested cause on the real runner", async () => {
    const original = providerError()
    providerMocks.open.mockRejectedValue(original)
    const runner = useSandboxTask("example")
    const error = await runner.run().then(([error]) => error)

    expect(error).toMatchObject({ code: "SANDBOX_TASK_RUNTIME_ERROR", cause: original })
    expect(error?.cause).toBe(original)
    expect(original).toMatchObject({
      code: "TEST_PROVIDER_FAILURE",
      docs: "https://example.test/provider-failure",
      cause: { message: "private nested failure" },
    })
    expect(original.stack).toContain("providerError")

    const failed = await failedRun()
    expect(failed.status).toBe(500)
    expect(failed.error).toMatchObject({ code: "SANDBOX_TASK_RUNTIME_ERROR", cause: original })
    expect(failed.body).not.toMatch(/private|TEST_PROVIDER_FAILURE|example\.test/)
  })

  it("keeps non-Error rejection objects as the cause", () => {
    const original = { cause: new Error("nested"), provider: "cloudflare" }
    expect(toSandboxTaskError(original).cause).toBe(original)
  })

  it("retries startup when the transient message is in the original cause", async () => {
    vi.useFakeTimers()
    const { execute } = createSession()
    providerMocks.open.mockRejectedValueOnce(new Error("Startup failed.", { cause: new Error("container is starting") }))

    const result = useSandboxTask("example").run()
    await vi.advanceTimersByTimeAsync(1001)

    expect(await result).toEqual([undefined, { answer: 42 }])
    expect(providerMocks.open).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenCalledOnce()
  })

  it("retries staging when its transient cause survives a cleanup failure", async () => {
    vi.useFakeTimers()
    const { session, execute, cleanup } = createSession()
    session.files.writeFile = vi.fn(session.files.writeFile).mockRejectedValueOnce(new Error("Staging failed.", { cause: new Error("container is starting") }))
    cleanup.mockRejectedValueOnce(new Error("private cleanup failure"))

    const result = useSandboxTask("example").run()
    await vi.advanceTimersByTimeAsync(1001)

    expect((await result)[0]).toBeUndefined()
    expect(providerMocks.open).toHaveBeenCalledTimes(2)
    expect(cleanup).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenCalledOnce()
  })

  it("does not retry a permanent staging failure because cleanup looks transient", async () => {
    vi.useFakeTimers()
    const { session, execute, cleanup } = createSession()
    session.files.writeFile = vi.fn(session.files.writeFile).mockRejectedValue(new Error("Staging failed."))
    cleanup.mockRejectedValue(new Error("container is starting"))

    const result = useSandboxTask("example").run()
    await vi.runAllTimersAsync()

    expect((await result)[0]?.status).toBe(500)
    expect(providerMocks.open).toHaveBeenCalledOnce()
    expect(cleanup).toHaveBeenCalledOnce()
    expect(execute).not.toHaveBeenCalled()
  })

  it("returns the handler result after removing invocation files", async () => {
    const { files, session, cleanup } = createSession()
    expect(await useSandboxTask("example").run({ input: "private input" })).toEqual([undefined, { answer: 42 }])
    expect(files.size).toBe(0)
    expect(cleanup).toHaveBeenCalledOnce()
    expect(session.close).toHaveBeenCalledOnce()
  })

  it("rejects a snapshot on a named run instead of resuming older files", async () => {
    setSandboxTaskRuntimeConfig({ driver: "vercel" })
    createSession()

    const [error] = await useSandboxTask("example").run(undefined, { sandboxId: "named", snapshot: "snap_1" })

    expect(error).toMatchObject({ code: "SANDBOX_OPERATION_UNSUPPORTED", status: 501, data: { operation: "warmStart" } })
    expect(providerMocks.open).not.toHaveBeenCalled()
  })

  it("removes the files of a cancelled named run before the Sandbox stays", async () => {
    const { files, session, cleanup, execute } = createSession()
    let openSignal: AbortSignal | undefined
    providerMocks.open.mockImplementation(async (options: { signal?: AbortSignal }) => {
      openSignal = options.signal
      return session
    })
    const exec = session.exec.getMockImplementation()!
    session.exec.mockImplementation(async (command, args, options) => {
      openSignal?.throwIfAborted()
      return await exec(command, args, options)
    })
    execute.mockImplementation(async signal => await new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true })
    }))
    const controller = new AbortController()
    const run = useSandboxTask("example").run(undefined, { signal: controller.signal })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    const reason = new DOMException("request disconnected", "AbortError")
    controller.abort(reason)

    await expect(run).rejects.toBe(reason)
    await vi.waitFor(() => expect(session.close).toHaveBeenCalledOnce())
    expect(cleanup).toHaveBeenCalledOnce()
    expect(files.size).toBe(0)
  })

  it.each(["rejection", "nonzero"])("reports a cleanup %s after a successful handler", async (failure) => {
    const { files, session, cleanup, execute } = createSession()
    if (failure === "rejection") cleanup.mockRejectedValue(new Error("private cleanup message", { cause: providerError() }))
    else cleanup.mockResolvedValue({ ok: false, code: 1, stdout: "private stdout", stderr: "private stderr" })

    const { error, status, body } = await failedRun({ input: "private input" })

    expect(status).toBe(500)
    expect(error.code).toBe("SANDBOX_TASK_RUNTIME_ERROR")
    expect(body).not.toMatch(/private|TEST_PROVIDER_FAILURE|example\.test/)
    expect(files.size).toBe(4)
    expect(cleanup).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledOnce()
    expect(session.close).toHaveBeenCalledOnce()
  })

  it("returns the handler result from a per-run Sandbox without deleting files it closes", async () => {
    setSandboxTaskRuntimeConfig({ driver: "cloudflare" })
    const { session, cleanup } = createSession()
    cleanup.mockRejectedValue(new Error("Sandbox invocation cleanup failed."))

    expect(await useSandboxTask("example").run()).toEqual([undefined, { answer: 42 }])
    expect(cleanup).not.toHaveBeenCalled()
    expect(session.close).toHaveBeenCalledOnce()
  })

  it("retains a rejected cleanup diagnostic on the runner", async () => {
    const { cleanup } = createSession()
    const original = providerError()
    cleanup.mockRejectedValue(original)
    const runner = useSandboxTask("example")

    expect((await runner.run())[0]).toMatchObject({ code: "SANDBOX_TASK_RUNTIME_ERROR", cause: original })
  })

  it("retains a failed cleanup command result without exposing its output", async () => {
    const { cleanup } = createSession()
    const result = { ok: false, code: 1, stdout: "private stdout", stderr: "private stderr" }
    cleanup.mockResolvedValue(result)
    const runner = useSandboxTask("example")
    const error = (await runner.run())[0]!

    expect(error.cause).toBe(result)
    expect(error.details).toMatchObject({ provider: "cloudflare", operation: "cleanup", exitCode: 1 })
  })

  it("preserves the execution failure when cleanup succeeds", async () => {
    const { files, cleanup, execute } = createSession()
    const original = providerError()
    execute.mockRejectedValue(original)
    const runner = useSandboxTask("example")
    const error = (await runner.run())[0]!

    expect(error.cause).toBe(original)
    expect(files.size).toBe(0)
    expect(cleanup).toHaveBeenCalledOnce()
  })

  it("retains both execution and cleanup failures on the runner", async () => {
    const { cleanup, execute } = createSession()
    const executionError = providerError()
    const cleanupError = new Error("Cleanup failed.", { cause: new Error("private cleanup cause") })
    execute.mockRejectedValue(executionError)
    cleanup.mockRejectedValue(cleanupError)
    const runner = useSandboxTask("example")
    const error = (await runner.run())[0]!

    expect(error.cause).toBeInstanceOf(AggregateError)
    expect((error.cause as AggregateError).errors[0]).toBe(executionError)
    expect((error.cause as AggregateError).errors[1].cause).toBe(cleanupError)
    expect(cleanup).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledOnce()
  })

  it("keeps the handler error code when invocation cleanup also fails", async () => {
    const { cleanup, execute } = createSession()
    execute.mockResolvedValue({ ok: false, error: { message: "Handler failed." } })
    cleanup.mockRejectedValue(new Error("private cleanup message", { cause: providerError() }))

    const { error, status, body } = await failedRun()

    expect(status).toBe(500)
    expect(error).toMatchObject({
      code: "SANDBOX_TASK_HANDLER_ERROR",
      details: { message: "Handler failed.", provider: "cloudflare" },
    })
    expect(body).not.toMatch(/private|TEST_PROVIDER_FAILURE|example\.test/)
    expect(execute).toHaveBeenCalledOnce()
  })

  it.each(["cloudflare", "vercel"] as const)("keeps the handler error when %s session close also fails", async (provider) => {
    const { session, execute } = createSession()
    setSandboxTaskRuntimeConfig({ driver: provider })
    execute.mockResolvedValue({ ok: false, error: { message: "Handler failed." } })
    const cleanupError = new Error("private session cleanup message", { cause: providerError() })
    session.close.mockRejectedValue(cleanupError)
    const runner = useSandboxTask("example")
    const error = (await runner.run())[0]!

    expect(error).toMatchObject({ code: "SANDBOX_TASK_HANDLER_ERROR", details: { message: "Handler failed." } })
    expect(error.cause).toBeInstanceOf(AggregateError)
    expect((error.cause as AggregateError).errors[0]).toMatchObject({ code: "SANDBOX_TASK_HANDLER_ERROR" })
    expect((error.cause as AggregateError).errors[1]).toBe(cleanupError)

    const failed = await failedRun()
    expect(failed.status).toBe(500)
    expect(failed.error).toMatchObject({ code: "SANDBOX_TASK_HANDLER_ERROR", details: { message: "Handler failed." } })
    expect(failed.body).not.toMatch(/private|TEST_PROVIDER_FAILURE|example\.test/)
  })

  it.each([undefined, null, false, 0])("preserves a falsy execution rejection %s when cleanup fails", async (failure) => {
    const { cleanup, execute } = createSession()
    execute.mockRejectedValue(failure)
    const cleanupError = providerError()
    cleanup.mockRejectedValue(cleanupError)
    const runner = useSandboxTask("example")
    const error = (await runner.run())[0]!

    expect(error.cause).toBeInstanceOf(AggregateError)
    expect((error.cause as AggregateError).errors[0]).toBe(failure)
    expect((error.cause as AggregateError).errors[1].cause).toBe(cleanupError)
  })

  it.each([
    { boundary: "runner", failure: "invocation rejection" },
    { boundary: "response", failure: "invocation rejection" },
    { boundary: "runner", failure: "invocation exit" },
    { boundary: "response", failure: "invocation exit" },
    { boundary: "runner", failure: "session rejection" },
    { boundary: "response", failure: "session rejection" },
  ])("preserves timeout and $failure through the $boundary", async ({ boundary, failure }) => {
    vi.useFakeTimers()
    const { session, cleanup, execute } = createSession()
    if (failure === "session rejection") setSandboxTaskRuntimeConfig({ driver: "cloudflare" })
    setSandboxTaskRuntimeRegistry({ example: {
      options: { timeout: "1s" },
      bundle: { entry: "index.mjs", modules: { "index.mjs": "export default async () => true" } },
    } })
    execute.mockImplementation(async signal => await new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason), { once: true })
    }))
    const cleanupError = providerError()
    const cleanupResult = { ok: false, code: 1, stdout: "private stdout", stderr: "private stderr" }
    if (failure === "session rejection") session.close.mockRejectedValue(cleanupError)
    else if (failure === "invocation exit") cleanup.mockResolvedValue(cleanupResult)
    else cleanup.mockRejectedValue(cleanupError)
    const runner = useSandboxTask("example")
    const result = boundary === "runner"
      ? runner.run().then(([error]) => error)
      : useSandboxTask("example").run()
    await vi.advanceTimersByTimeAsync(1001)

    if (boundary === "runner") {
      const error = await result as SandboxTaskError
      expect(error.code).toBe("SANDBOX_TASK_TIMEOUT")
      const combined = failure === "session rejection" ? error : toSandboxTaskError(error.cause)
      expect(combined.cause).toBeInstanceOf(AggregateError)
      expect((combined.cause as AggregateError).errors[0]).toMatchObject({ code: "SANDBOX_TASK_TIMEOUT" })
      if (failure === "session rejection") expect((combined.cause as AggregateError).errors[1]).toBe(cleanupError)
      else expect((combined.cause as AggregateError).errors[1].cause).toBe(failure === "invocation exit" ? cleanupResult : cleanupError)
    }
    else {
      const [error] = await result as SandboxTaskRunResult<unknown>
      expect(error).toMatchObject({ status: 504, code: "SANDBOX_TASK_TIMEOUT" })
      expect(toResponse(error).status).toBe(504)
    }
    if (failure !== "session rejection") expect(session.exec.mock.calls.find(([command]) => command === "rm")?.[2]).toEqual({ timeout: 1000 })
    expect(session.close).toHaveBeenCalledOnce()
    expect(execute).toHaveBeenCalledOnce()
  })
})

describe("Sandbox Task handler errors", () => {
  const stack = "Error: boom\n    at handler (/app/server/sandbox-tasks/crash.ts:3:9)"
  const stderr = "Error: boom\n    at handler (/app/server/sandbox-tasks/crash.ts:3:9)\nTOKEN=private-token"

  function failingHandler() {
    const { session, execute } = createSession()
    execute.mockResolvedValue({ ok: false, error: { name: "Error", message: "boom", stack, cause: "private cause" } })
    const exec = session.exec.getMockImplementation()!
    session.exec.mockImplementation(async (command, args, options) => {
      const result = await exec(command, args, options)
      return command === "node" ? { ok: false, code: 1, stdout: "private stdout", stderr } : result
    })
  }

  it("keeps the stack and process output out of the route Response", async () => {
    failingHandler()

    const { error, status, body } = await failedRun()

    expect(status).toBe(500)
    expect(JSON.parse(body)).toEqual({ code: "SANDBOX_TASK_HANDLER_ERROR", why: "The Sandbox Task handler failed.", fix: error.fix })
    expect(body).not.toMatch(/boom|private|crash\.ts/)
  })

  it("keeps the original message and process output in server-only details", async () => {
    failingHandler()

    const { error } = await failedRun()

    expect(error).toMatchObject({ details: { message: "boom", stack, stderr, stdout: "private stdout", exitCode: 1 } })
  })
})

describe("Sandbox Task incomplete output recovery", () => {
  it.each(["route", "runner"] as const)("protects recovered output at the %s boundary", async (boundary) => {
    vi.useFakeTimers()
    const partial = '{"ok":false,"error":{"stack":"TOKEN=private-token /app/crash.ts'
    const { session, files } = createSession()
    const read = vi.spyOn(session.files, "readFile")
    const exec = session.exec.getMockImplementation()!
    session.exec.mockImplementation(async (command, args, options) => {
      const result = await exec(command, args, options)
      if (command === "node")
        files.set(args!.at(-1)!, new TextEncoder().encode(partial))
      return result
    })
    const runner = useSandboxTask("example")
    const result = boundary === "runner"
      ? runner.run().then(([error]) => error)
      : useSandboxTask("example").run()
    await vi.waitFor(() => expect(read).toHaveBeenCalled())
    await vi.advanceTimersByTimeAsync(120_000)

    if (boundary === "runner") {
      expect(await result).toMatchObject({
        code: "SANDBOX_TASK_HANDLER_ERROR",
        details: { provider: "cloudflare", outputPreview: partial },
      })
    }
    else {
      const [error] = await result as SandboxTaskRunResult<unknown>
      expect(error).toMatchObject({ status: 500, code: "SANDBOX_TASK_HANDLER_ERROR", details: { provider: "cloudflare", outputPreview: partial } })
      expect(await toResponse(error).text()).not.toContain("private-token")
    }
  })
})

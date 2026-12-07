import { describe, expectTypeOf, it } from "vitest"

import {
  defineSandboxTask,
  useSandboxTask,
  type AgentSandboxTaskConfig,
  type SandboxTaskCheckResult,
  type SandboxTaskDefinition,
  type SandboxTaskErrorCode,
  type SandboxTaskRunResult,
} from "../../src/task/index.ts"
import { hubSandboxTask, type SandboxTaskOptions } from "../../src/task/vite.ts"

declare module "#vitehub-sandbox-task-registry" {
  interface SandboxTaskDefinitionModules {
    "package-entry": {
      payload: { value: string }
      result: { length: number }
    }
    "unknown-package-entry": {
      payload: unknown
      result: string
    }
    "optional-package-entry": {
      payload: { value: string } | undefined
      result: string
    }
    "serialized-entry": {
      payload: unknown
      result: {
        date: Date
        custom: { toJSON(): { date: Date } }
        response: Response
        binary: [Blob, Uint8Array, Buffer]
      }
    }
  }
}

describe("types", () => {
  it("accepts a handler with a required payload", () => {
    const definition = defineSandboxTask({
      timeout: 60000,
      handler: async (payload: { width: number }) => ({ width: payload.width }),
    })

    expectTypeOf(definition.handler).parameter(0).toEqualTypeOf<{ width: number }>()
  })

  it("requires the payload declared by a registered task", () => {
    // @ts-expect-error A task with a required payload cannot be invoked without it.
    void useSandboxTask("package-entry").run()
    // @ts-expect-error A task with a required payload cannot receive undefined.
    void useSandboxTask("package-entry").run(undefined)
    // @ts-expect-error The fallback for unregistered names must not hide an invalid payload.
    void useSandboxTask("package-entry").run({ width: 1 })

    expectTypeOf(useSandboxTask("optional-package-entry").run()).resolves.toEqualTypeOf<SandboxTaskRunResult<string>>()
    expectTypeOf(useSandboxTask("optional-package-entry").run(undefined)).resolves.toEqualTypeOf<SandboxTaskRunResult<string>>()
    expectTypeOf(useSandboxTask("unknown-package-entry").run()).resolves.toEqualTypeOf<SandboxTaskRunResult<string>>()
    expectTypeOf(useSandboxTask("unregistered-entry").run()).resolves.toEqualTypeOf<SandboxTaskRunResult>()
  })

  it("types the handle of a named task", () => {
    const task = useSandboxTask("package-entry")
    expectTypeOf(task.name).toEqualTypeOf<string>()
    expectTypeOf(task.check()).resolves.toEqualTypeOf<SandboxTaskCheckResult>()
    const unregistered = useSandboxTask("unregistered-entry")
    void unregistered.run()
    void unregistered.run({ anything: true })
  })

  it("types the sandboxTask plugin options", () => {
    const options: SandboxTaskOptions = {
      driver: "cloudflare",
      binding: "SANDBOX",
      name: "custom-sandbox",
    }

    expectTypeOf(options).toMatchTypeOf<AgentSandboxTaskConfig | false>()
    expectTypeOf(hubSandboxTask).parameter(0).toMatchTypeOf<SandboxTaskOptions | undefined>()
  })

  it("types sandbox definitions and run results", async () => {
    const definition = defineSandboxTask({
      project: false,
      handler: async (payload?: { value: string }) => ({ value: payload?.value || "" }),
    })

    expectTypeOf(definition).toMatchTypeOf<SandboxTaskDefinition<{ value: string } | undefined, { value: string }>>()
    expectTypeOf(useSandboxTask("release-notes").run({ value: "ok" })).resolves.toMatchTypeOf<SandboxTaskRunResult>()
    expectTypeOf(useSandboxTask("package-entry").run({ value: "ok" })).resolves.toEqualTypeOf<SandboxTaskRunResult<{ length: number }>>()
    expectTypeOf(useSandboxTask("unknown-package-entry").run({ anything: true })).resolves.toEqualTypeOf<SandboxTaskRunResult<string>>()

    const [error, result] = await useSandboxTask("package-entry").run({ value: "ok" })
    if (error) expectTypeOf(error.code).toEqualTypeOf<SandboxTaskErrorCode>()
    else expectTypeOf(result).toEqualTypeOf<{ length: number }>()
  })

  it("infers the decoded Sandbox result", async () => {
    const [error, result] = await useSandboxTask("serialized-entry").run()
    if (!error) {
      expectTypeOf(result).toEqualTypeOf<{
        date: string | null
        custom: { date: string | null }
        response: Response
        binary: [Blob, Uint8Array, Buffer]
      }>()
    }
  })

  it("returns a Vite plugin", () => {
    const plugin = hubSandboxTask()

    expectTypeOf(hubSandboxTask({ driver: "cloudflare" })).toMatchTypeOf<typeof plugin>()
  })
})

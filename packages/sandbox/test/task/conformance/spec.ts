import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { toResponse } from "@vite-hub/runtime"

import { useSandboxTask } from "../../../src/task/index.ts"
import { resetSandboxTaskRuntimeState, setSandboxTaskRuntimeConfig, setSandboxTaskRuntimeLocalProvider, setSandboxTaskRuntimeRegistry } from "../../../src/task/runtime/state.ts"

import type { SandboxTaskConformanceHost } from "./host.ts"

const TEST_TIMEOUT = 30_000

function task(source: string, options: { env?: Record<string, string>, timeout?: number } = {}) {
  return { options, bundle: { entry: "index.mjs", modules: { "index.mjs": source } } }
}

const registry = {
  echo: task("export default { handler: async payload => ({ payload, mode: process.env.TASK_MODE }) }", { env: { TASK_MODE: "conformance" } }),
  fails: task("export default { handler: async () => { throw new Error(\"boom\") } }"),
  hangs: task("export default { handler: () => new Promise(resolve => setTimeout(resolve, 3_000)) }", { timeout: 1_000 }),
}

export function defineSandboxTaskConformance(host: SandboxTaskConformanceHost): void {
  async function within<T>(run: () => Promise<T>): Promise<T> {
    return host.within ? await host.within(run) : await run()
  }

  describe(`sandbox task conformance: ${host.name}`, { timeout: TEST_TIMEOUT }, () => {
    beforeAll(async () => {
      await host.setup()
    }, TEST_TIMEOUT)
    afterAll(async () => {
      resetSandboxTaskRuntimeState()
      await host.teardown()
    })
    beforeEach(() => {
      resetSandboxTaskRuntimeState()
      setSandboxTaskRuntimeConfig(host.config())
      setSandboxTaskRuntimeRegistry(registry)
      setSandboxTaskRuntimeLocalProvider(host.resolve)
    })

    it("checks the driver and returns the capabilities of the driver subpath", async () => {
      const [error, data] = await within(async () => await useSandboxTask("echo").check())
      expect(error).toBeUndefined()
      expect(data?.provider).toBe(host.name)
      expect(data?.capabilities).toBe(host.capabilities)
    })

    it("runs the handler with the payload and the env of the Definition", async () => {
      const result = await within(async () => await useSandboxTask("echo").run({ tag: "v1.0.0" }))
      expect(result).toEqual([undefined, { payload: { tag: "v1.0.0" }, mode: "conformance" }])
    })

    it("returns the handler failure as SANDBOX_TASK_HANDLER_ERROR", async () => {
      const [error, data] = await within(async () => await useSandboxTask("fails").run())
      expect(data).toBeUndefined()
      expect(error).toMatchObject({ code: "SANDBOX_TASK_HANDLER_ERROR", why: "boom", status: 500 })
      expect(error?.fix).toEqual(expect.any(String))
      const response = toResponse(error)
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ code: "SANDBOX_TASK_HANDLER_ERROR", why: "boom", fix: error?.fix })
    })

    it("returns SANDBOX_TASK_TIMEOUT with status 504 when the handler outlives the timeout", async () => {
      const [error] = await within(async () => await useSandboxTask("hangs").run())
      expect(error).toMatchObject({ code: "SANDBOX_TASK_TIMEOUT", status: 504 })
    })

    it("returns SANDBOX_TASK_R0053 for an unknown Task", async () => {
      const [error] = await within(async () => await useSandboxTask("missing").run())
      expect(error?.code).toBe("SANDBOX_TASK_R0053")
    })
  })
}

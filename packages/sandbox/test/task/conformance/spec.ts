import { randomUUID } from "node:crypto"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { toResponse } from "@vite-hub/runtime"

import { useSandboxTask } from "../../../src/task/index.ts"
import { resetSandboxTaskRuntimeState, setSandboxTaskRuntimeConfig, setSandboxTaskRuntimeLocalProvider, setSandboxTaskRuntimeRegistry } from "../../../src/task/runtime/state.ts"

import type { SandboxTaskDefinitionOptions } from "../../../src/task/module-types.ts"
import type { SandboxTaskConformanceHost } from "./host.ts"

const TEST_TIMEOUT = 30_000

function task(source: string, options: SandboxTaskDefinitionOptions = {}) {
  return { options, bundle: { entry: "index.mjs", modules: { "index.mjs": source } } }
}

function bareNumberTimeout(): SandboxTaskDefinitionOptions {
  return { timeout: 1_000 } as unknown as SandboxTaskDefinitionOptions
}

function file(contents: string) {
  return { contents: Buffer.from(contents).toString("base64"), encoding: "base64" as const }
}

const warmDigest = `conformance-${randomUUID()}`

const keeps = "export default { run: async ({ write } = {}) => { const fs = await import(\"node:fs/promises\"); const path = `${process.env.HOME}/kept.txt`; if (write) await fs.writeFile(path, write); return await fs.readFile(path, \"utf8\").catch(() => null) } }"
const warm = "export default { run: async () => (await import(\"node:fs/promises\")).readFile('installs', \"utf8\").catch(() => null) }"
const staging = `export default { run: async () => {
  const { readdir } = await import('node:fs/promises')
  const { basename, dirname } = await import('node:path')
  const current = dirname(process.argv[1])
  return (await readdir(dirname(current))).filter(name => name.startsWith('staging-') && name !== basename(current))
} }`

const registry = {
  echo: task("export default { run: async payload => ({ payload, mode: process.env.TASK_MODE }) }", { env: { TASK_MODE: "conformance" } }),
  fails: task("export default { run: async () => { throw new Error(\"boom\") } }"),
  hangs: task("export default { run: () => new Promise(resolve => setTimeout(resolve, 3_000)) }", { timeout: "1s" }),
  fast: task("export default { run: async () => \"ok\" }", { timeout: "30.0005s" }),
  numberTimeout: task("export default { run: async () => \"ok\" }", bareNumberTimeout()),
  keeps: task(keeps),
  staging: task(staging),
  warm: {
    options: {},
    bundle: {
      entry: "index.mjs",
      modules: {},
      project: {
        digest: warmDigest,
        files: { "package.json": file("{\"name\":\"warm\",\"type\":\"module\"}"), "index.mjs": file(warm) },
        install: { command: "npm" as const, args: ["ci"], cwd: "." },
        packagePath: ".",
      },
    },
  },
}

export function defineSandboxTaskConformance(host: SandboxTaskConformanceHost): void {
  async function within<T>(run: () => Promise<T>): Promise<T> {
    return host.within ? await host.within(run) : await run()
  }

  describe(`sandbox task conformance: ${host.name}`, { timeout: TEST_TIMEOUT }, () => {
    let bin: string | undefined
    const path = process.env.PATH
    beforeAll(async () => {
      bin = await mkdtemp(join(tmpdir(), "vitehub-sandbox-task-bin-"))
      await writeFile(join(bin, "npm"), '#!/bin/sh\necho installed >> installs\necho installed >> "$(dirname "$0")/install-log"\n')
      await chmod(join(bin, "npm"), 0o755)
      process.env.PATH = `${bin}${delimiter}${path}`
      await host.setup()
    }, TEST_TIMEOUT)
    afterAll(async () => {
      resetSandboxTaskRuntimeState()
      process.env.PATH = path
      if (bin) await rm(bin, { force: true, recursive: true })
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

    it("runs the Definition with the payload and the env of the Definition", async () => {
      const result = await within(async () => await useSandboxTask("echo").run({ tag: "v1.0.0" }))
      expect(result).toEqual([undefined, { payload: { tag: "v1.0.0" }, mode: "conformance" }])
    })

    it("returns the failure of run as SANDBOX_TASK_HANDLER_ERROR", async () => {
      const [error, data] = await within(async () => await useSandboxTask("fails").run())
      expect(data).toBeUndefined()
      expect(error).toMatchObject({ code: "SANDBOX_TASK_HANDLER_ERROR", details: { message: "boom" }, status: 500 })
      expect(error?.fix).toEqual(expect.any(String))
      const response = toResponse(error)
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ code: "SANDBOX_TASK_HANDLER_ERROR", why: "The Sandbox Task handler failed.", fix: error?.fix })
    })

    it("returns SANDBOX_TASK_TIMEOUT with status 504 when run outlives the timeout", async () => {
      const [error] = await within(async () => await useSandboxTask("hangs").run())
      expect(error).toMatchObject({ code: "SANDBOX_TASK_TIMEOUT", status: 504 })
    })

    it("refuses a bare number timeout with RUNTIME_DURATION_INVALID", async () => {
      const [error] = await within(async () => await useSandboxTask("numberTimeout").run())
      expect(error?.code).toBe("RUNTIME_DURATION_INVALID")
    })

    it("runs with a Duration timeout that includes fractional milliseconds", async () => {
      expect(await within(async () => await useSandboxTask("fast").run())).toEqual([undefined, "ok"])
    })

    it("takes cpu and memory like useSandbox", async () => {
      setSandboxTaskRuntimeConfig({ ...host.config(), cpu: 1, memory: 512 })
      expect(await within(async () => await useSandboxTask("fast").run())).toEqual([undefined, "ok"])
    })

    it.runIf(host.capabilities.reuse)("reuses the Sandbox that sandboxId names, and its files, on the next run", async () => {
      expect(await within(async () => await useSandboxTask("keeps").run({ write: "once" }))).toEqual([undefined, "once"])
      expect(await within(async () => await useSandboxTask("keeps").run())).toEqual([undefined, null])
      const sandboxId = `reuse-${randomUUID()}`
      expect(await within(async () => await useSandboxTask("keeps").run({ write: "kept" }, { sandboxId }))).toEqual([undefined, "kept"])
      expect(await within(async () => await useSandboxTask("keeps").run({}, { sandboxId }))).toEqual([undefined, "kept"])
    })

    it.runIf(!!host.beforeNextHandler)("cleans cancelled invocation files before resuming the named Sandbox", async () => {
      const sandboxId = `cancel-${randomUUID()}`
      const controller = new AbortController()
      const reason = new Error("stop after staging")
      const taskHandle = useSandboxTask("staging")
      host.beforeNextHandler!(() => controller.abort(reason))
      await expect(within(async () => await taskHandle.run(undefined, { sandboxId, signal: controller.signal }))).rejects.toBe(reason)
      expect(await within(async () => await taskHandle.run(undefined, { sandboxId }))).toEqual([undefined, []])
    })

    it.runIf(!host.capabilities.reuse)("returns SANDBOX_OPERATION_UNSUPPORTED for sandboxId", async () => {
      const [error, data] = await within(async () => await useSandboxTask("keeps").run({}, { sandboxId: "reuse" }))
      expect(data).toBeUndefined()
      expect(error).toMatchObject({ code: "SANDBOX_OPERATION_UNSUPPORTED", status: 501, data: { operation: "reuse" } })
    })

    it.runIf(host.capabilities.warmStart)("starts a run from a snapshot of the prepared Task, so the install does not run again", async () => {
      const [error, snapshot] = await within(async () => await useSandboxTask("warm").snapshot({ expiration: "1d" }))
      expect(error).toBeUndefined()
      expect(snapshot?.id).toEqual(expect.any(String))
      const installLog = join(bin!, "install-log")
      const installed = await readFile(installLog, "utf8")
      expect(await within(async () => await useSandboxTask("warm").run(undefined, { snapshot: snapshot!.id }))).toEqual([undefined, "installed\n"])
      expect(await readFile(installLog, "utf8")).toBe(installed)
    })

    it.runIf(host.capabilities.reuse && host.capabilities.warmStart)("rejects a snapshot together with a named Sandbox", async () => {
      const [error, data] = await within(async () => await useSandboxTask("warm").run(undefined, { sandboxId: "named", snapshot: "snap_missing" }))
      expect(data).toBeUndefined()
      expect(error).toMatchObject({ code: "SANDBOX_TASK_RUN_OPTIONS_VALIDATION", status: 400 })
    })

    it.runIf(!host.capabilities.warmStart)("returns SANDBOX_OPERATION_UNSUPPORTED for snapshot() and the snapshot option", async () => {
      const [saveError] = await within(async () => await useSandboxTask("warm").snapshot())
      expect(saveError).toMatchObject({ code: "SANDBOX_OPERATION_UNSUPPORTED", status: 501, data: { operation: "warmStart" } })
      const [runError] = await within(async () => await useSandboxTask("warm").run(undefined, { snapshot: "snap_missing" }))
      expect(runError).toMatchObject({ code: "SANDBOX_OPERATION_UNSUPPORTED", status: 501, data: { operation: "warmStart" } })
    })

    it("returns SANDBOX_TASK_R0053 for an unknown Task", async () => {
      const [error] = await within(async () => await useSandboxTask("missing").run())
      expect(error?.code).toBe("SANDBOX_TASK_R0053")
    })
  })
}

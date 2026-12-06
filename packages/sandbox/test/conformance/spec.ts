import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { defineCapabilityConformance, expectDocsMatrix } from "../../../internal/test-utils/conformance.ts"
import { useSandbox } from "../../src/index.ts"

import type { SandboxHandle } from "../../src/index.ts"
import type { SandboxConformanceHost } from "./host.ts"

const TEST_TIMEOUT = 30_000
const providersPage = new URL("../../../../docs/content/docs/guides/sandbox-providers.md", import.meta.url)

export function defineSandboxConformance(host: SandboxConformanceHost): void {
  function open(): SandboxHandle {
    return useSandbox(undefined, { ...host.options?.(), driver: host.driver() })
  }

  async function within<T>(run: (sandbox: SandboxHandle) => Promise<T>): Promise<T> {
    const sandbox = open()
    try {
      return await run(sandbox)
    }
    finally {
      await sandbox.close()
    }
  }

  describe(`sandbox conformance: ${host.name}`, { timeout: TEST_TIMEOUT }, () => {
    beforeAll(async () => {
      await host.setup()
    }, TEST_TIMEOUT)
    afterAll(async () => {
      await host.teardown()
    })

    it("uses the driver and the capabilities of the driver subpath", () => {
      const sandbox = open()
      expect(sandbox.driver).toBe(host.name)
      expect(sandbox.capabilities).toBe(host.capabilities)
    })

    it("matches its column of the capability table in the providers guide", async () => {
      await expectDocsMatrix(providersPage, { [host.column]: host.capabilities })
    })

    defineCapabilityConformance({
      primitive: "SANDBOX",
      capabilities: host.capabilities,
      facts: ["credentials", "homeState", "hostCwd", "networkPolicy"],
      operations: {
        execStdin: async () => await within(async sandbox => await sandbox.exec("cat", [], { stdin: "input" })),
        ports: async () => await within(async sandbox => await sandbox.expose(host.port)),
        rename: async () => await within(async (sandbox) => {
          await sandbox.files.writeFile("from.txt", "moved")
          return await sandbox.files.rename("from.txt", "to.txt")
        }),
        spawn: async () => await within(async (sandbox) => {
          const [error, process] = await sandbox.spawn("sh", ["-c", "printf spawned"])
          await process?.wait()
          return [error, process]
        }),
      },
    })

    it("returns the exit code and the output of a command", async () => {
      await within(async (sandbox) => {
        const [error, result] = await sandbox.exec("sh", ["-c", "printf out; printf err >&2; exit 3"])
        expect(error).toBeUndefined()
        expect(result).toEqual({ exitCode: 3, stderr: "err", stdout: "out" })
      })
    })

    it("gives the command its env", async () => {
      await within(async (sandbox) => {
        const [error, result] = await sandbox.exec("sh", ["-c", "printf %s \"$GREETING\""], { env: { GREETING: "hello" } })
        expect(error).toBeUndefined()
        expect(result?.stdout).toBe("hello")
      })
    })

    it.runIf(host.capabilities.execStdin)("gives the command its stdin", async () => {
      await within(async (sandbox) => {
        const [error, result] = await sandbox.exec("cat", [], { stdin: new Uint8Array([105, 110]) })
        expect(error).toBeUndefined()
        expect(result?.stdout).toBe("in")
      })
    })

    it("writes text and bytes and reads them back", async () => {
      await within(async (sandbox) => {
        const bytes = new Uint8Array([0, 1, 127, 128, 255])
        expect(await sandbox.files.writeFile("nested/text.txt", "text", { recursive: true })).toEqual([undefined, undefined])
        expect(await sandbox.files.appendFile("nested/text.txt", " more")).toEqual([undefined, undefined])
        expect(await sandbox.files.writeFile("bytes.bin", bytes)).toEqual([undefined, undefined])
        expect(await sandbox.files.readFile("nested/text.txt")).toEqual([undefined, "text more"])
        expect(await sandbox.files.readFile("bytes.bin", { encoding: "binary" })).toEqual([undefined, bytes])
        expect(await sandbox.files.copyFile("bytes.bin", "copy.bin")).toEqual([undefined, undefined])
        expect(await sandbox.files.readFile("copy.bin", { encoding: "binary" })).toEqual([undefined, bytes])
      })
    })

    it("lists, stats, and removes files", async () => {
      await within(async (sandbox) => {
        await sandbox.files.writeFile("listed.txt", "four")
        expect(await sandbox.files.stat("listed.txt")).toEqual([undefined, { path: "listed.txt", size: 4, type: "file" }])
        const [listError, entries] = await sandbox.files.list(".")
        expect(listError).toBeUndefined()
        expect(entries?.map(entry => entry.name)).toContain("listed.txt")
        expect(await sandbox.files.exists("listed.txt")).toEqual([undefined, true])
        expect(await sandbox.files.rm("listed.txt")).toEqual([undefined, undefined])
        expect(await sandbox.files.exists("listed.txt")).toEqual([undefined, false])
        const [error] = await sandbox.files.readFile("listed.txt")
        expect(error?.code).toBe("SANDBOX_FILE_NOT_FOUND")
        const [statError] = await sandbox.files.stat("listed.txt")
        expect(statError?.code).toBe("SANDBOX_FILE_NOT_FOUND")
      })
    })

    it("shares one folder between commands and files", async () => {
      await within(async (sandbox) => {
        await sandbox.exec("sh", ["-c", "printf made > made.txt"])
        expect(await sandbox.files.readFile("made.txt")).toEqual([undefined, "made"])
        await sandbox.files.writeFile("written.txt", "written")
        const [, result] = await sandbox.exec("cat", ["written.txt"])
        expect(result?.stdout).toBe("written")
      })
    })

    it.runIf(host.capabilities.spawn)("streams the output of a process", async () => {
      await within(async (sandbox) => {
        const [error, process] = await sandbox.spawn("sh", ["-c", "printf streamed"])
        expect(error).toBeUndefined()
        if (!process) throw new Error("spawn() returned no process")
        expect(await new Response(process.stdout).text()).toBe("streamed")
        expect(await process.wait()).toMatchObject({ code: 0 })
      })
    })

    it("closes once and returns SANDBOX_CLOSED after close", async () => {
      const sandbox = open()
      const [, ready] = await sandbox.exec("true")
      expect(ready?.exitCode).toBe(0)
      await sandbox.close()
      await sandbox.close()
      const [error] = await sandbox.exec("true")
      expect(error?.code).toBe("SANDBOX_CLOSED")
    })
  })
}

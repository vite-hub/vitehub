import { realpath, symlink } from "node:fs/promises"
import { join } from "node:path"

import { afterEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from "vitest"

import { inspectCapabilities } from "@vite-hub/runtime/capabilities"

import { failed, sandboxErrors } from "../src/errors.ts"
import { useSandbox } from "../src/index.ts"
import { setSandboxDriver } from "../src/internal/state.ts"
import * as drivers from "../src/capabilities.ts"
import { deferred } from "./support/fs.ts"
import { tempRoot } from "./support/temp-root.ts"

import type { CommandResult, SandboxRuntime } from "../src/index.ts"

afterEach(() => {
  setSandboxDriver(undefined)
})

const root = () => tempRoot("vitehub-use-sandbox-")

describe("useSandbox", () => {
  it("runs a command and returns a tuple with exitCode", async () => {
    const sandbox = useSandbox(undefined, { driver: "trusted-host", cwd: await root() })
    const [error, result] = await sandbox.exec("sh", ["-c", "printf hi; exit 3"], { timeout: "30s" })
    expect(error).toBeUndefined()
    expect(result).toEqual({ exitCode: 3, stderr: "", stdout: "hi" })
    expectTypeOf(result).toEqualTypeOf<CommandResult | undefined>()
    await sandbox.close()
  })

  it("keeps the retryable flag of the driver on error.retryable", () => {
    const lost = Object.assign(new Error("Network connection lost."), { retryable: true })
    const error = failed(sandboxErrors.SANDBOX_COMMAND_FAILED({ cause: new Error("wrapped", { cause: lost }), command: "true" }))
    expect(error.retryable).toBe(true)
    expect(error.data).toBeUndefined()
    expect(failed(sandboxErrors.SANDBOX_COMMAND_FAILED({ cause: new Error("plain"), command: "true" })).retryable).toBeUndefined()
  })

  it("uses the file grammar of the runtime", async () => {
    const sandbox = useSandbox(undefined, { driver: "trusted-host", cwd: await root() })
    expect(await sandbox.fs.writeFile("notes/a.txt", "hello", { recursive: true })).toEqual([undefined, undefined])
    expect(await sandbox.fs.appendFile("notes/a.txt", " world")).toEqual([undefined, undefined])
    expect(await sandbox.fs.readFile("notes/a.txt")).toEqual([undefined, "hello world"])
    expect((await sandbox.fs.stat("notes/a.txt"))[1]).toMatchObject({ path: "notes/a.txt", type: "file" })
    expect(await sandbox.fs.copyFile("notes/a.txt", "notes/b.txt")).toEqual([undefined, undefined])
    expect(await sandbox.fs.rename("notes/b.txt", "notes/c.txt")).toEqual([undefined, undefined])
    const [, entries] = await sandbox.fs.list("notes")
    expect(entries?.map(entry => entry.name).sort()).toEqual(["a.txt", "c.txt"])
    const [missing] = await sandbox.fs.readFile("nope.txt")
    expect(missing?.code).toBe("SANDBOX_FILE_NOT_FOUND")
    expect(await sandbox.fs.rm("nope.txt", { force: true })).toEqual([undefined, undefined])
    await sandbox.close()
  })

  it("returns SANDBOX_OPERATION_UNSUPPORTED with the reason of the driver", async () => {
    const sandbox = useSandbox("build", { driver: "crabbox" })
    expect(sandbox.capabilities.execStdin).toBe(false)
    const [error] = await sandbox.exec("cat", [], { stdin: "x" })
    expect(error?.code).toBe("SANDBOX_OPERATION_UNSUPPORTED")
    expect(error?.data).toEqual({ driver: "crabbox", operation: "execStdin", reason: expect.stringContaining("SSH") })
  })

  it("returns SANDBOX_CLOSED after close", async () => {
    const sandbox = useSandbox(undefined, { driver: "trusted-host", cwd: await root() })
    await sandbox.close()
    const [error] = await sandbox.exec("true")
    expect(error?.code).toBe("SANDBOX_CLOSED")
  })

  it("does not open a session when close runs during the first operation", async () => {
    const sandbox = useSandbox(undefined, { driver: "trusted-host", cwd: await root() })
    const opening = sandbox.open()
    await sandbox.close()
    const [error, session] = await opening
    expect(error?.code).toBe("SANDBOX_CLOSED")
    expect(session).toBeUndefined()
  })

  it("stats the current directory", async () => {
    const sandbox = useSandbox(undefined, { driver: "trusted-host", cwd: await root() })
    expect(await sandbox.fs.stat(".")).toEqual([undefined, { path: ".", size: 0, type: "directory" }])
    expect((await sandbox.fs.stat("/"))[1]).toMatchObject({ type: "directory" })
    await sandbox.close()
  })

  it("stats files, directories, symlinks, missing paths, and ENOTDIR directly on trusted-host", async () => {
    const cwd = await root()
    const sandbox = useSandbox(undefined, { driver: "trusted-host", cwd })
    onTestFinished(() => sandbox.close())
    expect(await sandbox.fs.writeFile("notes/a.txt", "hello", { recursive: true })).toEqual([undefined, undefined])
    await symlink(join(cwd, "notes/a.txt"), join(cwd, "notes/link.txt"))
    await symlink(join(cwd, "notes/missing.txt"), join(cwd, "notes/dangling.txt"))

    expect(await sandbox.fs.stat("notes/a.txt")).toEqual([undefined, { path: "notes/a.txt", size: 5, type: "file" }])
    expect(await sandbox.fs.stat("notes")).toEqual([undefined, { path: "notes", size: 0, type: "directory" }])
    expect(await sandbox.fs.stat("notes/link.txt")).toEqual([undefined, { path: "notes/link.txt", size: 0, type: "symlink" }])
    expect(await sandbox.fs.stat("notes/dangling.txt")).toEqual([undefined, { path: "notes/dangling.txt", size: 0, type: "symlink" }])
    expect((await sandbox.fs.stat("notes/missing.txt"))[0]?.code).toBe("SANDBOX_FILE_NOT_FOUND")
    expect((await sandbox.fs.stat("notes/a.txt/child"))[0]?.code).toBe("SANDBOX_FILE_NOT_FOUND")
  })

  it("falls back to listing the parent directory when a custom runtime omits fs.stat", async () => {
    let listCalls = 0
    const runtime: SandboxRuntime = {
      name: "custom-no-stat",
      async prepare(input) {
        return {
          cache: { state: "disposable" },
          environment: { env: {} },
          executionAuthority: {
            credentials: "unknown",
            environment: "selected",
            filesystem: { access: "read-write", scope: "sandbox" },
            isolation: "none",
            network: "none",
            processes: "arbitrary",
          },
          identity: input.identity,
          requirements: [],
          runtime: "custom-no-stat",
          workspace: { state: "disposable", workDir: "." },
        }
      },
      async open(_input, options) {
        return {
          cwd: "/workspace",
          executionAuthority: options.executionAuthority,
          id: "custom-no-stat-1",
          fs: {
            async exists(path) { return path === "/workspace" || path === "/" },
            async list(path) {
              listCalls++
              if (path === "/workspace") {
                return [
                  { path: "/workspace/file.ts", size: 9, type: "file" },
                  { path: "/workspace/dir", size: 4096, type: "directory" },
                  { path: "/workspace/link", size: 12, type: "symlink" },
                ]
              }
              return []
            },
            async mkdir() {},
            async readFile() { return null },
            async rm() {},
            async writeFile() {},
          },
          async close() {},
          async exec() { return { code: 0, ok: true, stderr: "", stdout: "" } },
        }
      },
    }
    const sandbox = useSandbox(undefined, { driver: runtime })
    onTestFinished(() => sandbox.close())

    expect(await sandbox.fs.stat("file.ts")).toEqual([undefined, { path: "file.ts", size: 9, type: "file" }])
    expect(await sandbox.fs.stat("dir")).toEqual([undefined, { path: "dir", size: 0, type: "directory" }])
    expect(await sandbox.fs.stat("link")).toEqual([undefined, { path: "link", size: 0, type: "symlink" }])
    expect((await sandbox.fs.stat("missing.ts"))[0]?.code).toBe("SANDBOX_FILE_NOT_FOUND")
    expect(listCalls).toBe(4)
  })

  it("reports pending while the driver is still opening", async () => {
    const entered = deferred()
    const released = deferred()
    const sandbox = useSandbox(undefined, {
      driver: { kind: "vercel", async create() {
        entered.resolve()
        await released.promise
        throw new Error("open failed")
      } },
    })
    onTestFinished(async () => {
      released.resolve()
      await sandbox.close()
    })
    const opening = sandbox.open()
    await entered.promise
    expect((await sandbox.status())[1]?.state).toBe("pending")
    released.resolve()
    await sandbox.close()
    expect((await opening)[0]?.code).toBe("SANDBOX_OPEN_FAILED")
  })

  it("uses the exposed origin and lets the caller handle redirects", async () => {
    const sandbox = useSandbox(undefined, { driver: "trusted-host", cwd: await root() })
    const send = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init)
      expect(request.url).toBe("http://127.0.0.1:3000/path?query=1")
      expect(request.method).toBe("POST")
      expect(await request.text()).toBe("sent")
      expect(request.redirect).toBe("manual")
      return Response.redirect("http://127.0.0.1:3000/next")
    })
    onTestFinished(async () => {
      send.mockRestore()
      await sandbox.close()
    })
    const [error, response] = await sandbox.fetch(3000, new Request("https://sandbox.test/path?query=1", { body: "sent", method: "POST" }))
    expect(error).toBeUndefined()
    expect(response?.status).toBe(302)
    expect(send).toHaveBeenCalledOnce()
  })

  it("reads the driver of the app config, and throws without one", async () => {
    expect(() => useSandbox()).toThrow(expect.objectContaining({ code: "SANDBOX_DRIVER_MISSING" }))
    setSandboxDriver("container")
    expect(useSandbox().driver).toBe("container")
    expect(useSandbox().capabilities.ports).toBe(false)
  })

  it("opens the session of the driver and shares it with close", async () => {
    const cwd = await root()
    const sandbox = useSandbox(undefined, { driver: "trusted-host", cwd })
    const [planError, plan] = await sandbox.plan()
    expect(planError).toBeUndefined()
    expect(plan?.runtime).toBe("trusted-host")
    const [error, session] = await sandbox.open()
    expect(error).toBeUndefined()
    if (!session) throw new Error("The Sandbox did not open.")
    expect((await sandbox.open())[1]).toBe(session)
    expect((await session.exec("pwd")).stdout.trim()).toBe(await realpath(cwd))
    await sandbox.close()
    expect((await sandbox.open())[0]?.code).toBe("SANDBOX_CLOSED")
  })

  it("passes context to the option functions", async () => {
    const cwd = await root()
    const sandbox = useSandbox(undefined, { context: { cwd }, cwd: context => context.cwd, driver: "trusted-host" })
    const [, plan] = await sandbox.plan()
    expect(plan?.workspace.path).toBe(cwd)
    await sandbox.close()
  })

  it("gives a reason for each false flag of each driver", () => {
    for (const capabilities of Object.values(drivers)) {
      const report = inspectCapabilities(capabilities)
      for (const [key, value] of Object.entries(report?.flags ?? {})) if (value === false) expect(report?.reasons[key], `${report?.driver}.${key}`).toBeTruthy()
    }
  })
})

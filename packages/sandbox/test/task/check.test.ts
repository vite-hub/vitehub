import { chmod, mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { unknownExecutionAuthority } from "@vite-hub/runtime"

const providerMocks = vi.hoisted(() => ({ check: vi.fn(), open: vi.fn() }))

vi.mock("@vite-hub/internal/runtime/cloudflare-env", () => ({ getActiveCloudflareEnv: () => ({ SANDBOX: cloudflareNamespace }) }))

vi.mock("#vitehub-sandbox-task-provider-loader", () => ({
  loadSandboxTaskRuntimeProvider: async () => ({
    resolveTaskSandbox: async ({ provider }: { provider: { driver: "cloudflare" | "vercel" } }) => ({
      capabilities: { exec: true },
      check: providerMocks.check,
      provider: provider.driver,
      resolveSandbox: async () => ({ plan: { executionAuthority: unknownExecutionAuthority }, open: providerMocks.open }),
    }),
  }),
}))

import { sandboxErrorDiagnostics } from "../../src/error-diagnostics.ts"
import { useSandboxTask } from "../../src/task/index.ts"
import { resolveCloudflareTaskSandbox } from "../../src/task/runtime/providers/cloudflare.ts"
import { resolveContainerTaskSandbox } from "../../src/task/runtime/providers/container.ts"
import { resolveLocalTaskSandbox } from "../../src/task/runtime/providers/local.ts"
import { resolveVercelTaskSandbox } from "../../src/task/runtime/providers/vercel.ts"
import { toSandboxTaskError } from "../../src/task/runtime/error-normalization.ts"
import { resetSandboxTaskRuntimeState, setSandboxTaskRuntimeConfig, setSandboxTaskRuntimeRegistry } from "../../src/task/runtime/state.ts"

const vercelEnv = ["VERCEL", "VERCEL_URL", "VERCEL_OIDC_TOKEN", "VERCEL_OIDC_TOKEN_FILE", "VERCEL_TOKEN", "VERCEL_TEAM_ID", "VERCEL_PROJECT_ID", "VITE_SANDBOX_TOKEN", "VITE_SANDBOX_TEAM_ID", "VITE_SANDBOX_PROJECT_ID"]
const cloudflareNamespace = { idFromName: vi.fn((name: string) => name), get: vi.fn() }

beforeEach(() => {
  providerMocks.check.mockReset()
  providerMocks.open.mockReset()
  setSandboxTaskRuntimeConfig({ driver: "cloudflare" })
  setSandboxTaskRuntimeRegistry({ review: { bundle: { entry: "index.mjs", modules: { "index.mjs": "export default async () => 1" } } } })
})

afterEach(() => {
  resetSandboxTaskRuntimeState()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe("useSandboxTask().check", () => {
  it("returns the provider when it is configured, and opens no Sandbox", async () => {
    expect(await useSandboxTask("review").check()).toEqual([undefined, { provider: "cloudflare", capabilities: { exec: true }, executionAuthority: unknownExecutionAuthority }])
    expect(providerMocks.check).toHaveBeenCalledOnce()
    expect(providerMocks.open).not.toHaveBeenCalled()
  })

  it("returns the code that a run would get when the provider is not configured", async () => {
    providerMocks.check.mockRejectedValue(sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_CONTAINER_MISSING())
    const [error, data] = await useSandboxTask("review").check()
    expect(data).toBeUndefined()
    expect(error).toMatchObject({ code: "SANDBOX_TASK_CLOUDFLARE_CONTAINER_MISSING" })
    expect(providerMocks.open).not.toHaveBeenCalled()
  })

  it("returns an error for an unknown task", async () => {
    const [error] = await useSandboxTask("missing").check()
    expect(error).toMatchObject({ code: "SANDBOX_TASK_R0053" })
  })

  it("throws the abort reason when the signal is aborted", async () => {
    const controller = new AbortController()
    controller.abort(new Error("stop"))
    await expect(useSandboxTask("review").check({ signal: controller.signal })).rejects.toThrow("stop")
  })
})

describe("provider checks", () => {
  it("cloudflare: checks the normalized shared Sandbox ID", async () => {
    const failed = sandboxErrorDiagnostics.SANDBOX_CLOUDFLARE_CONTAINER_START_FAILED({ detail: "start failed" })
    cloudflareNamespace.get.mockImplementation((id: string) => ({
      check: async () => { if (id === "review-shared") throw failed },
    }))
    const shared = await resolveCloudflareTaskSandbox({ local: {}, provider: { driver: "cloudflare", sandboxId: "Review-Shared", normalizeId: true } })
    const error = await shared.check().catch((value: unknown) => value)
    expect(toSandboxTaskError(error)).toMatchObject({ code: "SANDBOX_TASK_CLOUDFLARE_CONTAINER_START_FAILED" })
    expect(cloudflareNamespace.idFromName).toHaveBeenLastCalledWith("review-shared")
  })

  it("container: fails with SANDBOX_TASK_DOCKER_UNAVAILABLE when the Docker CLI cannot reach a daemon", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vitehub-docker-check-"))
    const down = join(dir, "docker-down")
    const up = join(dir, "docker-up")
    await writeFile(down, "#!/bin/sh\necho 'Cannot connect to the Docker daemon' >&2\nexit 1\n")
    await writeFile(up, `#!/bin/sh\ncase "$1" in\nversion) echo 28.0.0 ;;\ninfo) echo '{"OSType":"linux","OperatingSystem":"Docker Desktop","KernelVersion":"linuxkit","SecurityOptions":[]}' ;;\n*) exit 1 ;;\nesac\n`)
    await chmod(down, 0o755)
    await chmod(up, 0o755)

    const missing = await resolveContainerTaskSandbox({ provider: { driver: "container", docker: join(dir, "absent") } })
    await expect(missing.check!()).rejects.toMatchObject({ code: "SANDBOX_TASK_DOCKER_UNAVAILABLE", message: expect.stringContaining("not installed") })
    const stopped = await resolveContainerTaskSandbox({ provider: { driver: "container", docker: down } })
    await expect(stopped.check!()).rejects.toMatchObject({ code: "SANDBOX_TASK_DOCKER_UNAVAILABLE", message: expect.stringContaining("Cannot connect") })
    const running = await resolveContainerTaskSandbox({ provider: { driver: "container", docker: ` ${up} ` } })
    await expect(running.check!()).resolves.toBeUndefined()
    const desktop = await resolveContainerTaskSandbox({ provider: { driver: "container", docker: up, networkPolicy: "deny-all" } })
    await expect(desktop.check!()).rejects.toThrow("rootful Docker Engine on native Linux")
    await writeFile(up, "#!/bin/sh\necho 27.0.0\n")
    await expect(running.check!()).rejects.toThrow("Docker Engine 28 or newer")
  })

  it("local host process: is always available", async () => {
    if (process.platform === "win32") return
    await expect((await resolveLocalTaskSandbox({ unsafeHostProcess: true })).check!()).resolves.toBeUndefined()
  })

  it("vercel: needs credentials or the deployment OIDC token", async () => {
    for (const name of vercelEnv) vi.stubEnv(name, "")
    vi.stubEnv("VERCEL", "1")
    const without = await resolveVercelTaskSandbox({ local: {}, provider: { driver: "vercel" } })
    const error = await without.check!().catch((value: unknown) => value)
    expect(error).toMatchObject({ code: "SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING", fix: expect.stringContaining("VERCEL_TOKEN") })
    expect(toSandboxTaskError(error)).toMatchObject({ code: "SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING" })
    const sandbox = await without.resolveSandbox([])
    await expect(sandbox.open()).rejects.toMatchObject({ code: "SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING" })

    await expect((await resolveVercelTaskSandbox({ local: {}, provider: { driver: "vercel", token: "t", teamId: "team", projectId: "project" } })).check!()).resolves.toBeUndefined()
    const payload = Buffer.from(JSON.stringify({ owner_id: "team", project_id: "project", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")
    const oidc = `header.${payload}.signature`
    vi.stubEnv("VERCEL_OIDC_TOKEN", oidc)
    await expect(without.check!()).resolves.toBeUndefined()
    vi.stubEnv("VERCEL_OIDC_TOKEN", "")
    const tokenFile = join(await mkdtemp(join(tmpdir(), "vitehub-oidc-check-")), "token")
    await writeFile(tokenFile, oidc)
    vi.stubEnv("VERCEL_OIDC_TOKEN_FILE", tokenFile)
    await expect(without.check!()).resolves.toBeUndefined()
    vi.stubEnv("VERCEL_OIDC_TOKEN_FILE", "")
    vi.stubGlobal(Symbol.for("@vercel/request-context"), { get: () => ({ headers: { "x-vercel-oidc-token": oidc } }) })
    await expect(without.check!()).resolves.toBeUndefined()
  }, 60_000)
})

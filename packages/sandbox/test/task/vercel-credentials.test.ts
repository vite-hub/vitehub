import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

const vercel = vi.hoisted(() => ({ failure: undefined as Error | undefined }))

vi.mock("@vercel/sandbox", () => ({
  Sandbox: {
    async create() {
      throw vercel.failure
    },
  },
}))

vi.mock("#vitehub-sandbox-task-provider-loader", async () => {
  const { resolveVercelTaskSandbox } = await import("../../src/task/runtime/providers/vercel.ts")
  return { loadSandboxTaskRuntimeProvider: async () => ({ resolveTaskSandbox: resolveVercelTaskSandbox }) }
})

import { loadVercelSandbox } from "../../src/vercel.ts"
import { runSandboxTaskRuntime } from "../../src/task/runtime/runtime.ts"
import { resetSandboxTaskRuntimeState, setSandboxTaskRuntimeConfig, setSandboxTaskRuntimeRegistry } from "../../src/task/runtime/state.ts"
import { lacksVercelCredentialsAtBuild } from "../../src/task/vercel-credentials.ts"

function oidcContextError(name: string) {
  const error = new Error("Could not get credentials from OIDC context.")
  error.name = name
  return error
}

function registerTask() {
  setSandboxTaskRuntimeConfig({ driver: "vercel" })
  setSandboxTaskRuntimeRegistry({
    hello: {
      bundle: { entry: "index.mjs", modules: { "index.mjs": "export default () => 'hello'" } },
      options: {},
    },
  })
}

const credentialEnvNames = ["VERCEL", "VERCEL_OIDC_TOKEN", "VERCEL_TOKEN", "VITE_SANDBOX_TOKEN", "VERCEL_TEAM_ID", "VITE_SANDBOX_TEAM_ID", "VERCEL_PROJECT_ID", "VITE_SANDBOX_PROJECT_ID"]
const tempDirs: string[] = []

afterEach(async () => {
  vercel.failure = undefined
  resetSandboxTaskRuntimeState()
  vi.unstubAllEnvs()
  await Promise.all(tempDirs.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe("Vercel Sandbox with no credentials", () => {
  it.each(["LocalOidcContextError", "VercelOidcContextError"])("names a %s with SANDBOX_VERCEL_CREDENTIALS_MISSING", async (name) => {
    vercel.failure = oidcContextError(name)
    const create = await loadVercelSandbox()

    await expect(create({})).rejects.toMatchObject({
      code: "SANDBOX_VERCEL_CREDENTIALS_MISSING",
      fix: expect.stringContaining("`npx vercel link`"),
      cause: vercel.failure,
    })
  })

  it("keeps other Vercel errors as they are", async () => {
    vercel.failure = new Error("Status code 500 is not ok")
    const create = await loadVercelSandbox()

    await expect(create({})).rejects.toBe(vercel.failure)
  })

  it("returns SANDBOX_TASK_RUN_FAILED with the credential fix from a Sandbox Task run", async () => {
    vercel.failure = oidcContextError("LocalOidcContextError")
    registerTask()

    const [error] = await runSandboxTaskRuntime("hello")

    expect(error).toMatchObject({
      code: "SANDBOX_TASK_RUN_FAILED",
      status: 500,
      data: { name: "hello", code: "SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING" },
      fix: expect.stringContaining("`npx vercel env pull`"),
      cause: { code: "SANDBOX_TASK_VERCEL_CREDENTIALS_MISSING" },
    })
  })

  it("keeps the generic fix for a failure with no named code", async () => {
    vercel.failure = new Error("Status code 500 is not ok")
    registerTask()

    const [error] = await runSandboxTaskRuntime("hello")

    expect(error).toMatchObject({
      code: "SANDBOX_TASK_RUN_FAILED",
      data: { code: "SANDBOX_TASK_RUNTIME_ERROR" },
      fix: expect.stringContaining("Read `error.cause`"),
    })
  })
})

describe("lacksVercelCredentialsAtBuild", () => {
  it("is true only when the options and the env name no credential", () => {
    expect(lacksVercelCredentialsAtBuild({ token: "", teamId: " ", projectId: "" }, {})).toBe(true)
    expect(lacksVercelCredentialsAtBuild({ token: "token" }, {})).toBe(false)
    expect(lacksVercelCredentialsAtBuild({}, { VERCEL_PROJECT_ID: "prj" })).toBe(false)
    expect(lacksVercelCredentialsAtBuild({}, { VITE_SANDBOX_TOKEN: "token" })).toBe(false)
    expect(lacksVercelCredentialsAtBuild({}, { VERCEL_OIDC_TOKEN: "jwt" })).toBe(false)
    expect(lacksVercelCredentialsAtBuild({}, { VERCEL: "1" })).toBe(false)
  })
})

async function createVercelApp() {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-sandbox-vercel-credentials-"))
  tempDirs.push(rootDir)
  await writeFile(join(rootDir, "package.json"), JSON.stringify({ name: "vercel-credentials-fixture", private: true, type: "module" }))
  await symlink(resolve(import.meta.dirname, "../../../../node_modules"), join(rootDir, "node_modules"), "dir")
  await mkdir(join(rootDir, "src"), { recursive: true })
  await writeFile(join(rootDir, "src/hello.sandbox-task.ts"), [
    `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
    `export default defineSandboxTask({ handler: async () => "hello" })`,
    ``,
  ].join("\n"))
  return rootDir
}

async function buildHints(rootDir: string, files: Record<string, string> = {}) {
  for (const [file, contents] of Object.entries(files)) await writeFile(join(rootDir, file), contents)
  const { hubSandboxTask } = await import("../../src/task/vite.ts")
  const plugin = hubSandboxTask({ driver: "vercel" })
  const configHook = plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => Promise<unknown>
  const configResolved = plugin.configResolved as unknown as (config: Record<string, unknown>) => Promise<unknown>
  const warn = vi.fn<(message: string) => void>()
  await configHook({ root: rootDir }, { command: "build", mode: "production" })
  await configResolved({ root: rootDir, command: "build", mode: "production", resolve: { alias: [] }, logger: { warn } })
  const report = JSON.parse(await readFile(join(rootDir, ".vitehub/hints.json"), "utf8")) as { hints: Array<{ code: string }> }
  return { codes: report.hints.map(hint => hint.code), warnings: warn.mock.calls.map(([message]) => message) }
}

describe("Vercel credentials build hint", () => {
  it("reports SANDBOX_TASK_VERCEL_CREDENTIALS_NOT_AT_BUILD when a build sees no credentials", async () => {
    for (const name of credentialEnvNames) vi.stubEnv(name, undefined)
    const { codes, warnings } = await buildHints(await createVercelApp())

    expect(codes).toEqual(["SANDBOX_TASK_VERCEL_CREDENTIALS_NOT_AT_BUILD"])
    expect(warnings.join("\n")).toContain("`npx vercel link`")
  })

  it("reports nothing when .env.local has the Vercel OIDC token", async () => {
    for (const name of credentialEnvNames) vi.stubEnv(name, undefined)
    const { codes } = await buildHints(await createVercelApp(), { ".env.local": "VERCEL_OIDC_TOKEN=jwt\n" })

    expect(codes).toEqual([])
  })
})

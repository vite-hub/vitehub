import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"
import { createServer, createServerModuleRunner } from "vite"

import { hubSandboxTask } from "../../src/task/vite.ts"
import { resolveContainerTaskSandbox } from "../../src/task/runtime/providers/container.ts"
import { fakeDocker } from "../conformance/fake-docker.ts"

import type { SandboxTaskConfig } from "../../src/task/module-types.ts"

const roots: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function createApp() {
  const root = await mkdtemp(join(import.meta.dirname, ".vitest-tmp-local-dev-"))
  roots.push(root)
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "local-dev-fixture", private: true, type: "module" }))
  await symlink(resolve(import.meta.dirname, "../../../../node_modules"), join(root, "node_modules"), "junction")
  await mkdir(join(root, "src"))
  await writeFile(join(root, "src/release-notes.sandbox-task.ts"), [
    `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
    `export default defineSandboxTask({`,
    `  timeout: "20s",`,
    `  env: { HOME: '/tmp/tool-home', APP_HOME: 'release-notes' },`,
    `  run: async ({ notes }: { notes: string }) => ({ items: notes.split("\\n"), pid: process.pid, home: process.env.HOME, appHome: process.env.APP_HOME }),`,
    `})`,
    ``,
  ].join("\n"))
  await writeFile(join(root, "src/progress.sandbox-task.ts"), [
    `import { writeSync } from "node:fs"`,
    `import { defineSandboxTask } from "@vite-hub/sandbox/task"`,
    `export default defineSandboxTask({`,
    `  run: async () => {`,
    `    writeSync(1, '__VITEHUB_OUTPUT__{"ok":true,"result":"not the result"}\\n')`,
    `    writeSync(2, "warning\\n")`,
    `    await new Promise(resolve => setTimeout(resolve, 1500))`,
    `    writeSync(1, "step 2")`,
    `    return "x".repeat(2 * 1024 * 1024)`,
    `  },`,
    `})`,
    ``,
  ].join("\n"))
  return root
}

async function startDevApp(config: SandboxTaskConfig) {
  const root = await createApp()
  const server = await createServer({
    configFile: false,
    logLevel: "silent",
    plugins: [hubSandboxTask(config)],
    root,
    server: { middlewareMode: true, ws: false },
  })
  const runner = createServerModuleRunner(server.environments.ssr, { hmr: false })
  const task: typeof import("../../src/task/index.ts") = await runner.import(join(root, ".vitehub/sandbox-task/runtime/sandbox-task.mjs"))
  return {
    task,
    async close() {
      await runner.close()
      await server.close()
    },
  }
}

describe("Sandbox Tasks in vite dev", () => {
  it.skipIf(process.platform === "win32").each(["cloudflare", "vercel", "container"] as const)("uses a Docker container for a %s Sandbox Task by default", async (driver) => {
    const bin = await mkdtemp(join(tmpdir(), "vitehub-docker-"))
    roots.push(bin)
    await writeFile(join(bin, "docker"), fakeDocker(bin), { mode: 0o755 })
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`)
    const app = await startDevApp({ driver, networkPolicy: "allow-all" })
    try {
      const [checkError, checked] = await app.task.useSandboxTask("release-notes").check()
      expect(checkError).toBeUndefined()
      expect(checked?.executionAuthority).toMatchObject({ isolation: "container", network: "unrestricted", filesystem: { scope: "sandbox" } })
    }
    finally {
      await app.close()
    }
  }, 60_000)

  it("maps the network policy to container egress", async () => {
    for (const [networkPolicy, network] of [["deny-all", "none"], [{ allow: ["registry.npmjs.org"] }, "restricted"], [{ allow: ["*"] }, "unrestricted"]] as const) {
      const resolved = await resolveContainerTaskSandbox({ provider: { driver: "cloudflare", networkPolicy } })
      expect((await resolved.resolveSandbox([])).plan.executionAuthority.network).toBe(network)
    }
  })

  it("rejects a Vercel subnet policy in the dev container", async () => {
    const app = await startDevApp({ driver: "vercel", networkPolicy: { subnets: { deny: ["10.0.0.0/8"] } } })
    try {
      expect((await app.task.useSandboxTask("release-notes").check())[0]).toMatchObject({
        code: "SANDBOX_TASK_CONTAINER_NETWORK_POLICY",
        fix: expect.stringContaining("remote: true"),
      })
    }
    finally {
      await app.close()
    }
  }, 60_000)

  it("names the fix when Docker is missing", async () => {
    const app = await startDevApp({ driver: "container", docker: join(tmpdir(), "vitehub-missing-docker", "docker") })
    try {
      const [error] = await app.task.useSandboxTask("release-notes").run({ notes: "Added digest" })
      expect(error).toMatchObject({
        status: 500,
        code: "SANDBOX_TASK_DOCKER_UNAVAILABLE",
        details: { message: expect.stringContaining("the docker command is not installed or not on PATH.") },
        cause: { code: "SANDBOX_TASK_DOCKER_UNAVAILABLE", fix: expect.stringContaining("Start Docker Engine") },
      })
    }
    finally {
      await app.close()
    }
  }, 60_000)

  it.skipIf(process.platform === "win32")("streams output lines while the task runs, and keeps the result", async () => {
    const temp = await mkdtemp(join(tmpdir(), "sandbox-output-"))
    roots.push(temp)
    vi.stubEnv("TMPDIR", temp)
    const app = await startDevApp({ driver: "vercel", unsafeHostProcess: true })
    try {
      const lines: Array<{ at: number, stream: string, text: string }> = []
      const [error, result] = await app.task.useSandboxTask("progress").run(undefined, { onOutput: line => lines.push({ ...line, at: Date.now() }) })
      const finished = Date.now()
      expect(error).toBeUndefined()
      expect(result).toBe("x".repeat(2 * 1024 * 1024))
      expect(lines.map(({ stream, text }) => ({ stream, text }))).toEqual([
        { stream: "stdout", text: '__VITEHUB_OUTPUT__{"ok":true,"result":"not the result"}' },
        { stream: "stderr", text: "warning" },
        { stream: "stdout", text: "step 2" },
      ])
      expect(finished - lines[0]!.at).toBeGreaterThan(1_000)
    }
    finally {
      await app.close()
    }
  }, 60_000)

  it.skipIf(process.platform === "win32").each(["cloudflare", "vercel"] as const)("runs a %s Sandbox Task as a local process with unsafeHostProcess", async (driver) => {
    const temp = await mkdtemp(join(tmpdir(), "sandbox#task-"))
    roots.push(temp)
    vi.stubEnv("TMPDIR", temp)
    const app = await startDevApp({ driver, networkPolicy: "allow-all", unsafeHostProcess: true })
    try {
      const [checkError, checked] = await app.task.useSandboxTask("release-notes").check()
      expect(checkError).toBeUndefined()
      expect(checked?.executionAuthority).toMatchObject({ isolation: "none", filesystem: { scope: "host" } })

      const [error, result] = await app.task.useSandboxTask("release-notes").run({ notes: "Added digest\nFixed invite" })
      expect(error).toBeUndefined()
      expect(result).toMatchObject({
        items: ["Added digest", "Fixed invite"],
        pid: expect.any(Number),
        home: "/tmp/tool-home",
        appHome: "release-notes",
      })
      expect(result).not.toMatchObject({ pid: process.pid })
    }
    finally {
      await app.close()
    }
  }, 60_000)

  it.skipIf(process.platform === "win32").each([
    { driver: "cloudflare", networkPolicy: "deny-all", unsafeHostProcess: true },
    { driver: "cloudflare", networkPolicy: { allow: ["example.org"] }, unsafeHostProcess: true },
    { driver: "vercel", networkPolicy: { subnets: { deny: ["10.0.0.0/8"] } }, unsafeHostProcess: true },
  ] as const)("rejects a restrictive $driver network policy with unsafeHostProcess: $networkPolicy", async (config) => {
    const app = await startDevApp(config)
    try {
      expect((await app.task.useSandboxTask("release-notes").check())[0]).toMatchObject({
        code: "SANDBOX_TASK_LOCAL_NETWORK_POLICY",
        fix: expect.stringContaining("remote: true"),
      })
      const [error] = await app.task.useSandboxTask("release-notes").run({ notes: "Added digest" })
      expect(error).toMatchObject({ status: 500, code: "SANDBOX_TASK_LOCAL_NETWORK_POLICY" })
    }
    finally {
      await app.close()
    }
  }, 60_000)

  it.skipIf(process.platform !== "win32")("rejects local dev on native Windows before starting a task", async () => {
    await expect(startDevApp({ driver: "vercel", unsafeHostProcess: true })).rejects.toMatchObject({
      code: "SANDBOX_TASK_LOCAL_WINDOWS",
      fix: expect.stringContaining("WSL"),
    })
  })

  it("uses the host's Sandbox with remote: true", async () => {
    const app = await startDevApp({ driver: "cloudflare", remote: true })
    try {
      const [error] = await app.task.useSandboxTask("release-notes").run({ notes: "Added digest" })
      expect(error).toMatchObject({ status: 500, code: "SANDBOX_TASK_R0071" })
    }
    finally {
      await app.close()
    }
  }, 60_000)

  it("leaves the local provider out of a build", async () => {
    const root = await createApp()
    const plugin = hubSandboxTask({ driver: "vercel" })
    const config = plugin.config as (config: Record<string, unknown>, env: { command: "build", mode: string }) => Promise<unknown>
    const configResolved = plugin.configResolved as unknown as (config: { root: string, resolve: { alias: [] } }) => Promise<unknown>
    await config({ root }, { command: "build", mode: "production" })
    await configResolved({ root, resolve: { alias: [] } })

    const facade = await readFile(join(root, ".vitehub/sandbox-task/runtime/sandbox-task.mjs"), "utf8")
    expect(facade).not.toContain("setSandboxTaskRuntimeLocalProvider")
    expect(facade).not.toContain("providers/local")
  })
})

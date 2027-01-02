import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { cp, mkdir, readFile, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { expect, it, vi } from "vitest"

import { tempDir } from "./support/slice-b/temp-dir.ts"

const fixture = fileURLToPath(new URL("../fixtures/app-test", import.meta.url))
const postgresFixture = fileURLToPath(new URL("../fixtures/app-test-postgres", import.meta.url))
const vitest = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs")
const runNode = promisify(execFile)

async function copyAppFixture() {
  const root = await tempDir("app-test-", dirname(fixture))
  await Promise.all(["server", "test", "vite.config.ts"].map(name => cp(join(fixture, name), join(root, name), { recursive: true })))
  return root
}

it("runs the app against the test backends without replacing the dev server's files", async () => {
  const root = await copyAppFixture()
  const development = 'export const store = "private"\n'
  const connections = join(root, ".vitehub/types/connections.d.ts")
  const declarations = "declare global {\n  interface ViteHubConnectionDefinitionModules {\n  }\n}\n\nexport {}\n"
  await mkdir(dirname(connections), { recursive: true })
  await writeFile(connections, declarations)
  const files = [
    "nitro/analytics/plugin.mjs",
    "nitro/web-push/plugin.mjs",
    "nitro/daemon/plugin.mjs",
    "nitro/comments/plugin.mjs",
    "nitro/forms/plugin.mjs",
    "nitro/search/plugin.mjs",
    "nitro/quotas/plugin.mjs",
    "search.d.ts",
    "quotas.d.ts",
    "nitro/health.mjs",
    "nitro/logs/plugin.mjs",
    "nitro/agent/invocations.mjs",
    "agent/registry.mjs",
    "content/workspace.mjs",
    "nitro/mcp/handler.ts",
    "nitro/sync/handler.mjs",
    "nitro/webhooks/registry.mjs",
    "types/agents.d.ts",
    "types/mcp.d.ts",
    "types/sync.d.ts",
    "webhooks.d.ts",
    "auth/access-middleware.ts",
    "auth/route.ts",
    "content/github-webhook.mjs",
    "content/prewarm-queue.mjs",
    "database/drizzle.config.ts",
    "database/schema/default.ts",
    "source/registry.mjs",
    "source/routes/example.mjs",
    "types/database.d.ts",
    "types/source/collections.d.ts",
    "types/source/sources.d.ts",
    "email/definition.mjs",
    "email/definition.entry.mjs",
    "email/preview.mjs",
    "env/public.d.ts",
    "env/server.d.ts",
    "i18n/messages.mjs",
    "nitro/blob/runtime.mjs",
    "nitro/console/app-dev.mjs",
    "nitro/i18n/plugin.mjs",
    "nitro/observability/plugin.mjs",
    "nitro/queue/plugin.ts",
    "nitro/result-error-handler.mjs",
    "nitro/sandbox/plugin.ts",
    "nitro/schedule/plugin.ts",
    "nitro/schedule/static-registry.js",
    "queue.d.ts",
    "schedule.d.ts",
    "types/auth-server.d.ts",
    "types/auth.d.ts",
    "types/blob.d.ts",
    "types/browser.d.ts",
    "types/email-templates.d.ts",
    "types/email.d.ts",
    "types/env-accessors.d.ts",
    "types/env.d.ts",
    "workflow.d.ts",
  ]
  for (const file of files) {
    const path = join(root, ".vitehub", file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, development)
  }

  const { stdout } = await runNode(process.execPath, [vitest, "run", "--reporter=verbose"], {
    cwd: root,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"))), CI: "1", NO_COLOR: "1" },
  })
  await expect(readFile(connections, "utf8")).resolves.toBe(declarations)
  expect(stdout).toContain("signup saves the user, counts it, sends the welcome email, queues the follow-up, and starts the onboarding")
  expect(stdout).toContain("Tests  8 passed (8)")
  for (const file of files) {
    expect(await readFile(join(root, ".vitehub", file), "utf8"), file).toBe(development)
  }
  for (const file of ["nitro/analytics/plugin.mjs", "nitro/web-push/plugin.mjs", "nitro/mcp/handler.ts", "nitro/observability/plugin.mjs", "nitro/sandbox/plugin.ts", "nitro/i18n/plugin.mjs", "i18n/messages.mjs"]) {
    expect(existsSync(join(root, ".vitehub/vitest", file)), file).toBe(true)
  }
  expect(await readFile(join(root, ".vitehub/vitest/nitro/blob/runtime.mjs"), "utf8")).not.toContain('"private"')
}, 120_000)

it("runs a Postgres app's test on an in-memory PGlite, also when the Definition has a server URL", async () => {
  const { stdout } = await runNode(process.execPath, [vitest, "run", "--reporter=verbose"], {
    cwd: postgresFixture,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"))), CI: "1", DATABASE_URL: "postgres://vitehub:unused@127.0.0.1:9/unreachable", NO_COLOR: "1" },
  })
  expect(stdout).toContain("runs Postgres SQL on an in-memory PGlite, not on the configured server")
  expect(stdout).toContain("reads Postgres int8 as a string, as the production drivers do")
  expect(stdout).toContain("Tests  3 passed (3)")
}, 120_000)

it("runs an app's route test with node --test and leaves the dev server's Workflow registry alone", async () => {
  const root = await copyAppFixture()
  let runner: number | undefined
  try {
    const devRegistry = join(root, ".vitehub/nitro/workflow/dev-registry.mjs")
    const staleRegistry = "export default {}\n"
    await mkdir(dirname(devRegistry), { recursive: true })
    await writeFile(devRegistry, staleRegistry)
    const run = runNode(process.execPath, ["--import", "vite-hub/test/register", "--test", "test/node/signup.test.ts", "test/node/mode.test.ts", "test/node/capture.test.ts"], {
      cwd: root,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST") && name !== "NODE_ENV")), NO_COLOR: "1" },
    })
    runner = run.child.pid
    const { stdout } = await run
    expect(stdout).toContain("a signed-in user passes requireAuth()")
    expect(stdout).toContain("resolves the app config in test mode, as Vitest does")
    expect(stdout).toContain("a scripted Browser run gives the route its result")
    expect(stdout).toContain("ℹ pass 5")
    expect(stdout).toContain("ℹ fail 0")
    expect(await readFile(devRegistry, "utf8")).toBe(staleRegistry)
  }
  finally {
    if (runner !== undefined) {
      const serverAddress = join(root, ".vitehub", "test-server", `${runner}.url`)
      await vi.waitFor(() => expect(existsSync(serverAddress)).toBe(false), { timeout: 10_000 })
      await vi.waitFor(() => expect(existsSync(`${serverAddress}.lock`)).toBe(false), { timeout: 10_000 })
    }
  }
}, 120_000)

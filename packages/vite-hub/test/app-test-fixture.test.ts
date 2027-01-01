import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { expect, it, vi } from "vitest"

const fixture = fileURLToPath(new URL("../fixtures/app-test", import.meta.url))
const postgresFixture = fileURLToPath(new URL("../fixtures/app-test-postgres", import.meta.url))
const vitest = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs")
const runNode = promisify(execFile)

it("runs an app's route test against the vite-hub/test backends", async () => {
  const { stdout } = await runNode(process.execPath, [vitest, "run", "--reporter=verbose"], {
    cwd: fixture,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"))), CI: "1", NO_COLOR: "1" },
  })
  expect(stdout).toContain("signup saves the user, counts it, sends the welcome email, queues the follow-up, and starts the onboarding")
  expect(stdout).toContain("Tests  8 passed (8)")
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
  const root = await mkdtemp(join(dirname(fixture), "app-test-node-"))
  let runner: number | undefined
  try {
    await Promise.all(["server", "test", "vite.config.ts"].map(name => cp(join(fixture, name), join(root, name), { recursive: true })))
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
    await rm(root, { force: true, recursive: true, maxRetries: 3 })
  }
}, 120_000)

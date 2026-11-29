import { execFile } from "node:child_process"
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { expect, it } from "vitest"

const fixture = fileURLToPath(new URL("../fixtures/app-test", import.meta.url))
const vitest = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs")

// The fixture is an app as a developer writes it: Vitest reads its vite.config.ts with vitehub(), and its test
// calls a real route that uses KV, Database, Email, Queue, Workflow, Schedule, Server Env, and Auth through `vite-hub/test`, with no mocks.
it("runs an app's route test against the vite-hub/test backends", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [vitest, "run", "--reporter=verbose"], {
    cwd: fixture,
    // The child is its own Vitest run, so it gets none of this run's VITEST_* variables.
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"))), CI: "1", NO_COLOR: "1" },
  })
  expect(stdout).toContain("signup saves the user, counts it, sends the welcome email, queues the follow-up, and starts the onboarding")
  expect(stdout).toContain("Tests  5 passed (5)")
}, 120_000)

// The same app test under Node's own runner: `vite-hub/test/register` gives Node the modules that `vitehub()` generates.
it("runs an app's route test with node --test and leaves the dev server's Workflow registry alone", async () => {
  const root = await mkdtemp(join(dirname(fixture), "app-test-node-"))
  try {
    await Promise.all(["server", "test", "vite.config.ts"].map(name => cp(join(fixture, name), join(root, name), { recursive: true })))
    const devRegistry = join(root, ".vitehub/nitro/workflow/dev-registry.mjs")
    const staleRegistry = "export default {}\n"
    await mkdir(dirname(devRegistry), { recursive: true })
    await writeFile(devRegistry, staleRegistry)
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "vite-hub/test/register", "--test", "test/node/signup.test.ts", "test/node/mode.test.ts"], {
      cwd: root,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST") && name !== "NODE_ENV")), NO_COLOR: "1" },
    })
    expect(stdout).toContain("a signed-in user passes requireAuth()")
    expect(stdout).toContain("resolves the app config in test mode, as Vitest does")
    expect(stdout).toContain("ℹ pass 4")
    expect(stdout).toContain("ℹ fail 0")
    expect(await readFile(devRegistry, "utf8")).toBe(staleRegistry)
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}, 120_000)

import { execFile } from "node:child_process"
import { cp, glob, mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { expect, it, vi } from "vitest"

const fixture = fileURLToPath(new URL("../fixtures/app-test", import.meta.url))
const vitest = join(dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs")

it("runs an app's route test against the vite-hub/test backends", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [vitest, "run", "--reporter=verbose"], {
    cwd: fixture,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST"))), CI: "1", NO_COLOR: "1" },
  })
  expect(stdout).toContain("signup saves the user, counts it, sends the welcome email, queues the follow-up, and starts the onboarding")
  expect(stdout).toContain("Tests  5 passed (5)")
}, 120_000)

it("runs an app's route test with node --test", async () => {
  const root = await mkdtemp(join(dirname(fixture), "app-test-node-"))
  try {
    await Promise.all(["server", "test", "vite.config.ts"].map(name => cp(join(fixture, name), join(root, name), { recursive: true })))
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "vite-hub/test/register", "--test", "test/node/signup.test.ts", "test/node/mode.test.ts"], {
      cwd: root,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("VITEST") && name !== "NODE_ENV")), NO_COLOR: "1" },
    })
    await vi.waitFor(async () => {
      const serverLocks: string[] = []
      for await (const lock of glob(".vitehub/test-server/*.lock", { cwd: root })) {
        serverLocks.push(lock)
      }
      expect(serverLocks).toEqual([])
    }, { timeout: 10_000 })
    expect(stdout).toContain("a signed-in user passes requireAuth()")
    expect(stdout).toContain("resolves the app config in test mode, as Vitest does")
    expect(stdout).toContain("ℹ pass 4")
    expect(stdout).toContain("ℹ fail 0")
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
}, 120_000)

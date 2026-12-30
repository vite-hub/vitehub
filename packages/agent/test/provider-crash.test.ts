import { execFile } from "node:child_process"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"
import { expect, it } from "vitest"
import { tempDir } from "./support/temp-dir-g.ts"

it.each([
  ["openworkflow", "running"],
  ["cloudflare", "running"],
  ["vercel", "running"],
  ["netlify", "running"],
  ["vercel", "completed"],
  ["netlify", "completed"],
] as const)("does not repeat a side effect after killing a %s worker (%s)", async (driver, phase) => {
  const directory = await tempDir("agent-crash-")
  const worker = (action: string) => promisify(execFile)(process.execPath, [
    "--experimental-transform-types", join(import.meta.dirname, "support/crash-turn.ts"), directory, driver, action,
  ], { env: { ...process.env, VITEHUB_SECRET: "test-only-worker-crash-key-0123456789" }, timeout: 30_000 })
  await expect(worker(phase)).rejects.toMatchObject({ signal: "SIGKILL" })
  await new Promise(resolve => setTimeout(resolve, 150))
  const { stdout } = await worker("restart")
  expect(stdout.trim()).toBe(phase === "running" ? "failed" : "completed")
  expect(await readFile(join(directory, "effects"), "utf8")).toBe("called\n")
}, 65_000)

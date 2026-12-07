import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { hubSandbox } from "../src/vite.ts"

import type { SandboxConfigDriver } from "../src/use-sandbox.ts"
import type { UserConfig } from "vite"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(async root => await rm(root, { force: true, recursive: true })))
})

async function configure(driver: SandboxConfigDriver): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vitehub-sandbox-vite-"))
  roots.push(root)
  const plugin = hubSandbox({ driver })
  const hook = plugin.config
  if (typeof hook !== "function") throw new Error("hubSandbox() has no config hook.")
  const config: UserConfig = { root }
  await hook.call(undefined as never, config, { command: "serve", mode: "development" })
  return await readFile(join(root, ".vitehub/nitro/sandbox/plugin.ts"), "utf8")
}

describe("hubSandbox", () => {
  it("writes the driver into the generated Nitro plugin", async () => {
    expect(await configure({ kind: "vercel", ports: [3000] })).toContain("\"ports\":[3000]")
  })

  it.each([
    ["token", { kind: "vercel", token: "fake-secret" }],
    ["source.password", { kind: "vercel", source: { type: "git", url: "https://github.com/a/b", username: "x", password: "fake-secret" } }],
    ["source.url", { kind: "vercel", source: { type: "git", url: "https://x:fake-secret@github.com/a/b" } }],
  ])("rejects the secret %s and writes no file", async (option, driver) => {
    await expect(configure(driver as SandboxConfigDriver)).rejects.toMatchObject({ code: "SANDBOX_CONFIG_SECRET", message: expect.stringContaining(option) })
  })
})

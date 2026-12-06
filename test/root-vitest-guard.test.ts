import { afterEach, describe, expect, it, vi } from "vitest"

const argv = process.argv

afterEach(() => {
  process.argv = argv
  vi.unstubAllEnvs()
  vi.resetModules()
})

async function loadRootConfig(vitest: boolean): Promise<unknown> {
  vi.resetModules()
  vi.stubEnv("VITEST", vitest ? "true" : "")
  process.argv = [...argv.slice(0, 2), "packages/kv/test/config.test.ts"]
  return (await import("../vitest.config.ts")).default
}

describe("root vitest config package guard", () => {
  it("refuses a package path when Vitest runs it from the root", async () => {
    await expect(loadRootConfig(true)).rejects.toThrow(/Root Vitest runs only root contracts[\s\S]*pnpm --dir packages\/kv run test/)
  })

  it("loads for other tools that have a package path in their arguments", async () => {
    await expect(loadRootConfig(false)).resolves.toMatchObject({ test: { environment: "node" } })
  })
})

import { afterEach, describe, expect, it, vi } from "vitest"

const { loadVercelSandbox, resolveVercelSandbox } = vi.hoisted(() => ({
  loadVercelSandbox: vi.fn(async () => async () => ({})),
  resolveVercelSandbox: vi.fn(async () => ({ open: vi.fn(), plan: {} })),
}))

vi.mock("../../src/internal/vercel.ts", () => ({ resolveVercelSandbox }))
vi.mock("../../src/vercel.ts", () => ({ loadVercelSandbox }))

import { resolveVercelTaskSandbox } from "../../src/task/runtime/providers/vercel.ts"

const envKeys = [
  "VERCEL_TOKEN",
  "VERCEL_TEAM_ID",
  "VERCEL_PROJECT_ID",
] as const

afterEach(() => {
  vi.unstubAllGlobals()
  for (const key of envKeys) {
    delete process.env[key]
  }
})

describe("resolveTaskSandbox", () => {
  it("merges Vercel credentials from provider options and env", async () => {
    process.env.VERCEL_TEAM_ID = "team-from-env"
    process.env.VERCEL_PROJECT_ID = "project-from-env"

    const provider = await resolveVercelTaskSandbox({
      local: {},
      provider: {
        driver: "vercel",
        token: "token-from-config",
      },
    })
    expect(provider).toMatchObject({ provider: "vercel" })
    await provider.resolveSandbox(["node"])
    expect(resolveVercelSandbox).toHaveBeenCalledWith(
      expect.objectContaining({
        token: "token-from-config",
        teamId: "team-from-env",
        projectId: "project-from-env",
      }),
      ["node"],
    )
  })

  it.each([
    "deny-all" as const,
    { allow: ["registry.npmjs.org", "*.github.com"] },
  ])("passes networkPolicy %j to the Vercel runtime", async (networkPolicy) => {
    const provider = await resolveVercelTaskSandbox({
      local: {},
      provider: { driver: "vercel", networkPolicy },
    })
    await provider.resolveSandbox(["node"])
    expect(resolveVercelSandbox).toHaveBeenLastCalledWith(expect.objectContaining({ networkPolicy }), ["node"])
  })

  it("uses config credentials without process", async () => {
    vi.stubGlobal("process", undefined)

    const provider = await resolveVercelTaskSandbox({
      local: {},
      provider: {
        driver: "vercel",
        token: "token-from-config",
        teamId: "team-from-config",
        projectId: "project-from-config",
      },
    })
    expect(provider).toMatchObject({ provider: "vercel" })
    await provider.resolveSandbox(["node"])
    expect(resolveVercelSandbox).toHaveBeenCalledWith(
      expect.objectContaining({
        token: "token-from-config",
        teamId: "team-from-config",
        projectId: "project-from-config",
      }),
      ["node"],
    )
  })

  it("leaves the runtime to the Sandbox runtime, which omits it for a snapshot source", async () => {
    const provider = await resolveVercelTaskSandbox({
      local: {},
      provider: { driver: "vercel", source: { snapshotId: "snap_123", type: "snapshot" } },
    })
    await provider.resolveSandbox(["node"])
    expect(resolveVercelSandbox).toHaveBeenLastCalledWith(
      expect.objectContaining({ runtime: undefined, source: { snapshotId: "snap_123", type: "snapshot" } }),
      ["node"],
    )
  })

  it("uses the configured runtime only when not restoring a snapshot", async () => {
    const provider = await resolveVercelTaskSandbox({
      local: {},
      provider: { driver: "vercel", runtime: "node24" },
    })
    await provider.resolveSandbox(["node"])
    expect(resolveVercelSandbox).toHaveBeenLastCalledWith(expect.objectContaining({ runtime: "node24" }), ["node"])

    await provider.resolveSandbox(["node"], "snap_prepared")
    expect(resolveVercelSandbox).toHaveBeenLastCalledWith(
      expect.objectContaining({ runtime: undefined, source: { snapshotId: "snap_prepared", type: "snapshot" } }),
      ["node"],
    )
  })
})

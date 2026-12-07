import { describe, expect, it, vi } from "vitest"

const { resolveCloudflareSandbox } = vi.hoisted(() => ({
  resolveCloudflareSandbox: vi.fn(async () => ({ open: vi.fn(), plan: {} })),
}))

vi.mock("../../src/internal/cloudflare.ts", () => ({ resolveCloudflareSandbox }))

import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { resolveCloudflareTaskSandbox } from "../../src/task/runtime/providers/cloudflare.ts"
import type { CloudflareSandboxTaskDefinitionDriverOptions } from "../../src/task/module-types.ts"

const namespace = {
  get: vi.fn(),
  idFromName: vi.fn(),
}

describe("Cloudflare Sandbox runtime provider", () => {
  it("defaults idle shutdown to five minutes", async () => {
    const provider = await runWithActiveCloudflareEnv({ SANDBOX: namespace }, () => resolveCloudflareTaskSandbox({
      local: {},
      provider: { driver: "cloudflare" },
    }))

    await provider.resolveSandbox(["node"])
    expect(resolveCloudflareSandbox).toHaveBeenCalledWith(
      expect.objectContaining({
        namespace,
        cloudflare: expect.objectContaining({ sleepAfter: "300000ms" }),
      }),
      ["node"],
    )
  })

  it("preserves an explicit idle shutdown override", async () => {
    const provider = await runWithActiveCloudflareEnv({ SANDBOX: namespace }, () => resolveCloudflareTaskSandbox({
      local: {},
      provider: { driver: "cloudflare", sleepAfter: "30s" },
    }))

    await provider.resolveSandbox(["node", "npm"])
    expect(resolveCloudflareSandbox).toHaveBeenCalledWith(
      expect.objectContaining({
        cloudflare: expect.objectContaining({ sleepAfter: "30000ms" }),
      }),
      ["node", "npm"],
    )
  })

  it("suggests the same idle time in seconds for a legacy number", async () => {
    const provider = await runWithActiveCloudflareEnv({ SANDBOX: namespace }, () => resolveCloudflareTaskSandbox({
      local: {},
      provider: { driver: "cloudflare", sleepAfter: 30 } as unknown as CloudflareSandboxTaskDefinitionDriverOptions,
    }))

    await expect(provider.resolveSandbox(["node"])).rejects.toMatchObject({
      code: "RUNTIME_DURATION_INVALID",
      fix: expect.stringContaining('"30s"'),
    })
  })

  it("passes networkPolicy to the Cloudflare runtime", async () => {
    const provider = await runWithActiveCloudflareEnv({ SANDBOX: namespace }, () => resolveCloudflareTaskSandbox({
      local: {},
      provider: { driver: "cloudflare", networkPolicy: { allow: ["registry.npmjs.org"] } },
    }))

    await provider.resolveSandbox(["node"])
    expect(resolveCloudflareSandbox).toHaveBeenLastCalledWith(
      expect.objectContaining({ networkPolicy: { allow: ["registry.npmjs.org"] } }),
      ["node"],
    )
  })

  it("passes keepAlive to the Sandbox idle policy", async () => {
    const provider = await runWithActiveCloudflareEnv({ SANDBOX: namespace }, () => resolveCloudflareTaskSandbox({
      local: {},
      provider: { driver: "cloudflare", keepAlive: true },
    }))

    await provider.resolveSandbox(["node"])
    expect(resolveCloudflareSandbox).toHaveBeenLastCalledWith(
      expect.objectContaining({ cloudflare: expect.objectContaining({ keepAlive: true }) }),
      ["node"],
    )
  })

  it("says how to run Sandbox locally when the dev server has no binding", async () => {
    await expect(runWithActiveCloudflareEnv({ DB: {} }, () => resolveCloudflareTaskSandbox({
      local: {},
      provider: { driver: "cloudflare" },
    }))).rejects.toThrow("build, then run `npx wrangler dev --config .output/server/wrangler.json`")
  })

  it.each(["__proto__", "constructor", "toString"])("rejects inherited Cloudflare binding %s", async (binding) => {
    const env = Object.create({ [binding]: namespace }) as Record<string, unknown>
    resolveCloudflareSandbox.mockClear()

    await expect(runWithActiveCloudflareEnv(env, () => resolveCloudflareTaskSandbox({
      local: {},
      provider: { driver: "cloudflare", binding },
    }))).rejects.toThrow(`Cloudflare sandbox requires the ${JSON.stringify(binding)} binding`)
    expect(resolveCloudflareSandbox).not.toHaveBeenCalled()
  })
})

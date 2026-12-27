import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { afterEach, expect, it, vi } from "vitest"

import { rateLimitErrorDiagnostics } from "../src/error-diagnostics.ts"
import { hubRateLimit } from "../src/vite.ts"
import { tempRoot } from "./support/temp.ts"

const fixedCodes = ["RATE_LIMIT_B0001", "RATE_LIMIT_B0002", "RATE_LIMIT_B0003", "RATE_LIMIT_B0004"] as const
afterEach(() => {
  vi.unstubAllEnvs()
})

it("gives each Rate Limit build code a fix and its own docs page", () => {
  for (const code of fixedCodes) {
    const error = rateLimitErrorDiagnostics[code]({ message: "m" })
    expect(error.fix, code).toMatch(/\S/)
    expect(error.docs, code).toBe(`https://vitehub.dev/docs/rate-limit/diagnostics/${code.toLowerCase()}`)
  }
})

it("names the namespace option when a Cloudflare build has no Rate Limit namespace", async () => {
  const root = await tempRoot("vitehub-rate-limit-error-fixes-")
  await writeFile(join(root, "upload.ts"), [
    "import { requireRateLimit } from \"@vite-hub/rate-limit\"",
    "export async function upload(event) {",
    "  await requireRateLimit(event, \"upload\", { enforcement: \"best-effort\", limit: 10, window: \"1m\" })",
    "}",
    "",
  ].join("\n"))
  const plugin = hubRateLimit({ driver: "cloudflare-binding" })
  const config = (typeof plugin.config === "function" ? plugin.config : plugin.config!.handler) as unknown as (config: Record<string, unknown>, env: { command: "build" }) => unknown

  expect(() => config({ nitro: { preset: "cloudflare-module" }, root }, { command: "build" })).toThrow(expect.objectContaining({
    code: "RATE_LIMIT_B0001",
    fix: expect.stringContaining("`namespace`"),
  }))
})

it("names the provider option when the production host has no Rate Limit driver", async () => {
  const root = await tempRoot("vitehub-rate-limit-error-fixes-")
  vi.stubEnv("VITEHUB_HOST", "netlify")
  const plugin = hubRateLimit()
  const configResolved = plugin.configResolved as (config: unknown) => Promise<void>

  await expect(configResolved({ build: { outDir: "dist" }, command: "build", plugins: [], resolve: { alias: [] }, root })).rejects.toMatchObject({
    code: "RATE_LIMIT_B0002",
    fix: expect.stringContaining("`driver: \"kv\"`"),
  })
})

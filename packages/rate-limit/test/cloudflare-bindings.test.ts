import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { discoverRateLimitDeclarations } from "../src/discovery.ts"
import { getCloudflareRateLimitBindingName } from "../src/drivers/cloudflare.ts"
import { assertCloudflareRateLimitPolicies, createCloudflareRateLimitBindings } from "../src/internal/cloudflare-bindings.ts"
import { writeRateLimitManifest } from "../src/internal/manifest.ts"

import type { RateLimitPolicy } from "../src/index.ts"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function projectWithDeclaration(policy: RateLimitPolicy = { limit: 10, window: "1m" }) {
  const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-bindings-"))
  roots.push(root)
  return {
    declarations: [{ guard: "requireRateLimit" as const, name: "upload", policy, source: { column: 1, file: join(root, "src", "upload.ts"), line: 1 } }],
    root,
  }
}

describe("Cloudflare Rate Limit bindings", () => {
  it("emits native Cloudflare bindings with stable policy", async () => {
    const { declarations } = await projectWithDeclaration()
    expect(createCloudflareRateLimitBindings(declarations, "acme-image-service")).toEqual([{
      name: getCloudflareRateLimitBindingName("upload"),
      namespace_id: expect.stringMatching(/^\d+$/),
      simple: { limit: 10, period: 60 },
    }])
  })

  it("emits bindings only for discovered ViteHub guards", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-discovered-bindings-"))
    roots.push(root)
    const routes = join(root, "server", "api")
    await mkdir(routes, { recursive: true })
    await writeFile(join(routes, "code.post.ts"), 'requireRateLimit(event, "code-image", { limit: 5, window: "1m" })\n')
    await writeFile(join(routes, "files.post.ts"), [
      'import { requireRateLimit as requireUploadLimit } from "vite-hub/rate-limit"',
      'requireUploadLimit(event, "file-upload", { limit: 10, window: "1m" })',
      "",
    ].join("\n"))
    await writeFile(join(routes, "local.post.ts"), [
      "const requireRateLimit = local",
      'requireRateLimit(event, "lookalike", { limit: 1, window: "1m" })',
      "",
    ].join("\n"))

    const declarations = discoverRateLimitDeclarations({ rootDir: root })
    expect(createCloudflareRateLimitBindings(declarations, "drop-production").map(binding => binding.name)).toEqual([
      getCloudflareRateLimitBindingName("code-image"),
      getCloudflareRateLimitBindingName("file-upload"),
    ])
  })

  it("rejects unsupported Cloudflare guarantees", async () => {
    const strict = await projectWithDeclaration({ enforcement: "strict", limit: 10, window: "1m" })
    expect(() => createCloudflareRateLimitBindings(strict.declarations, "test")).toThrow("best-effort")
    expect(() => assertCloudflareRateLimitPolicies(strict.declarations)).toThrow(expect.objectContaining({ code: "RATE_LIMIT_R0015" }))
  })

  it("accepts strict windows that the binding cannot count, because they count in the Durable Object", async () => {
    const { declarations } = await projectWithDeclaration({ enforcement: "strict", limit: 10, window: "1h" })
    expect(createCloudflareRateLimitBindings(declarations, "test")).toEqual([])
    expect(() => assertCloudflareRateLimitPolicies(declarations)).not.toThrow()
  })

  it("writes durable-object as the driver of a Rate Limit that the binding cannot count", async () => {
    const root = await mkdtemp(join(tmpdir(), "vitehub-rate-limit-do-window-"))
    roots.push(root)
    const source = { column: 1, file: join(root, "tutor.ts"), line: 1 }
    await writeRateLimitManifest(root, [
      { guard: "requireRateLimit", name: "tutor", policy: { limit: 5, window: "1d" }, source },
      { guard: "requireRateLimit", name: "upload", policy: { limit: 10, window: "1m" }, source },
    ], "cloudflare-binding")

    const manifest = JSON.parse(await readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8"))
    expect(manifest.rateLimits.map((entry: { name: string, driver: string }) => [entry.name, entry.driver])).toEqual([["tutor", "durable-object"], ["upload", "cloudflare-binding"]])
  })

  it("writes exact global guarantees for the default Durable Object counter", async () => {
    const { declarations, root } = await projectWithDeclaration()
    await writeRateLimitManifest(root, declarations, "durable-object")

    await expect(readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8").then(JSON.parse)).resolves.toEqual({
      rateLimits: [{
        capabilities: expect.objectContaining({ cost: true }),
        driver: "durable-object",
        enforcement: "strict",
        name: "upload",
        rejectedAttempts: "counted",
        scope: "global",
      }],
      schemaVersion: 4,
    })
  })

  it("writes resolved provider guarantees to the stable manifest", async () => {
    const { declarations, root } = await projectWithDeclaration()
    await writeRateLimitManifest(root, declarations, "cloudflare-binding")

    await expect(readFile(join(root, ".vitehub", "rate-limit", "manifest.json"), "utf8").then(JSON.parse)).resolves.toEqual({
      rateLimits: [{
        capabilities: expect.objectContaining({ cost: true }),
        driver: "cloudflare-binding",
        enforcement: "best-effort",
        name: "upload",
        rejectedAttempts: "unknown",
        scope: "location",
        windows: [10_000, 60_000],
      }],
      schemaVersion: 4,
    })
  })
})

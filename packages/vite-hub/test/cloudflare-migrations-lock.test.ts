import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { assertCloudflareResources } from "../src/cloudflare-resources.ts"

const roots: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true })))
})

async function checkout(config: unknown, lock?: unknown) {
  const rootDir = await mkdtemp(join(tmpdir(), "vitehub-migrations-lock-"))
  roots.push(rootDir)
  const wranglerFile = join(rootDir, "wrangler.json")
  const lockFile = join(rootDir, "vitehub.lock.json")
  await writeFile(wranglerFile, JSON.stringify(config))
  if (lock !== undefined) await writeFile(lockFile, JSON.stringify(lock))
  return {
    build: () => assertCloudflareResources(rootDir, [], { rootDir }),
    readLock: async () => JSON.parse(await readFile(lockFile, "utf8")) as unknown,
    readWrangler: async () => JSON.parse(await readFile(wranglerFile, "utf8")) as unknown,
  }
}

describe("Cloudflare migrations lock", () => {
  it("requires each clean CI checkout to include both updates to deployed migration history", async () => {
    vi.stubEnv("VITEST", undefined)
    vi.stubEnv("CI", "true")
    const daemon = { tag: "vitehub-daemon-v1" }
    const rateLimit = { tag: "vitehub-rate-limit-v1" }
    const agent = { tag: "vitehub-agent-state-v1" }
    const initial = { cloudflare: { migrations: [daemon.tag], env: { staging: { migrations: [daemon.tag] } } } }
    const addRateLimit = { migrations: [rateLimit, daemon], env: { staging: { migrations: [daemon, rateLimit] } } }
    const missing = await checkout(addRateLimit)
    await expect(missing.build()).rejects.toMatchObject({ code: "VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_OUTDATED" })
    await expect(missing.readLock()).rejects.toMatchObject({ code: "ENOENT" })

    const first = await checkout(addRateLimit, initial)
    await expect(first.build()).rejects.toMatchObject({ code: "VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_OUTDATED" })
    await expect(first.readLock()).resolves.toEqual(initial)
    vi.stubEnv("CI", undefined)
    await first.build()
    const committed = await first.readLock()

    vi.stubEnv("CI", "true")
    const second = await checkout(addRateLimit, committed)
    await second.build()
    await expect(second.readWrangler()).resolves.toEqual({ migrations: [daemon, rateLimit], env: addRateLimit.env })
    const addAgent = { migrations: [agent, rateLimit, daemon], env: addRateLimit.env }
    const third = await checkout(addAgent, committed)
    await expect(third.build()).rejects.toMatchObject({ code: "VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_OUTDATED" })
    vi.stubEnv("CI", undefined)
    await third.build()
    const final = await checkout(addAgent, await third.readLock())
    vi.stubEnv("CI", "true")
    await final.build()
    await expect(final.readWrangler()).resolves.toEqual({ migrations: [daemon, rateLimit, agent], env: addRateLimit.env })
  })

  it("rejects an unrecorded tag in a named environment even with no top-level migrations", async () => {
    vi.stubEnv("VITEST", undefined)
    vi.stubEnv("CI", "true")
    const app = await checkout({ env: { staging: { migrations: [{ tag: "staging-v1" }] } } }, { cloudflare: {} })
    await expect(app.build()).rejects.toMatchObject({ code: "VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_OUTDATED" })
  })

  it.each([
    { cloudflare: null },
    { cloudflare: { env: [] } },
    { cloudflare: { env: { staging: [] } } },
    { cloudflare: { env: { staging: { migrations: ["v1", "v1"] } } } },
  ])("rejects invalid lock history even for inactive targets: %j", async (lock) => {
    const app = await checkout({}, lock)
    await expect(app.build()).rejects.toMatchObject({ code: "VITE_HUB_CLOUDFLARE_MIGRATIONS_LOCK_INVALID" })
    await expect(app.readLock()).resolves.toEqual(lock)
  })
})

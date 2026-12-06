import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { createBuilder } from "vite"
import { describe, expect, it } from "vitest"

import { vitehub } from "../src/index.ts"
import { createProject } from "./support/content-cms.ts"

const files = {
  "package.json": JSON.stringify({ name: "cloudflare-migration-order", private: true, type: "module" }),
  "server/routes/index.ts": "export default () => 'ok'\n",
  "server/workflows/review/index.ts": "const review = { concurrency: 3, handler: async () => 'reviewed' }\nexport default review\n",
}

const realtime = { new_sqlite_classes: ["$DurableObject"], tag: "vitehub-realtime-v1" }
const workflow = { new_sqlite_classes: ["ViteHubWorkflowConcurrency"], tag: "vitehub-workflow-concurrency-v1" }
const rateLimit = { new_sqlite_classes: ["ViteHubRateLimit"], tag: "vitehub-rate-limit-v1" }

async function build(project: Record<string, string> = {}): Promise<Array<Record<string, unknown>>> {
  const root = await createProject({ ...files, ...project })
  const { nitro } = (await import("nitro/vite" as string)) as { nitro: () => unknown }
  const builder = await createBuilder({ cacheDir: `${root}.vite-cache`, logLevel: "silent", plugins: [vitehub({ host: "cloudflare", rateLimit: true, realtime: true, workflow: true }), nitro()], root } as never)
  await builder.buildApp()
  const wrangler = JSON.parse(await readFile(join(root, ".output/server/wrangler.json"), "utf8")) as { migrations: Array<Record<string, unknown>> }
  return wrangler.migrations
}

describe("Cloudflare Durable Object migrations", { timeout: 300_000 }, () => {
  it("puts the Rate Limit migration after the Realtime and Workflow migrations", async () => {
    expect(await build()).toEqual([realtime, workflow, rateLimit])
  })

  it("puts the Rate Limit migration after the migrations of the project Wrangler config", async () => {
    const app = { new_sqlite_classes: ["Cart"], tag: "app-v1" }
    expect(await build({ "wrangler.json": JSON.stringify({ migrations: [app] }) })).toEqual([realtime, workflow, app, rateLimit])
  })

  it("leaves the Rate Limit migration in place when the project Wrangler config lists it", async () => {
    expect(await build({ "wrangler.json": JSON.stringify({ migrations: [realtime, rateLimit] }) })).toEqual([realtime, rateLimit, workflow])
  })

  it("rejects a Rate Limit class without SQLite storage", async () => {
    const wrangler = JSON.stringify({ migrations: [{ new_classes: ["ViteHubRateLimit"], tag: "v1" }] })
    await expect(build({ "wrangler.json": wrangler })).rejects.toMatchObject({ code: "VITE_HUB_CLOUDFLARE_DURABLE_OBJECT_NOT_SQLITE" })
  })
})

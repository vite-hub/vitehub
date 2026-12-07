import { clearActiveCloudflareEnv, setActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"
import { Miniflare } from "miniflare"

import { d1DatabaseCapabilities } from "../../src/runtime/capabilities.ts"
import { createDrizzleSqliteAdapter } from "../../src/runtime/drizzle-adapter.ts"
import { sqliteRelations } from "./host.ts"
import { defineDatabaseConformanceSuite } from "./spec.ts"

import type { sqliteSchema } from "./host.ts"

const worker = new Miniflare({ compatibilityDate: "2026-07-30", d1Databases: ["DB"], modules: true, script: "export default { fetch: () => new Response('') }" })
const db = createDrizzleSqliteAdapter<typeof sqliteSchema, typeof sqliteRelations>({ cloudflare: { binding: "DB" }, name: "default" }, sqliteRelations, {
  missingConnection: "a Cloudflare D1 binding",
  requireRemoteUrl: true,
})

defineDatabaseConformanceSuite({
  capabilities: d1DatabaseCapabilities,
  db,
  dialect: "sqlite",
  name: "d1",
  async setup() {
    setActiveCloudflareEnv({ DB: await worker.getD1Database("DB") })
  },
  async teardown() {
    clearActiveCloudflareEnv()
    await worker.dispose()
  },
})

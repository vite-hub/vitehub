import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { inspectDatabaseResources } from "../src/inspect.ts"
import { tempDir, writeProjectFile } from "./support/temp.ts"

async function writeDefinition(rootDir: string, name: string, cloudflare: string) {
  await writeProjectFile(join(rootDir, "server", "databases", name, "index.ts"), [
    "import { defineDatabase } from '@vite-hub/database'",
    "export default defineDatabase({",
    `  name: ${JSON.stringify(name)},`,
    `  cloudflare: { ${cloudflare} },`,
    "  schema: {},",
    "})",
  ])
}

describe("Database resource inspection", () => {
  it("shows where each D1 id comes from", async () => {
    const rootDir = await tempDir("vitehub-db-resources-")
    await writeDefinition(rootDir, "primary", "binding: 'PRIMARY', databaseName: 'primary-db', databaseId: 'literal-id'")
    await writeDefinition(rootDir, "analytics", "databaseName: 'analytics-db', databaseId: env({ source: env.source('ANALYTICS_D1_ID') })")
    await writeDefinition(rootDir, "cache", "databaseName: 'cache-db'")
    await writeDefinition(rootDir, "remote", "databaseName: 'remote-db', http: true")
    await writeProjectFile(join(rootDir, ".vitehub", "provision.json"), JSON.stringify({ cloudflare: { d1: { analytics: "state-analytics", cache: "state-cache" } } }))

    const resources = inspectDatabaseResources({ env: { ANALYTICS_D1_ID: "env-id" }, options: undefined, provisionRoot: rootDir, rootDir })

    expect(Object.fromEntries(resources.map(({ definition, ...resource }) => [definition, resource]))).toEqual({
      analytics: { binding: "DB_ANALYTICS", env: "ANALYTICS_D1_ID", host: "cloudflare", id: "env-id", kind: "cloudflare-d1", name: "analytics-db", owner: "database", source: "env" },
      cache: { binding: "DB_CACHE", host: "cloudflare", id: "state-cache", kind: "cloudflare-d1", name: "cache-db", owner: "database", source: "provision-state" },
      primary: { binding: "PRIMARY", host: "cloudflare", id: "literal-id", kind: "cloudflare-d1", name: "primary-db", owner: "database", source: "config" },
    })
    expect(inspectDatabaseResources({ env: {}, options: undefined, provisionRoot: rootDir, rootDir }).find(resource => resource.definition === "analytics"))
      .toMatchObject({ id: "state-analytics", source: "provision-state" })
    expect(inspectDatabaseResources({ env: { ANALYTICS_D1_ID: " \t\n " }, options: undefined, provisionRoot: rootDir, rootDir }).find(resource => resource.definition === "analytics"))
      .toMatchObject({ id: "state-analytics", source: "provision-state" })
    expect(inspectDatabaseResources({ env: { ANALYTICS_D1_ID: " env-id \t" }, options: undefined, provisionRoot: rootDir, rootDir }).find(resource => resource.definition === "analytics"))
      .toMatchObject({ env: "ANALYTICS_D1_ID", id: "env-id", source: "env" })
  })
})

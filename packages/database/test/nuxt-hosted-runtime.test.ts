import { readFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { setupNuxtDatabase } from "./support/nuxt.ts"
import { tempDir, writeProjectFile } from "./support/temp.ts"

describe("Nuxt hosted Database module preparation", () => {
  it.each([
    ["cloudflare-module", "cloudflare", "default"],
    ["cloudflare-module", "cloudflare", "orders"],
    ["cloudflare-module", "cloudflare", "__proto__"],
    ["vercel", "vercel", "default"],
    ["vercel", "vercel", "orders"],
    ["vercel", "vercel", "__proto__"],
  ])("creates a resolvable %s runtime for the %s provider and %s definition before Vite builds", async (preset, provider, name) => {
    const root = await tempDir("vitehub-nuxt-hosted-runtime-")
    const projectRoot = join(root, "service")
    const cloudflare = provider === "cloudflare" ? `cloudflare: { databaseId: "db-id", databaseName: "db" },` : `connection: { url: "libsql://db.example" },`
    await writeProjectFile(
      join(projectRoot, "server/databases", name!, "index.ts"),
      `export default defineDatabase({ ${name === "default" ? "" : `name: ${JSON.stringify(name)},`} ${cloudflare} schema: {} })\n`,
    )
    const nuxt = await setupNuxtDatabase({ dev: false, rootDir: root, vite: { root: "app" } }, { projectRoot: "service" })
    const config = await nuxt.runNitroConfig({ alias: {} as Record<string, string>, preset })
    const runtimeFile = config.alias["@vite-hub/database/runtime/registry"]!
    expect(runtimeFile).toBe(join(projectRoot, `.vitehub/database/${provider}-runtime.mjs`))
    const runtime = await readFile(runtimeFile, "utf8")
    expect(runtime).toContain("createHostedDrizzleDb(")
    if (provider === "cloudflare") expect(runtime).toMatch(/runtime\/d1\.(?:js|ts)"/)
    expect(runtime).toContain(`[${JSON.stringify(name)}]: {`)
    const schemaImport = /import schema_0, \{ relations as relations_0 \} from "([^"]+)"/.exec(runtime)?.[1]
    expect(schemaImport).toBeTruthy()
    const schema = await readFile(resolve(dirname(runtimeFile), schemaImport!), "utf8")
    expect(schema).toContain("databaseDefinition.schema")
    await expect(readFile(config.alias["#vitehub/database/definition-defaults"]!, "utf8")).resolves.toContain("export default")

    const explicit = await nuxt.runNitroConfig({ alias: { "@vite-hub/database/runtime/registry": "/custom/database.mjs", "#vitehub/database/definition-defaults": "/custom/defaults.mjs" }, preset })
    expect(explicit.alias).toEqual({
      "@vite-hub/database/runtime/registry": "/custom/database.mjs",
      "#vitehub/database/definition-defaults": "/custom/defaults.mjs",
      ...provider === "cloudflare" ? { "#vitehub/database/definition-runtime": expect.stringMatching(/\/runtime\/d1\.(?:js|ts)$/) } : {},
    })
  })
})

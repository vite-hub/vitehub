import { execFile } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { build } from "esbuild"
import { describe, expect, it } from "vitest"

import { setupNuxtDatabase } from "./support/nuxt.ts"
import { packageRoot, tempDir, writeProjectFile } from "./support/temp.ts"

const execFileAsync = promisify(execFile)

describe("Nuxt remote Database development", () => {
  it.each([
    { customRegistry: false, mode: "remote" },
    { customRegistry: false, mode: "http" },
    { customRegistry: true, mode: "remote" },
    { customRegistry: true, mode: "http" },
  ])("uses D1 HTTP with $mode and custom registry $customRegistry", async ({ customRegistry, mode }) => {
    const root = await tempDir(".vitest-nuxt-remote-", packageRoot)
    const definition = join(root, "server/databases/default.ts")
    await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}')
    await writeProjectFile(definition, [
      'import { defineDatabase } from "@vite-hub/database"',
      'import { sqliteTable, text } from "drizzle-orm/sqlite-core"',
      'const notes = sqliteTable("notes", { title: text("title") })',
      `export default defineDatabase({ ${mode === "remote" ? "remote: true," : ""} schema: { notes } })`,
    ])
    const nuxt = await setupNuxtDatabase(
      { buildDir: join(root, ".nuxt"), dev: true, rootDir: root, vite: {} },
      {
        binding: "DB",
        cloudflare: mode === "http" ? { http: true } : undefined,
        databaseId: "real-database-id",
        databaseName: "notes",
        driver: "cloudflare",
      },
    )
    const config = { alias: {} as Record<string, string> }
    if (customRegistry) config.alias["@vite-hub/database/runtime/registry"] = "#custom-database"
    await nuxt.runNitroConfig(config)
    const entry = join(root, "query.mjs")
    await writeFile(entry, [
      'import definition from "./server/databases/default.ts"',
      'import { createDefinitionRuntime } from "#vitehub/database/definition-runtime"',
      ...customRegistry ? [] : ['import { useDatabase } from "@vite-hub/database"'],
      'process.env.CLOUDFLARE_ACCOUNT_ID = "account-id"',
      'process.env.CLOUDFLARE_API_TOKEN = "api-token"',
      'globalThis.__env__ = { DB: { prepare() { throw new Error("Unexpected local binding") } } }',
      'const requests = []',
      'globalThis.fetch = async (url) => { requests.push(String(url)); return Response.json({ result: [{ results: { rows: [["real note"]] }, success: true }], success: true }) }',
      ...customRegistry ? [] : ['const { db, schema } = useDatabase("default")'],
      'const direct = await createDefinitionRuntime(definition).select().from(definition.schema.notes)',
      customRegistry ? 'const registry = undefined' : 'const registry = await db.select().from(schema.notes)',
      'console.log(JSON.stringify({ direct, registry, requests }))',
    ].join("\n"))
    const customRegistryFile = join(root, "custom-database.mjs")
    if (customRegistry) await writeFile(customRegistryFile, "export const db = {}\nexport const schema = {}\nexport function useDatabase() {}\n")
    const output = join(root, "query.output.mjs")
    const query = async (databaseId: string) => {
      await build({
        alias: {
          ...config.alias,
          ...customRegistry ? { "@vite-hub/database/runtime/registry": customRegistryFile } : {},
          "@vite-hub/database": join(packageRoot, "src/index.ts"),
          "#vitehub/database/definition-runtime": join(packageRoot, "src/runtime/definition-local.ts"),
        },
        bundle: true,
        entryPoints: [entry],
        format: "esm",
        outfile: output,
        packages: "external",
        platform: "node",
        plugins: [{
          name: "node-file-imports",
          setup(plugin) {
            plugin.onResolve({ filter: /^file:\/\// }, args => plugin.resolve(fileURLToPath(args.path), {
              kind: args.kind,
              resolveDir: args.resolveDir,
            }))
          },
        }],
      })
      const { stdout, stderr } = await execFileAsync(process.execPath, [output], { cwd: root })
      expect(JSON.parse(stdout)).toEqual({
        direct: [{ title: "real note" }],
        ...customRegistry ? {} : { registry: [{ title: "real note" }] },
        requests: Array.from({ length: customRegistry ? 1 : 2 }, () => `https://api.cloudflare.com/client/v4/accounts/account-id/d1/database/${databaseId}/raw`),
      })
      expect(stderr).toContain('Database "default" is remote')
    }
    await query("real-database-id")
    if (customRegistry) {
      await writeFile(definition, (await readFile(definition, "utf8")).replace("schema: { notes }", 'cloudflare: { binding: "UPDATED_DB", databaseId: "updated-database-id", databaseName: "updated-notes" }, schema: { notes }'))
      await nuxt.runHook("builder:watch", "change", definition)
      expect(config.alias["@vite-hub/database/runtime/registry"]).toBe("#custom-database")
      await query("updated-database-id")
    }
  })
})

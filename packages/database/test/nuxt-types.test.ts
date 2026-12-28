import { mkdir, readFile, symlink } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { createProgram, flattenDiagnosticMessageText, getPreEmitDiagnostics, ModuleKind, ModuleResolutionKind, ScriptTarget } from "typescript"
import { describe, expect, it } from "vitest"

import { setupNuxtDatabase } from "./support/nuxt.ts"
import { tempDir, vitestTmpDir, writeProjectFile } from "./support/temp.ts"

import type { CompilerOptions } from "typescript"

const writeModule = writeProjectFile

async function createApp() {
  const root = await tempDir("nuxt-types-", vitestTmpDir)
  await writeModule(join(root, "nuxt.config.ts"), ["export default {}"])
  await writeModule(join(root, "server/databases/default.ts"), [
    "import { defineDatabase } from '@vite-hub/database'",
    "import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'",
    "export default defineDatabase({",
    "  connection: { url: 'libsql://database.example.turso.io' },",
    "  schema: { notes: sqliteTable('notes', { id: integer('id').primaryKey(), title: text('title').notNull() }) },",
    "})",
  ])
  return root
}

function nuxtAppOptions(root: string, dev = false) {
  return { buildDir: join(root, ".nuxt"), dev, rootDir: root, serverDir: join(root, "server"), srcDir: join(root, "app"), vite: {} }
}

function createTypeProgram(rootNames: string[], extraOptions: CompilerOptions = {}) {
  return createProgram({
    options: {
      module: ModuleKind.ESNext,
      moduleResolution: ModuleResolutionKind.Bundler,
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      target: ScriptTarget.ES2022,
      types: [],
      ...extraOptions,
    },
    rootNames,
  })
}

const formatDiagnostics = (program: ReturnType<typeof createProgram>) =>
  getPreEmitDiagnostics(program).map(diagnostic => flattenDiagnosticMessageText(diagnostic.messageText, "\n"))

const tableChecks = [
  "import type { schema, useDatabase } from '@vite-hub/database'",
  "export type Note = typeof schema.notes.$inferSelect",
  "export const noteId = (note: Note): number => note.id",
  "export const noteTitle = (note: Note): string => note.title",
  "export type RegisteredNote = ReturnType<typeof useDatabase<'default'>>['schema']['notes']['$inferSelect']",
  "// Without a name, `useDatabase()` returns the only Database.",
  "export const unnamedNotes = (use: typeof useDatabase) => use().schema.notes",
  "export const unnamedNoteId = (note: ReturnType<typeof unnamedNotes>['$inferSelect']): number => note.id",
  "// @ts-expect-error The schema has no comments table.",
  "export type Comment = typeof schema.comments.$inferSelect",
]

describe("Database types in a Nuxt app", () => {
  it("creates the referenced types file without a Database Definition", async () => {
    const root = await tempDir("nuxt-types-empty-", vitestTmpDir)
    await writeModule(join(root, "nuxt.config.ts"), ["export default {}"])
    const nuxt = await setupNuxtDatabase(nuxtAppOptions(root))
    await nuxt.runNitroConfig({ alias: {}, preset: "node" })
    await expect(readFile(join(root, ".vitehub/types/database.d.ts"), "utf8")).resolves.toContain("interface DatabaseRegistry")
  })

  it.each(["node", "vercel", "cloudflare-module"])("types schema tables in server/ and shared/ after nuxt prepare on %s", async (preset) => {
    const root = await createApp()
    const buildDir = join(root, ".nuxt")
    const nuxt = await setupNuxtDatabase(nuxtAppOptions(root))
    await nuxt.runNitroConfig({ alias: {}, preset })

    const generatedTypes = join(root, ".vitehub/types/database.d.ts")
    await expect(readFile(generatedTypes, "utf8")).resolves.toContain("interface DatabaseRegistry")
    const typeContext: {
      references: { path: string }[]
      sharedTsConfig: { include?: string[] }
      serverTsConfig: { include?: string[] }
    } = { references: [], sharedTsConfig: {}, serverTsConfig: {} }
    await nuxt.runHook("prepare:types", typeContext)
    expect(typeContext.references.map(reference => reference.path)).toContain(generatedTypes)
    expect(typeContext.sharedTsConfig.include?.map(path => resolve(buildDir, path))).toContain(generatedTypes)
    expect(typeContext.serverTsConfig.include?.map(path => resolve(buildDir, path))).toContain(generatedTypes)

    const serverFile = join(root, "server/utils/note.ts")
    const sharedFile = join(root, "shared/types/note.ts")
    await writeModule(serverFile, tableChecks)
    await writeModule(sharedFile, tableChecks)
    const program = createTypeProgram([serverFile, sharedFile, generatedTypes], { allowImportingTsExtensions: true })
    expect(formatDiagnostics(program)).toEqual([])
  }, 60_000)

  it.each([
    { dev: false, name: "postgres.js without pg", packages: ["postgres"], checks: [
      "export const rows = () => db.$client`select 1 as n`",
      "// @ts-expect-error A postgres.js client is not a pg Pool.",
      "export const total = () => useDatabase().db.$client.totalCount",
    ] },
    { dev: true, name: "postgres.js with a PGlite fallback", packages: ["postgres", "@electric-sql/pglite"], checks: [
      "import type { PGlite } from '@electric-sql/pglite'",
      "import type { Sql } from 'postgres'",
      "export const client: Sql | PGlite = db.$client",
      "// @ts-expect-error The client can be PGlite.",
      "export const unchecked = () => client`select 1`",
      "export const rows = () => typeof client === 'function' ? client`select 1` : client.query('select 1')",
    ] },
    { dev: false, driver: "node-postgres", name: "node-postgres with the documented declarations", packages: ["pg", "@types/pg"], checks: [
      "export const total: number = useDatabase().db.$client.totalCount",
      "// @ts-expect-error A Pool has no unsafe method.",
      "export const missing = () => db.$client.unsafe('select 1')",
    ] },
    { dev: false, driver: "drizzle-postgres", name: "drizzle-postgres without postgres or pg", packages: [], checks: [
      "import type { Pool } from 'drizzle-orm/postgres/client'",
      "export const client: Pool = useDatabase().db.$client",
      "export const idle: number = db.$client.idleCount",
      "// @ts-expect-error A Drizzle Pool has no unsafe method.",
      "export const missing = () => db.$client.unsafe('select 1')",
      "// @ts-expect-error A Drizzle Pool has no totalCount.",
      "export const total = () => db.$client.totalCount",
    ] },
    { dev: true, driver: "node-postgres", name: "node-postgres in development, with the PGlite of app tests", packages: ["pg", "@types/pg", "@electric-sql/pglite"], checks: [
      "import type { PGlite } from '@electric-sql/pglite'",
      "import type { Pool } from 'pg'",
      "export const client: Pool | PGlite = db.$client",
      "// @ts-expect-error The client can be PGlite.",
      "export const unchecked = () => db.$client.totalCount",
      "export const count = () => 'totalCount' in client ? client.totalCount : 0",
    ] },
    { dev: true, driver: "node-postgres", name: "node-postgres in development, without PGlite", packages: ["pg", "@types/pg"], checks: [
      "import type { Pool } from 'pg'",
      "export const client: Pool = db.$client",
      "export const count = () => db.$client.totalCount",
    ] },
  ])("types db.$client for $name", async ({ dev, driver, packages, checks }) => {
    const root = await createApp()
    await writeModule(join(root, "server/databases/default.ts"), [
      "import { defineDatabase } from '@vite-hub/database'",
      "import { pgTable, serial } from 'drizzle-orm/pg-core'",
      `export default defineDatabase({ dialect: 'postgresql', ${driver ? `driver: '${driver}', ` : ""}schema: { notes: pgTable('notes', { id: serial('id').primaryKey() }) } })`,
    ])
    for (const pkg of packages) {
      const destination = join(root, "node_modules", pkg)
      await mkdir(dirname(destination), { recursive: true })
      await symlink(join(import.meta.dirname, "../node_modules", pkg), destination)
    }
    const nuxt = await setupNuxtDatabase(nuxtAppOptions(root, dev))
    await nuxt.runNitroConfig({ alias: {}, preset: "node" })

    const serverFile = join(root, "server/api/client.ts")
    await writeModule(serverFile, [
      "import { db, useDatabase } from '@vite-hub/database'",
      ...checks,
    ])
    const program = createTypeProgram([serverFile, join(root, ".vitehub/types/database.d.ts")])
    expect(formatDiagnostics(program)).toEqual([])
    const pgDeclarations = program.getSourceFiles().filter(file => /\/node_modules\/@types\/pg\//.test(file.fileName))
    expect(pgDeclarations.length > 0).toBe(packages.includes("pg"))
  }, 60_000)

  it("typechecks the generated Cloudflare middleware without @cloudflare/workers-types", async () => {
    const root = await createApp()
    const nuxt = await setupNuxtDatabase(nuxtAppOptions(root), { driver: "cloudflare" })
    await nuxt.runNitroConfig({ alias: {}, preset: "cloudflare-module" })

    const middleware = join(root, ".vitehub/nitro/database/middleware.ts")
    const source = await readFile(middleware, "utf8")
    expect(source).toContain("from 'cloudflare:workers'")
    expect(source).not.toMatch(/from ["']@vite-hub\//)
    const program = createTypeProgram([middleware, join(import.meta.dirname, "../../vite-hub/templates/cloudflare-workers.d.ts")])
    expect(formatDiagnostics(program)).toEqual([])
  }, 60_000)
})

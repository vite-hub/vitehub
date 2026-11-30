import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { createProgram, flattenDiagnosticMessageText, getPreEmitDiagnostics, ModuleKind, ModuleResolutionKind, ScriptTarget } from "typescript"
import { afterEach, describe, expect, it } from "vitest"

import { hubDatabase } from "../src/nuxt.ts"

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { force: true, recursive: true })))
})

async function writeModule(file: string, lines: string[]) {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, [...lines, ""].join("\n"))
}

// Inside the repository, so that the app resolves `@vite-hub/database` and Drizzle.
async function createApp() {
  const baseDir = join(import.meta.dirname, "../../../.vitest-tmp")
  await mkdir(baseDir, { recursive: true })
  const root = await mkdtemp(join(baseDir, "nuxt-types-"))
  tempDirs.push(root)
  // The config marks the project root, so ViteHub does not climb to the repository.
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

// Reads tables through `schema` and through the registry. A `@ts-expect-error` fails when the types are `any`.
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
    const baseDir = join(import.meta.dirname, "../../../.vitest-tmp")
    await mkdir(baseDir, { recursive: true })
    const root = await mkdtemp(join(baseDir, "nuxt-types-empty-"))
    tempDirs.push(root)
    // The config marks the project root, so ViteHub does not climb to the repository and find its example Definitions.
    await writeModule(join(root, "nuxt.config.ts"), ["export default {}"])
    const buildDir = join(root, ".nuxt")
    const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
    await hubDatabase()(undefined, {
      hook: (name: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
        if (name === "nitro:config") hooks.push(callback)
      },
      options: { buildDir, dev: false, rootDir: root, serverDir: join(root, "server"), srcDir: join(root, "app"), vite: {} },
    })
    for (const hook of hooks) await hook({ alias: {}, preset: "node" })
    await expect(readFile(join(root, ".vitehub/types/database.d.ts"), "utf8")).resolves.toContain("interface DatabaseRegistry")
  })

  it.each(["node", "vercel", "cloudflare-module"])("types schema tables in server/ and shared/ after nuxt prepare on %s", async (preset) => {
    const root = await createApp()
    const buildDir = join(root, ".nuxt")
    const options: Record<string, unknown> = { buildDir, dev: false, rootDir: root, serverDir: join(root, "server"), srcDir: join(root, "app"), vite: {} }
    const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
    const prepareTypesHooks: Array<(context: { references: { path: string }[], sharedTsConfig: { include?: string[] }, serverTsConfig: { include?: string[] } }) => void> = []
    await hubDatabase()(undefined, {
      hook: (name: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
        if (name === "nitro:config") hooks.push(callback)
        if (name === "prepare:types") prepareTypesHooks.push(callback as (context: { references: { path: string }[], sharedTsConfig: { include?: string[] }, serverTsConfig: { include?: string[] } }) => void)
      },
      options,
    })
    // `nuxt prepare` resolves the Nitro config and runs no Vite build.
    for (const hook of hooks) await hook({ alias: {}, preset })

    const generatedTypes = join(root, ".vitehub/types/database.d.ts")
    await expect(readFile(generatedTypes, "utf8")).resolves.toContain("interface DatabaseRegistry")
    // Nuxt resolves tsconfig includes from the build directory.
    const typeContext: {
      references: { path: string }[]
      sharedTsConfig: { include?: string[] }
      serverTsConfig: { include?: string[] }
    } = { references: [], sharedTsConfig: {}, serverTsConfig: {} }
    for (const prepareTypes of prepareTypesHooks) prepareTypes(typeContext)
    expect(typeContext.references.map(reference => reference.path)).toContain(generatedTypes)
    expect(typeContext.sharedTsConfig.include?.map(path => resolve(buildDir, path))).toContain(generatedTypes)
    expect(typeContext.serverTsConfig.include?.map(path => resolve(buildDir, path))).toContain(generatedTypes)

    const serverFile = join(root, "server/utils/note.ts")
    const sharedFile = join(root, "shared/types/note.ts")
    await writeModule(serverFile, tableChecks)
    await writeModule(sharedFile, tableChecks)
    const program = createProgram({
      options: {
        allowImportingTsExtensions: true,
        module: ModuleKind.ESNext,
        moduleResolution: ModuleResolutionKind.Bundler,
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        target: ScriptTarget.ES2022,
        types: [],
      },
      rootNames: [serverFile, sharedFile, generatedTypes],
    })
    expect(getPreEmitDiagnostics(program).map(diagnostic => flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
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
    { dev: false, name: "node-postgres with the documented declarations", packages: ["pg", "@types/pg"], checks: [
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
    { dev: true, name: "node-postgres with a PGlite fallback", packages: ["pg", "@types/pg", "@electric-sql/pglite"], checks: [
      "import { Pool } from 'pg'",
      "const client = db.$client",
      "// @ts-expect-error A PGlite client has no totalCount.",
      "export const unchecked = () => client.totalCount",
      "export const count = () => client instanceof Pool ? client.totalCount : client.closed",
    ] },
  ] as Array<{ checks: string[], dev: boolean, driver?: string, name: string, packages: string[] }>)("types db.$client for $name", async ({ dev, driver, packages, checks }) => {
    const root = await createApp()
    await writeModule(join(root, "server/databases/default.ts"), [
      "import { defineDatabase } from '@vite-hub/database'",
      "import { pgTable, serial } from 'drizzle-orm/pg-core'",
      `export default defineDatabase({ dialect: 'postgresql', ${driver ? `driver: '${driver}', ` : packages.includes("pg") ? "driver: 'node-postgres', " : ""}schema: { notes: pgTable('notes', { id: serial('id').primaryKey() }) } })`,
    ])
    for (const pkg of packages) {
      const destination = join(root, "node_modules", pkg)
      await mkdir(dirname(destination), { recursive: true })
      await symlink(join(import.meta.dirname, "../node_modules", pkg), destination)
    }
    const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
    await hubDatabase()(undefined, {
      hook: (name: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
        if (name === "nitro:config") hooks.push(callback)
      },
      options: { buildDir: join(root, ".nuxt"), dev, rootDir: root, serverDir: join(root, "server"), srcDir: join(root, "app"), vite: {} },
    })
    for (const hook of hooks) await hook({ alias: {}, preset: "node" })

    const serverFile = join(root, "server/api/client.ts")
    await writeModule(serverFile, [
      "import { db, useDatabase } from '@vite-hub/database'",
      ...checks,
    ])
    const program = createProgram({
      options: {
        module: ModuleKind.ESNext,
        moduleResolution: ModuleResolutionKind.Bundler,
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        target: ScriptTarget.ES2022,
        types: [],
      },
      rootNames: [serverFile, join(root, ".vitehub/types/database.d.ts")],
    })
    expect(getPreEmitDiagnostics(program).map(diagnostic => flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
    const pgDeclarations = program.getSourceFiles().filter(file => /\/node_modules\/@types\/pg\//.test(file.fileName))
    expect(pgDeclarations.length > 0).toBe(packages.includes("pg"))
  }, 60_000)

  it("typechecks the generated Cloudflare middleware without @cloudflare/workers-types", async () => {
    const root = await createApp()
    const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
    await hubDatabase({ driver: "cloudflare" })(undefined, {
      hook: (name: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
        if (name === "nitro:config") hooks.push(callback)
      },
      options: { buildDir: join(root, ".nuxt"), dev: false, rootDir: root, serverDir: join(root, "server"), srcDir: join(root, "app"), vite: {} },
    })
    for (const hook of hooks) await hook({ alias: {}, preset: "cloudflare-module" })

    // The app's tsconfig reaches the generated middleware, and `vite-hub/nuxt` adds this declaration on Cloudflare.
    const middleware = join(root, ".vitehub/nitro/database/middleware.ts")
    const source = await readFile(middleware, "utf8")
    expect(source).toContain("from 'cloudflare:workers'")
    // An app that does not list `@vite-hub/database` resolves the runtime too: the import is a path.
    expect(source).not.toMatch(/from ["']@vite-hub\//)
    const program = createProgram({
      options: {
        module: ModuleKind.ESNext,
        moduleResolution: ModuleResolutionKind.Bundler,
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        target: ScriptTarget.ES2022,
        types: [],
      },
      rootNames: [middleware, join(import.meta.dirname, "../../vite-hub/templates/cloudflare-workers.d.ts")],
    })
    expect(getPreEmitDiagnostics(program).map(diagnostic => flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([])
  }, 60_000)
})

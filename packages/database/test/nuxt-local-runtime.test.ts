import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

import { build } from "esbuild"
import { describe, expect, it, vi } from "vitest"

import { hubDatabase } from "../src/nuxt.ts"
import { postgresEnvNames } from "../src/runtime/postgres-env.ts"
import { sharedRuntimeKey } from "../src/runtime/shared-runtime.ts"

const execFileAsync = promisify(execFile)
const packageRoot = fileURLToPath(new URL("..", import.meta.url))

describe("Nuxt production Node Database runtime", () => {
  it("bundles request middleware without a direct Database dependency", async () => {
    // Stay outside the checkout so the generated import cannot find workspace dependencies.
    const root = await mkdtemp(resolve(packageRoot, "../../../.vitest-nuxt-stats-"))
    const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
    try {
      await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}')
      await hubDatabase()(undefined, {
        hook: (event: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
          if (event === "nitro:config") hooks.push(callback)
        },
        options: { dev: false, nitro: { preset: "node-server" }, rootDir: root, vite: {} },
      })
      for (const hook of hooks) await hook({})
      const output = join(root, "middleware.mjs")
      await build({
        bundle: true,
        entryPoints: [join(root, ".vitehub/nitro/database/request-stats.ts")],
        format: "esm",
        outfile: output,
        platform: "node",
      })
      const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "-e", [
        `import middleware from ${JSON.stringify(pathToFileURL(output).href)}`,
        "console.log(middleware({}, () => 42))",
      ].join("\n")], { cwd: root })
      expect(stdout.trim()).toBe("42")
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each(["default", "orders"])("queries the configured %s SQLite database through the generated host alias", async (name) => {
    const root = await mkdtemp(join(packageRoot, ".vitest-nuxt-node-"))
    const definition = join(root, "server/databases", name, "index.ts")
    const databaseUrl = `file:${join(root, "data", `${name}.sqlite`)}`
    const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
    try {
      await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}')
      await mkdir(dirname(definition), { recursive: true })
      await writeFile(definition, [
        'import { defineDatabase } from "@vite-hub/database"',
        'import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"',
        "export default defineDatabase({",
        `  name: ${JSON.stringify(name)},`,
        ...(name === "orders" ? [`  connection: { url: ${JSON.stringify(databaseUrl)} },`] : []),
        '  schema: { users: sqliteTable("users", { id: integer("id").primaryKey(), name: text("name").notNull() }) },',
        "})",
      ].join("\n"))
      await hubDatabase({
        connection: { url: name === "default" ? databaseUrl : "file:unused.sqlite" },
        ...(name === "orders" ? { driver: "cloudflare", databaseId: "content-id", databaseName: "content-db" } as const : {}),
      })(undefined, {
        hook: (event: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
          if (event === "nitro:config") hooks.push(callback)
        },
        options: { buildDir: join(root, ".nuxt"), dev: false, nitro: { preset: "node-server" }, rootDir: root, vite: {} },
      })
      const config = { alias: {} as Record<string, string>, exportConditions: ["node"] }
      for (const hook of hooks) await hook(config)
      expect(config.exportConditions).toEqual(["node"])
      const runtime = config.alias["@vite-hub/database/runtime/registry"]
      // Nuxt CLI clears buildDir after ready() and nitro:config, before compiling.
      await rm(join(root, ".nuxt"), { recursive: true, force: true })
      await expect(readFile(runtime!, "utf8")).resolves.toContain("return createUseDatabase(databases, Object.keys(configured()))(name)")

      const entry = join(root, "server.mjs")
      await writeFile(entry, [
        'import { useDatabase } from "@vite-hub/database"',
        `const { db, schema } = useDatabase(${JSON.stringify(name)})`,
        'if (process.argv[2] === "seed") {',
        '  await db.run("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL)")',
        '  await db.insert(schema.users).values({ id: 7, name: "Migrated user" })',
        "}",
        "console.log(JSON.stringify(await db.select().from(schema.users)))",
      ].join("\n"))
      const output = join(root, "server.output.mjs")
      await build({
        alias: { ...config.alias, "@vite-hub/database": join(packageRoot, "src/index.ts") },
        bundle: true,
        entryPoints: [entry],
        format: "esm",
        outfile: output,
        packages: "external",
        platform: "node",
        plugins: [{
          name: "node-file-imports",
          setup(plugin) {
            // Nitro accepts file URLs. Resolve source .js imports to .ts when testing the unpacked owner.
            plugin.onResolve({ filter: /^file:\/\// }, args => plugin.resolve(fileURLToPath(args.path), {
              kind: args.kind,
              resolveDir: args.resolveDir,
            }))
          },
        }],
      })
      for (const mode of ["seed", "read"]) {
        const { stdout } = await execFileAsync(process.execPath, [output, mode], { cwd: root })
        expect(JSON.parse(stdout)).toEqual([{ id: 7, name: "Migrated user" }])
      }
      expect((await readFile(join(root, "data", `${name}.sqlite`))).subarray(0, 15).toString()).toBe("SQLite format 3")
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

it("shares the Databases with the Node-loaded registry at Nitro dev startup", async () => {
  const root = await mkdtemp(join(packageRoot, ".vitest-nuxt-dev-"))
  const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
  try {
    await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}')
    await mkdir(join(root, "server/databases"), { recursive: true })
    await writeFile(join(root, "server/databases/default.ts"), [
      'import { defineDatabase } from "@vite-hub/database"',
      'import { integer, sqliteTable } from "drizzle-orm/sqlite-core"',
      'export default defineDatabase({ schema: { notes: sqliteTable("notes", { id: integer("id").primaryKey() }) } })',
    ].join("\n"))
    await hubDatabase({ connection: { url: `file:${join(root, "data/default.sqlite")}` } })(undefined, {
      hook: (event: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
        if (event === "nitro:config") hooks.push(callback)
      },
      options: { buildDir: join(root, ".nuxt"), dev: true, nitro: { preset: "node-server" }, rootDir: root, vite: {} },
    })
    const config = { alias: {} as Record<string, string>, plugins: [] as string[] }
    for (const hook of hooks) await hook(config)
    const output = join(root, "startup.output.mjs")
    await build({
      alias: { ...config.alias, "@vite-hub/database": join(packageRoot, "src/index.ts") },
      bundle: true,
      format: "esm",
      outfile: output,
      packages: "external",
      platform: "node",
      plugins: [{
        name: "node-file-imports",
        setup(plugin) {
          plugin.onResolve({ filter: /^file:\/\// }, args => plugin.resolve(fileURLToPath(args.path), { kind: args.kind, resolveDir: args.resolveDir }))
        },
      }],
      stdin: {
        contents: [
          ...config.plugins.map((file, index) => `import plugin${index} from ${JSON.stringify(file)}`),
          ...config.plugins.map((_, index) => `await plugin${index}()`),
        ].join("\n"),
        resolveDir: root,
      },
    })
    await import(pathToFileURL(output).href)

    vi.resetModules()
    vi.doMock("#vitehub/database/databases", () => import("../src/runtime/virtual-databases.ts"))
    const nodeCopy = await import("../src/runtime/registry.ts")
    // SAFETY: The test app has no generated registry types, so look the Database up by its runtime name, as Workspace does.
    const useDatabase = nodeCopy.useDatabase as unknown as (name: string) => { schema: Record<string, unknown> }
    expect(Object.keys(useDatabase("default").schema)).toEqual(["notes"])
  }
  finally {
    vi.doUnmock("#vitehub/database/databases")
    Reflect.deleteProperty(globalThis, sharedRuntimeKey)
    await rm(root, { recursive: true, force: true })
  }
})

it("serves a page and a Postgres query in standalone Nitro dev", async () => {
  const { build: buildNitro, createNitro } = await import("nitro/builder")
  const root = await mkdtemp(join(packageRoot, ".vitest-nuxt-dev-postgres-"))
  const definitionFile = join(root, "server/databases/default.ts")
  const page = join(root, "page.ts")
  const query = join(root, "query.ts")
  const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
  try {
    await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}')
    await mkdir(dirname(definitionFile), { recursive: true })
    const definition = 'export default defineDatabase({ dialect: "postgresql", driver: "pglite", schema: {} })\n'
    await writeFile(definitionFile, `import { defineDatabase } from ${JSON.stringify(join(packageRoot, "src/definition.ts"))}\n${definition}`)
    await hubDatabase()(undefined, {
      hook: (event: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
        if (event === "nitro:config") hooks.push(callback)
      },
      options: { buildDir: join(root, ".nuxt"), dev: true, nitro: { preset: "node-server" }, rootDir: root, vite: {} },
    })
    const alias: Record<string, string> = {
      "#vitehub/database/libsql": join(packageRoot, "src/runtime/libsql-disabled.ts"),
      "vite-hub/database": join(packageRoot, "src/index.ts"),
    }
    const config = { alias, plugins: [] as string[] }
    for (const hook of hooks) await hook(config)
    const registry = config.alias["@vite-hub/database/runtime/registry"]!

    await writeFile(registry, (await readFile(registry, "utf8")).replaceAll(/(file:\/\/[^"]+\/src\/runtime\/[\w-]+)\.js"/g, (_, file: string) => `${file}.ts"`))

    expect(await readFile(registry, "utf8")).not.toMatch(/^const .* = await /m)
    await writeFile(definitionFile, `import { defineDatabase } from "vite-hub/database"\n${definition}`)
    await writeFile(page, 'export default () => new Response("Hello", { headers: { "content-type": "text/html" } })\n')
    await writeFile(query, [
      'import { useDatabase } from "vite-hub/database"',
      "export default async () => {",
      "  const { rows } = await useDatabase().db.execute('select 1 as one')",
      "  return rows",
      "}",
    ].join("\n"))
    const nitro = await createNitro({ ...config, builder: "rolldown", dev: true, handlers: [{ handler: page, route: "/" }, { handler: query, route: "/api/query" }], logLevel: 0, rootDir: root })
    try {
      const compiled = new Promise<void>((resolve, reject) => {
        nitro.hooks.hookOnce("compiled", () => resolve())
        nitro.hooks.hookOnce("dev:error", error => reject(error))
      })
      await buildNitro(nitro)
      await compiled
      const bundle = pathToFileURL(join(nitro.options.output.serverDir, "index.mjs")).href
      const probe = join(root, "probe.mjs")
      const result = join(root, "result.json")
      await writeFile(probe, [
        'import { writeFileSync } from "node:fs"',
        `import server from ${JSON.stringify(bundle)}`,
        'const home = await server.fetch(new Request("http://localhost/"))',
        'const query = await server.fetch(new Request("http://localhost/api/query"))',
        `writeFileSync(${JSON.stringify(result)}, JSON.stringify([home.status, await home.text(), query.status, await query.text()]))`,
      ].join("\n"))
      await execFileAsync(process.execPath, [probe], { cwd: root, timeout: 20_000 })
      expect(JSON.parse(await readFile(result, "utf8"))).toEqual([200, "Hello", 200, '[{"one":1}]'])
    }
    finally {
      await nitro.close()
    }
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

it.each(["pglite", "postgres.js"])("loads the Nitro dev registry with %s and preserves its raw client", async (driver) => {
  const root = await mkdtemp(join(packageRoot, ".vitest-nuxt-dev-postgres-"))
  const definitionFile = join(root, "server/databases/default.ts")
  const hooks: Array<(config: Record<string, unknown>) => Promise<void> | void> = []
  try {
    await writeFile(join(root, "package.json"), '{"private":true,"type":"module"}')
    await mkdir(dirname(definitionFile), { recursive: true })
    await writeFile(definitionFile, "export default defineDatabase({ dialect: 'postgresql', connection: { url: process.env.DATABASE_URL }, schema: {} })\n")
    await hubDatabase()(undefined, {
      hook: (event: string, callback: (config: Record<string, unknown>) => Promise<void> | void) => {
        if (event === "nitro:config") hooks.push(callback)
      },
      options: { buildDir: join(root, ".nuxt"), dev: true, nitro: { preset: "node-server" }, rootDir: root, vite: {} },
    })
    const config = { alias: {} as Record<string, string>, plugins: [] as string[] }
    for (const hook of hooks) await hook(config)
    const registry = config.alias["@vite-hub/database/runtime/registry"]!

    const runtimeSource = `${pathToFileURL(join(packageRoot, "src/runtime")).href}/`
    await writeFile(registry, (await readFile(registry, "utf8")).replaceAll(/(file:\/\/[^"]+\/src\/runtime\/[\w-]+)\.js"/g, (_, file: string) => `${file}.ts"`))
    expect(await readFile(registry, "utf8")).toContain(`import { withDevPglite } from "${runtimeSource}pglite.ts"`)

    await writeFile(definitionFile, [
      `import { defineDatabase } from ${JSON.stringify(pathToFileURL(join(packageRoot, "src/definition.ts")).href)}`,
      `import { useDatabase } from ${JSON.stringify(pathToFileURL(registry).href)}`,
      "export const read = () => useDatabase()",
      "export default defineDatabase({ dialect: 'postgresql', connection: { url: process.env.DATABASE_URL }, schema: {} })",
    ].join("\n"))
    const entry = join(root, "query.mjs")
    await writeFile(entry, [
      "import assert from 'node:assert/strict'",
      `import { read } from ${JSON.stringify(pathToFileURL(definitionFile).href)}`,
      `import share, { db as generatedDb } from ${JSON.stringify(pathToFileURL(registry).href)}`,
      "import { db as packageDb } from '@vite-hub/database'",
      "share()",
      "const { db } = read()",
      "assert.equal(generatedDb.$client, db.$client)",
      "assert.equal(packageDb.$client, db.$client)",
      ...(driver === "pglite" ? [
        "const { rows } = await db.execute('select 1 as one')",
        "assert.deepEqual(rows, [{ one: 1 }])",
        "await generatedDb.$client.close()",
      ] : [
        "assert.equal(typeof generatedDb.$client.unsafe, 'function')",
        "assert.equal(typeof packageDb.$client.unsafe, 'function')",
        "await generatedDb.$client.end()",
      ]),
    ].join("\n"))
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "DATABASE_URL" && !(postgresEnvNames as readonly string[]).includes(name)))
    if (driver === "postgres.js") env.DATABASE_URL = "postgres://localhost/app"
    await execFileAsync(process.execPath, [entry], { cwd: root, env })
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
}, 60_000)

import { existsSync } from "node:fs"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import { createDbCliContributor } from "../src/cli.ts"
import { createRuntimeEnvConfigValue } from "../src/config-value.ts"
import { createCliOutput } from "./support/cli.ts"
import { deferred, tempDir, testDir } from "./support/temp.ts"

import type { ResolvedDBViteConfig, ResolvedDrizzleDatabaseConfig } from "../src/types.ts"

vi.mock("node:timers/promises", () => ({ setTimeout: vi.fn(async () => {}) }))
vi.mock("@libsql/client", { spy: true })

function openClient(url: string) {
  const client = createClient({ url })
  onTestFinished(() => client.close())
  return client
}

const seed = `
CREATE TABLE notes (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, score REAL, data BLOB);
CREATE TABLE tags (name TEXT PRIMARY KEY, note_id INTEGER REFERENCES notes(id)) WITHOUT ROWID;
CREATE INDEX notes_title_idx ON notes (title);
CREATE VIEW titles AS SELECT title FROM notes;
CREATE TABLE audit (note_id INTEGER);
CREATE TRIGGER notes_audit AFTER INSERT ON notes BEGIN INSERT INTO audit (note_id) VALUES (new.id); END;
INSERT INTO notes (title, score, data) VALUES ('it''s "quoted"', 1.0, x'00ff'), ('line
break' || char(0) || 'after', NULL, NULL);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1200) INSERT INTO notes (title, score) SELECT 'note ' || i, i / 4.0 FROM n;
INSERT INTO tags VALUES ('b', 2), ('a', 1);
CREATE TABLE documents (title TEXT);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1200) INSERT INTO documents (rowid, title) SELECT i * 2, 'document ' || i FROM n;
CREATE VIRTUAL TABLE search USING fts5(title);
INSERT INTO search (rowid, title) VALUES (42, 'searchable');
`

async function seedDatabase(file: string) {
  await mkdir(join(file, ".."), { recursive: true })
  const client = createClient({ url: `file:${file}` })
  try {
    await client.executeMultiple(seed)
  }
  finally {
    client.close()
  }
}

async function readAll(url: string) {
  const client = createClient({ url })
  try {
    const read = async (sql: string) => {
      const result = await client.execute(sql)
      return result.rows.map(row => Array.from(result.columns, (_, index) => row[index]).map(value => value instanceof ArrayBuffer ? [...new Uint8Array(value)] : value))
    }
    return {
      audit: await read("SELECT count(*) FROM audit"),
      documents: await read("SELECT rowid, title FROM documents ORDER BY rowid"),
      notes: await read("SELECT id, title, hex(title), score, typeof(score), data FROM notes ORDER BY id"),
      schema: await read("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name"),
      search: await read("SELECT rowid, title FROM search WHERE search MATCH 'searchable'"),
      sequence: await read("SELECT name, seq FROM sqlite_sequence"),
      tags: await read("SELECT name, note_id FROM tags ORDER BY name"),
    }
  }
  finally {
    client.close()
  }
}

async function createProject(databases: Record<string, Partial<ResolvedDrizzleDatabaseConfig>>) {
  const rootDir = await tempDir(".db-export-", testDir)
  const resolved = Object.fromEntries(Object.entries(databases).map(([name, database]) => [name, {
    dialect: "sqlite",
    migrationsDir: join(rootDir, "migrations"),
    name,
    ...database,
  }]))
  const contributor = createDbCliContributor(undefined, () => ({
    databaseNames: Object.keys(resolved),
    databases: resolved,
    rootDir,
  }) as unknown as ResolvedDBViteConfig)!

  async function run(args: string[] = [], options: { env?: NodeJS.ProcessEnv, fetch?: typeof fetch, spawn?: unknown } = {}) {
    const output = createCliOutput()
    const command = contributor.namespaces[0]!.features.find(candidate => candidate.name === "export")!
    const exitCode = await command.run(args, { cwd: rootDir, env: options.env ?? {}, fetch: options.fetch, rootDir, spawn: options.spawn ?? vi.fn(), stderr: output.stderr, stdout: output.stdout } as never)
    return output.result(exitCode)
  }

  return { rootDir, run }
}

describe("vitehub database export", () => {
  it("restores positive and negative infinite REAL values", async () => {
    const project = await createProject({ default: { connection: { url: "file:source.db" } } })
    const source = createClient({ url: `file:${join(project.rootDir, "source.db")}` })
    await source.executeMultiple("CREATE TABLE numbers (value REAL); INSERT INTO numbers VALUES (1e999), (-1e999), (1.5), (NULL);")
    source.close()

    await expect(project.run(["--output", "dump.sql"])).resolves.toMatchObject({ exitCode: 0, stderr: "" })
    const restored = openClient(`file:${join(project.rootDir, "restored.db")}`)
    await restored.executeMultiple(await readFile(join(project.rootDir, "dump.sql"), "utf8"))
    const result = await restored.execute("SELECT value, typeof(value) FROM numbers ORDER BY rowid")
    expect(result.rows.map(row => [row[0], row[1]])).toEqual([[Infinity, "real"], [-Infinity, "real"], [1.5, "real"], [null, "null"]])
  })

  it("prefers a configured remote libSQL connection over a native D1 binding", async () => {
    const project = await createProject({ default: {
      cloudflare: { binding: "DB", databaseId: "db-uuid", migrationsDir: "migrations" },
      connection: { authToken: "libsql-secret", url: "libsql://db.example.com" },
    } })
    const source = join(project.rootDir, "source.db")
    await seedDatabase(source)
    const client = openClient(`file:${source}`)
    const open = vi.mocked(createClient).mockReturnValueOnce(client)
    onTestFinished(() => {
      open.mockReset()
    })
    const request = vi.fn(async () => { throw new Error("Unexpected Cloudflare request") })
    const result = await project.run(["--remote", "--output", "dump.sql"], { fetch: request as typeof fetch })
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: expect.stringContaining("libSQL libsql://db.example.com") })
    expect(open).toHaveBeenCalledWith({ authToken: "libsql-secret", url: "libsql://db.example.com" })
    expect(request).not.toHaveBeenCalled()
    await expect(readFile(join(project.rootDir, "dump.sql"), "utf8")).resolves.toContain("CREATE TABLE notes")
  })

  it.each([
    { added: [], key: "id", reads: 1, schema: "CREATE TABLE items (id INTEGER PRIMARY KEY, value TEXT) WITHOUT ROWID" },
    { added: [], key: "id", reads: 1, schema: "CREATE TABLE items (id INTEGER PRIMARY KEY, value TEXT, _rowid_ AS (1), rowid AS (1), oid AS (1))" },
    { added: ["new value"], key: "rowid", reads: 3, schema: "CREATE VIRTUAL TABLE items USING fts5(value)" },
  ])("keeps proxy rows complete during writes without offset paging: $schema", async ({ added, key, reads: pages, schema }) => {
    const project = await createProject({ default: { cloudflare: { binding: "DB", http: { authToken: "proxy-secret", url: "https://proxy.example.com/raw" }, migrationsDir: "migrations" } } })
    const client = openClient(`file:${join(project.rootDir, "source.db")}`)
    let reads = 0
    await client.executeMultiple(`${schema};
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1202)
      INSERT INTO items (${key}, value) SELECT i, 'value ' || i FROM n;`)
    const expected = (await client.execute("SELECT value FROM items ORDER BY value")).rows.map(row => row[0])
    const request = vi.fn(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const { sql } = JSON.parse(String(init!.body)) as { sql: string }
      const result = await client.execute(sql)
      if (sql.includes('FROM "items"') && ++reads === 1) {
        await client.executeMultiple(`DELETE FROM items WHERE ${key} <= 100; INSERT INTO items (${key}, value) VALUES (2000, 'new value');`)
      }
      const rows = result.rows.map(row => result.columns.map((_, index) => row[index]))
      return Response.json({ result: [{ results: { columns: [], rows }, success: true }], success: true })
    })
    await expect(project.run(["--remote", "--output", "dump.sql"], { fetch: request as typeof fetch })).resolves.toMatchObject({ exitCode: 0, stderr: "" })
    const restored = openClient(`file:${join(project.rootDir, "restored.db")}`)
    await restored.executeMultiple(`BEGIN;\n${await readFile(join(project.rootDir, "dump.sql"), "utf8")}COMMIT;`)
    expect((await restored.execute("SELECT value FROM items ORDER BY value")).rows.map(row => row[0])).toEqual([...added, ...expected])
    expect(reads).toBe(pages)
  })

  it.each(["_rowid_", "rowid", "oid", "_rowid_,rowid", "_rowid_,rowid,oid"])("restores over 500 rows when generated columns shadow %s", async (alias) => {
    const project = await createProject({ default: { connection: { url: "file:source.db" } } })
    const client = createClient({ url: `file:${join(project.rootDir, "source.db")}` })
    const aliases = alias.split(",")
    const readableRowid = ["_rowid_", "rowid", "oid"].find(name => !aliases.includes(name))
    await client.executeMultiple(`
      CREATE TABLE documents (title TEXT, ${aliases.map(name => `"${name}" INTEGER GENERATED ALWAYS AS (1) ${name === "rowid" ? "VIRTUAL" : "STORED"}`).join(",")});
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1202)
      INSERT INTO documents (${readableRowid ? `${readableRowid}, ` : ""}title) SELECT ${readableRowid ? "i * 2, " : ""}'document ' || i FROM n;
    `)
    const select = `SELECT ${readableRowid ? `${readableRowid}, ` : ""}* FROM documents ORDER BY title`
    const original = await client.execute(select)
    const expected = original.rows.map(row => original.columns.map((_, index) => row[index]))
    client.close()

    await expect(project.run(["--output", "dump.sql"])).resolves.toMatchObject({ exitCode: 0, stderr: "" })
    const dump = await readFile(join(project.rootDir, "dump.sql"), "utf8")
    const restored = openClient(`file:${join(project.rootDir, "restored.db")}`)
    await restored.executeMultiple(`BEGIN;\n${dump}COMMIT;`)
    const actual = await restored.execute(select)
    expect(actual.rows.map(row => actual.columns.map((_, index) => row[index]))).toEqual(expected)
  })

  it.each(["content=''", 'content = ""', "content=``"])("rejects contentless FTS5 instead of losing its index: %s", async (option) => {
    const project = await createProject({ default: { connection: { url: "file:source.db" } } })
    const client = createClient({ url: `file:${join(project.rootDir, "source.db")}` })
    await client.executeMultiple(`CREATE VIRTUAL TABLE search USING fts5(title, ${option}); INSERT INTO search (rowid, title) VALUES (42, 'searchable');`)
    expect((await client.execute("SELECT rowid FROM search WHERE search MATCH 'searchable'")).rows[0]![0]).toBe(42)
    client.close()

    const result = await project.run(["--output", "dump.sql"])
    expect(result).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("DATABASE_EXPORT_FAILED") })
    expect(result.stderr).toContain("contentless FTS5")
    expect(result.stderr).toContain("search")
    await expect(readdir(project.rootDir)).resolves.toEqual(["source.db"])
  })

  it("dumps the local SQLite file, and the dump restores the same data", async () => {
    const project = await createProject({ default: {} })
    const source = join(project.rootDir, ".vitehub/data/database/sqlite.db")
    await seedDatabase(source)

    const result = await project.run()
    expect(result).toMatchObject({ exitCode: 0, stderr: "" })
    expect(result.stdout).toMatch(/^\[vitehub\] Database "default" \(local SQLite \.vitehub\/data\/database\/sqlite\.db\): exported to \.vitehub\/exports\/database\/default-local-\d{4}-\d\d-\d\dT\d+Z\.sql\.\n$/)
    const [file] = await readdir(join(project.rootDir, ".vitehub/exports/database"))
    const dump = await readFile(join(project.rootDir, ".vitehub/exports/database", file!), "utf8")
    expect(dump.startsWith("PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE notes")).toBe(true)
    expect(dump).toContain("INSERT INTO \"notes\" (\"id\",\"title\",\"score\",\"data\") VALUES(1,'it''s \"quoted\"',1.0,X'00FF');")
    expect(dump).not.toMatch(/^(?:BEGIN TRANSACTION|COMMIT);$/m)
    expect(dump.indexOf("CREATE TRIGGER")).toBeGreaterThan(dump.lastIndexOf("INSERT INTO \"notes\""))

    const restored = join(project.rootDir, "restored.db")
    const client = createClient({ url: `file:${restored}` })
    await client.executeMultiple(`BEGIN;\n${dump}COMMIT;`)
    client.close()
    const expected = await readAll(`file:${source}`)
    expect(expected.notes).toHaveLength(1202)
    expect(await readAll(`file:${restored}`)).toEqual(expected)
  })

  it("loads the connection URL from the stage env files and writes --output", async () => {
    const project = await createProject({ default: { connection: { url: createRuntimeEnvConfigValue(["EXPORT_DATABASE_URL"]) } } })
    await seedDatabase(join(project.rootDir, "data/staging.db"))
    await writeFile(join(project.rootDir, ".env.staging"), "EXPORT_DATABASE_URL=file:data/staging.db\n")

    const result = await project.run(["--stage", "staging", "--output", "backups/staging.sql"])
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "[vitehub] Database \"default\" (local SQLite data/staging.db): exported to backups/staging.sql.\n" })
    await expect(readFile(join(project.rootDir, "backups/staging.sql"), "utf8")).resolves.toContain("CREATE TABLE tags")

    const again = await project.run(["--stage", "staging", "--output", "backups/staging.sql"])
    expect(again.exitCode).toBe(1)
    expect(again.stderr).toContain("DATABASE_EXPORT_FAILED")
    expect(again.stderr).toContain("The output file exists")
  })

  it("preserves an output file created while the export is running", async () => {
    const project = await createProject({ default: { connection: { url: "postgres://db.example.com/app" }, dialect: "postgresql" } })
    const output = join(project.rootDir, "backup.sql")
    const spawn = vi.fn(async (_command: string, args: string[]) => {
      await writeFile(args[args.indexOf("--file") + 1]!, "new dump")
      await writeFile(output, "existing backup")
      return { exitCode: 0 }
    })
    const result = await project.run(["--remote", "--output", "backup.sql"], { spawn })
    expect(result).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("The output file exists") })
    await expect(readFile(output, "utf8")).resolves.toBe("existing backup")
    await expect(readdir(project.rootDir)).resolves.toEqual(["backup.sql"])
  })

  it("keeps concurrent exporters' partial files separate and publishes only one dump", async () => {
    const project = await createProject({ default: { connection: { url: "postgres://db.example.com/app" }, dialect: "postgresql" } })
    const firstStarted = deferred()
    const firstCanFinish = deferred()
    let firstPartial: string | undefined
    const first = project.run(["--remote", "--output", "backup.sql"], { spawn: async (_command: string, args: string[]) => {
      firstPartial = args[args.indexOf("--file") + 1]!
      await writeFile(firstPartial, "first dump")
      firstStarted.resolve()
      await firstCanFinish.promise
      return { exitCode: 0 }
    } })
    await firstStarted.promise
    try {
      const second = await project.run(["--remote", "--output", "backup.sql"], { spawn: async (_command: string, args: string[]) => {
        const partial = args[args.indexOf("--file") + 1]!
        expect(partial).not.toBe(firstPartial)
        await writeFile(partial, "second dump")
        return { exitCode: 0 }
      } })
      expect(second).toMatchObject({ exitCode: 0, stderr: "" })
      await expect(readFile(firstPartial!, "utf8")).resolves.toBe("first dump")
      await expect(readFile(join(project.rootDir, "backup.sql"), "utf8")).resolves.toBe("second dump")
    }
    finally {
      firstCanFinish.resolve()
      await first
    }
    await expect(first).resolves.toMatchObject({ exitCode: 1, stderr: expect.stringContaining("The output file exists") })
    await expect(readFile(join(project.rootDir, "backup.sql"), "utf8")).resolves.toBe("second dump")
    await expect(readdir(project.rootDir)).resolves.toEqual(["backup.sql"])
  })

  it("asks for --remote before it reads a remote database, and refuses --remote for a local file", async () => {
    const remote = await createProject({ default: { connection: { authToken: "libsql-secret", url: "libsql://user:pass@db.example.com" } } })
    const result = await remote.run()
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain("It uses libSQL libsql://db.example.com. Add `--remote`")
    expect(result.stderr).not.toMatch(/secret|pass@/)

    const local = await createProject({ default: {} })
    const refused = await local.run(["--remote"])
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain("which is not remote")

    const missing = await local.run()
    expect(missing.stderr).toContain("The local SQLite file does not exist")
    expect(existsSync(join(local.rootDir, ".vitehub/data/database/sqlite.db"))).toBe(false)
  })

  it("selects one database with --database and requires it for --output with several databases", async () => {
    const project = await createProject({ analytics: {}, default: {} })
    await seedDatabase(join(project.rootDir, ".vitehub/data/database/analytics.sqlite.db"))
    await expect(project.run(["--output", "x.sql"])).resolves.toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Add --database <name>") })
    await expect(project.run(["--database", "missing"])).resolves.toMatchObject({ exitCode: 1, stderr: expect.stringContaining("DATABASE_NOT_FOUND") })
    await expect(project.run(["--database", "analytics", "--output", "x.sql"])).resolves.toMatchObject({ exitCode: 0, stderr: "" })
    await expect(project.run(["--bogus"])).resolves.toMatchObject({ exitCode: 1, stderr: "[vitehub] Unknown option: --bogus\n" })
  })

  it("exports remote D1 with the Cloudflare export API and finds the database by name", async () => {
    const project = await createProject({ default: { cloudflare: { binding: "DB", databaseName: "app-db", migrationsDir: "migrations" } } })
    const calls: Array<{ auth?: string, body?: unknown, url: string }> = []
    let polls = 0
    const request = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input)
      calls.push({ auth: (init?.headers as Record<string, string> | undefined)?.Authorization, body: init?.body ? JSON.parse(String(init.body)) : undefined, url })
      if (url.endsWith("/d1/database?name=app-db")) return Response.json({ result: [{ name: "app-db-old", uuid: "old" }, { name: "app-db", uuid: "db-uuid" }], success: true })
      if (url.endsWith("/d1/database/db-uuid/export")) {
        polls++
        return Response.json({ result: polls === 1 ? { at_bookmark: "bookmark-1", status: "active" } : { result: { signed_url: "https://r2.example.com/dump.sql?sig=signed" }, status: "complete" }, success: true })
      }
      if (url.startsWith("https://r2.example.com/")) return new Response("PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE notes (id INTEGER);\n")
      return new Response("not found", { status: 404 })
    })
    const env = { CLOUDFLARE_ACCOUNT_ID: "account-1", CLOUDFLARE_API_TOKEN: "cf-secret-token" }

    await expect(project.run([], { env, fetch: request as typeof fetch })).resolves.toMatchObject({ exitCode: 1, stderr: expect.stringContaining("The local SQLite file does not exist") })
    expect(request).not.toHaveBeenCalled()

    const result = await project.run(["--remote", "--output", "d1.sql"], { env, fetch: request as typeof fetch })
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "[vitehub] Database \"default\" (Cloudflare D1 \"app-db\"): exported to d1.sql.\n" })
    await expect(readFile(join(project.rootDir, "d1.sql"), "utf8")).resolves.toBe("PRAGMA defer_foreign_keys=TRUE;\nCREATE TABLE notes (id INTEGER);\n")
    expect(calls.map(call => call.url)).toEqual([
      "https://api.cloudflare.com/client/v4/accounts/account-1/d1/database?name=app-db",
      "https://api.cloudflare.com/client/v4/accounts/account-1/d1/database/db-uuid/export",
      "https://api.cloudflare.com/client/v4/accounts/account-1/d1/database/db-uuid/export",
      "https://r2.example.com/dump.sql?sig=signed",
    ])
    expect(calls[1]!.body).toMatchObject({ output_format: "polling" })
    expect(calls[2]!.body).toMatchObject({ current_bookmark: "bookmark-1", output_format: "polling" })
    expect(calls[1]!.auth).toBe("Bearer cf-secret-token")
    expect(calls[3]!.auth).toBeUndefined()
    expect(result.stdout).not.toMatch(/secret|sig=/)
  }, 10_000)

  it("lets a D1 download finish after the default deadline with --timeout-ms", async () => {
    const project = await createProject({ default: { cloudflare: { binding: "DB", databaseId: "db-uuid", migrationsDir: "migrations" } } })
    const env = { CLOUDFLARE_ACCOUNT_ID: "account-1", CLOUDFLARE_API_TOKEN: "token-1" }
    const signedUrl = "https://r2.example.com/dump.sql"
    const downloadStarted = deferred()
    const downloadDelay = deferred()
    const dump = "CREATE TABLE notes (id INTEGER);\n"
    const request: typeof fetch = async (input) => {
      if (String(input) !== signedUrl) {
        return Response.json({ result: { result: { signed_url: signedUrl }, status: "complete" }, success: true })
      }
      return new Response(new ReadableStream({
        async pull(controller) {
          downloadStarted.resolve()
          await downloadDelay.promise
          controller.enqueue(new TextEncoder().encode(dump))
          controller.close()
        },
      }))
    }

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    onTestFinished(() => { vi.useRealTimers() })
    const result = project.run(["--remote", "--output", "d1.sql", "--timeout-ms=1200000"], { env, fetch: request })
    await Promise.race([downloadStarted.promise, result])
    await vi.advanceTimersByTimeAsync(600_001)
    downloadDelay.resolve()
    await expect(result).resolves.toMatchObject({ exitCode: 0, stderr: "" })
    await expect(readFile(join(project.rootDir, "d1.sql"), "utf8")).resolves.toBe(dump)
  })

  it("dumps D1 with the query API when a migration creates a virtual table, which the export API refuses", async () => {
    const project = await createProject({ default: { cloudflare: { binding: "DB", databaseId: "db-uuid", migrationsDir: "migrations" } } })
    const migration = [
      "CREATE VIRTUAL TABLE `vitehub_search` USING fts5(`idx` UNINDEXED, `f0`, `f1`, tokenize = 'unicode61 remove_diacritics 2');",
      "CREATE TABLE `vitehub_search_rows` (`row` integer PRIMARY KEY AUTOINCREMENT, `idx` text NOT NULL, `id` text NOT NULL);",
      "CREATE UNIQUE INDEX `vitehub_search_rows_idx_id` ON `vitehub_search_rows` (`idx`, `id`);",
    ].join("\n")
    await mkdir(join(project.rootDir, "migrations/20261223000000_search"), { recursive: true })
    await writeFile(join(project.rootDir, "migrations/20261223000000_search/migration.sql"), migration)
    const source = openClient(`file:${join(project.rootDir, "d1.db")}`)
    await source.executeMultiple(`${migration}
      INSERT INTO vitehub_search_rows (idx, id) VALUES ('posts', '1'), ('posts', '2'), ('posts', '3');
      DELETE FROM vitehub_search_rows WHERE id = '2';
      INSERT INTO vitehub_search (rowid, idx, f0, f1) VALUES (1, 'posts', 'Block editor', 'Write long posts.'), (3, 'posts', 'Café menu', '');
      WITH RECURSIVE n(i) AS (SELECT 10 UNION ALL SELECT i + 1 FROM n WHERE i < 1209) INSERT INTO vitehub_search (rowid, idx, f0, f1) SELECT i, 'many', 'Row ' || i, '' FROM n;`)
    const urls: string[] = []
    const queries: string[] = []
    const request = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      urls.push(String(input))
      if (!String(input).endsWith("/d1/database/db-uuid/query")) return Response.json({ errors: [{ message: "Currently, export is not supported for virtual tables" }], success: false }, { status: 400 })
      const sql = String((JSON.parse(String(init!.body)) as { sql: string }).sql)
      queries.push(sql)
      const result = await source.execute(sql)
      const results = result.rows.map(row => Object.fromEntries(result.columns.map((column, index) => [column, row[index]])))
      return Response.json({ result: [{ results, success: true }], success: true })
    })

    const result = await project.run(["--remote", "--output", "d1.sql"], { env: { CLOUDFLARE_ACCOUNT_ID: "account-1", CLOUDFLARE_API_TOKEN: "token-1" }, fetch: request as typeof fetch })
    expect(result).toMatchObject({ exitCode: 0, stderr: "" })
    expect(new Set(urls)).toEqual(new Set(["https://api.cloudflare.com/client/v4/accounts/account-1/d1/database/db-uuid/query"]))
    const ftsReads = queries.filter(sql => /^SELECT .* FROM "vitehub_search"(?: |$)/.test(sql))
    expect(ftsReads).toHaveLength(3)
    for (const sql of ftsReads) expect(sql).toMatch(/ORDER BY "_rowid_" LIMIT 500$/)

    const restored = openClient(`file:${join(project.rootDir, "restored.db")}`)
    await restored.executeMultiple(`BEGIN;\n${await readFile(join(project.rootDir, "d1.sql"), "utf8")}COMMIT;`)
    const read = async (sql: string) => (await restored.execute(sql)).rows.map(row => Array.from(row))
    expect(await read("SELECT rowid, f0 FROM vitehub_search WHERE vitehub_search MATCH 'cafe*'")).toEqual([[3, "Café menu"]])
    expect(await read("SELECT rowid FROM vitehub_search WHERE vitehub_search MATCH 'block editor'")).toEqual([[1]])
    expect(await read("SELECT row, idx, id FROM vitehub_search_rows ORDER BY row")).toEqual([[1, "posts", "1"], [3, "posts", "3"]])
    expect(await read("SELECT count(*), min(rowid), max(rowid) FROM vitehub_search WHERE idx = 'many'")).toEqual([[1200, 10, 1209]])
    expect(await read("SELECT rowid FROM vitehub_search WHERE vitehub_search MATCH 'row 1209'")).toEqual([[1209]])
    await restored.execute("INSERT INTO vitehub_search_rows (idx, id) VALUES ('posts', '4')")
    expect(await read("SELECT row FROM vitehub_search_rows WHERE id = '4'")).toEqual([[4]])
  }, 30_000)

  it.each(["0", "1.5", "1e6", "2147483648"])("rejects an invalid D1 export timeout (%s)", async (timeout) => {
    const project = await createProject({})
    await expect(project.run(["--remote", "--timeout-ms", timeout])).resolves.toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining("--timeout-ms must be a whole number from 1 to 2147483647."),
    })
  })

  it("names the missing Cloudflare credentials and reports API errors without the token", async () => {
    const project = await createProject({ default: { cloudflare: { binding: "DB", databaseId: "db-uuid", migrationsDir: "migrations" } } })
    const missing = await project.run(["--remote"], { env: { CLOUDFLARE_API_TOKEN: "cf-secret-token" } })
    expect(missing.exitCode).toBe(1)
    expect(missing.stderr).toContain("needs `CLOUDFLARE_ACCOUNT_ID`.")

    const request = vi.fn(async () => Response.json({ errors: [{ message: "Authentication error" }], success: false }, { status: 403 }))
    const denied = await project.run(["--remote"], { env: { CLOUDFLARE_ACCOUNT_ID: "account-1", CLOUDFLARE_API_TOKEN: "cf-secret-token" }, fetch: request as typeof fetch })
    expect(denied.exitCode).toBe(1)
    expect(denied.stderr).toContain("The Cloudflare API returned HTTP 403: Authentication error.")
    expect(denied.stderr).not.toContain("cf-secret-token")
    await expect(readdir(join(project.rootDir, ".vitehub/exports/database"))).resolves.toEqual([])
  })

  it.each([{}, { status: "active" }, { at_bookmark: "", status: "active" }])("rejects a D1 continuation without a bookmark: %j", async (poll) => {
    const project = await createProject({ default: { cloudflare: { binding: "DB", databaseId: "db-uuid", migrationsDir: "migrations" } } })
    const request = vi.fn(async () => {
      if (request.mock.calls.length > 1) throw new Error("Malformed polling continued")
      return Response.json({ result: poll, success: true })
    })
    const result = await project.run(["--remote", "--output", "d1.sql"], { env: { CLOUDFLARE_ACCOUNT_ID: "account-1", CLOUDFLARE_API_TOKEN: "token" }, fetch: request as typeof fetch })
    expect(result).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Cloudflare D1 export returned a continuation without a bookmark") })
    expect(result.stderr).toContain("DATABASE_EXPORT_FAILED")
    expect(request).toHaveBeenCalledTimes(1)
    await expect(readdir(project.rootDir)).resolves.toEqual([])
  })

  it("stops D1 polling when the export never completes", async () => {
    const project = await createProject({ default: { cloudflare: { binding: "DB", databaseId: "db-uuid", migrationsDir: "migrations" } } })
    const request = vi.fn(async () => {
      if (request.mock.calls.length > 600) throw new Error("Polling exceeded the limit")
      return Response.json({ result: { at_bookmark: "bookmark", status: "active" }, success: true })
    })
    const result = await project.run(["--remote", "--output", "d1.sql"], { env: { CLOUDFLARE_ACCOUNT_ID: "account-1", CLOUDFLARE_API_TOKEN: "token" }, fetch: request as typeof fetch })
    expect(result).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Cloudflare D1 export did not complete after 600 polls") })
    expect(result.stderr).toContain("DATABASE_EXPORT_FAILED")
    expect(request).toHaveBeenCalledTimes(600)
    await expect(readdir(project.rootDir)).resolves.toEqual([])
  })

  it.each([false, true])("dumps D1 through an object-form cloudflare.http proxy (response limit: %s)", async (limited) => {
    const project = await createProject({ default: { cloudflare: { binding: "DB", http: { authToken: "proxy-secret", url: "https://proxy.example.com/raw" }, migrationsDir: "migrations" } } })
    const source = join(project.rootDir, "proxy.db")
    await seedDatabase(source)
    const client = createClient({ url: `file:${source}` })
    await client.executeMultiple(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1202)
      INSERT INTO tags SELECT 'tag ' || i, 1 FROM n;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1202)
      INSERT INTO search (rowid, title) SELECT 42 + i, 'searchable ' || i FROM n;
    `)
    const request = vi.fn(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const { sql } = JSON.parse(String(init!.body)) as { sql: string }
      const result = await client.execute(sql)
      const fallback = /FROM "(?:tags|search)"/.test(sql)
      if (result.rows.length > 500 && (limited || !fallback)) throw new Error("Proxy query response exceeds the row limit")
      const rows = result.rows.map(row => Array.from(result.columns, (_, index) => row[index]))
      return Response.json({ result: [{ results: { columns: [], rows }, success: true }], success: true })
    })
    const result = await project.run(["--remote", "--output", "proxy.sql"], { fetch: request as typeof fetch })
    client.close()
    if (limited) {
      expect(result).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Proxy query response exceeds the row limit") })
      expect(result.stderr).toContain("DATABASE_EXPORT_FAILED")
      await expect(readdir(project.rootDir)).resolves.toEqual(["proxy.db"])
      return
    }
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "[vitehub] Database \"default\" (D1 HTTP proxy https://proxy.example.com/raw): exported to proxy.sql.\n" })

    const restored = createClient({ url: `file:${join(project.rootDir, "restored.db")}` })
    await restored.executeMultiple(`BEGIN;\n${await readFile(join(project.rootDir, "proxy.sql"), "utf8")}COMMIT;`)
    restored.close()
    expect(await readAll(`file:${join(project.rootDir, "restored.db")}`)).toEqual(await readAll(`file:${source}`))
  })

  it("exports Postgres with pg_dump and keeps the password out of its arguments", async () => {
    const project = await createProject({ default: { connection: { url: "postgres://app:p%40ss@db.example.com:5432/app?sslmode=require" }, dialect: "postgresql" } })
    const spawn = vi.fn(async (_command: string, args: string[]) => {
      await writeFile(args[args.indexOf("--file") + 1]!, "-- PostgreSQL database dump\n")
      return { exitCode: 0 }
    })
    const result = await project.run(["--remote", "--output", "pg.sql"], { spawn })
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "[vitehub] Database \"default\" (Postgres postgres://db.example.com:5432/app): exported to pg.sql.\n" })
    const [command, args, options] = spawn.mock.calls[0] as unknown as [string, string[], { env: NodeJS.ProcessEnv }]
    expect(command).toBe("pg_dump")
    expect(args).toEqual(["--no-owner", "--no-privileges", "--file", expect.stringContaining(join(project.rootDir, ".pg.sql.partial-")), "--dbname", "postgres://app@db.example.com:5432/app?sslmode=require"])
    expect(options.env.PGPASSWORD).toBe("p@ss")
    await expect(readFile(join(project.rootDir, "pg.sql"), "utf8")).resolves.toBe("-- PostgreSQL database dump\n")

    const absent = vi.fn(async () => { throw Object.assign(new Error("spawn pg_dump ENOENT"), { code: "ENOENT" }) })
    const failed = await project.run(["--remote", "--output", "pg2.sql"], { spawn: absent })
    expect(failed.exitCode).toBe(1)
    expect(failed.stderr).toContain("ViteHub exports Postgres with `pg_dump`, which is not on PATH.")
    expect(existsSync(join(project.rootDir, "pg2.sql"))).toBe(false)
  })

  it.each([
    ["without a URL and PG* variables", {}],
    ["with `driver: \"pglite\"`", { connection: { url: "postgres://db.example.com/app" }, driver: "pglite" as const }],
  ])("names the PGlite folder and the fix for a Postgres Database on PGlite %s", async (_, database) => {
    const project = await createProject({ default: { dialect: "postgresql", ...database } })
    const spawn = vi.fn()
    for (const args of [["--output", "pg.sql"], ["--remote", "--output", "pg.sql"]]) {
      const result = await project.run(args, { spawn })
      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain("DATABASE_EXPORT_FAILED")
      expect(result.stderr).toContain("It uses PGlite .vitehub/data/database/pglite, which `vitehub database export` cannot read yet. To export a Postgres server, set `connection.url` or the PG* variables, and add `--remote`.")
    }
    expect(spawn).not.toHaveBeenCalled()
  })
})

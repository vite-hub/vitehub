import { mkdir, open, readFile, rm } from "node:fs/promises"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { describe, expect, it, onTestFinished } from "vitest"

import { exportDatabase } from "../src/internal/export.ts"
import { tempDir } from "./support/temp.ts"

import type { FileHandle } from "node:fs/promises"
import type { ResolvedDrizzleDatabaseConfig } from "../src/types.ts"

function openClient(url: string) {
  const client = createClient({ url })
  onTestFinished(() => client.close())
  return client
}

function createLocalConfig(rootDir: string, dbFile = "source.db"): ResolvedDrizzleDatabaseConfig {
  return {
    connection: { url: `file:${dbFile}` },
    dialect: "sqlite",
    generatedSchemaFile: join(rootDir, "schema.ts"),
    migrationsDir: join(rootDir, "migrations"),
    mode: "default",
    name: "default",
    orm: "drizzle",
  }
}

async function seedMultiPageDatabase(file: string, extraRows = 2500) {
  await mkdir(join(file, ".."), { recursive: true })
  const client = createClient({ url: `file:${file}` })
  try {
    await client.executeMultiple(`
      CREATE TABLE notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        body TEXT,
        score REAL,
        data BLOB
      );
      CREATE TABLE tags (
        name TEXT PRIMARY KEY,
        note_id INTEGER REFERENCES notes(id)
      ) WITHOUT ROWID;
      CREATE INDEX notes_title_idx ON notes (title);
      CREATE VIEW note_titles AS SELECT title FROM notes;
      INSERT INTO notes (title, body, score, data) VALUES
        ('it''s "quoted"', 'line\nbreak' || char(0) || 'after', 1e999, x'00ffdeadbeef'),
        ('unicode café 🚀 日本語', NULL, -1e999, NULL),
        ('empty blob', '', 0.0, x'');
      WITH RECURSIVE n(i) AS (
        SELECT 1
        UNION ALL
        SELECT i + 1 FROM n WHERE i < ${extraRows}
      )
      INSERT INTO notes (title, body, score, data)
      SELECT
        'note ' || i,
        'payload ' || i || ' with ''quotes'' and café',
        i / 4.0,
        CASE WHEN i % 25 = 0 THEN x'01020304' ELSE NULL END
      FROM n;
      WITH RECURSIVE t(i) AS (
        SELECT 1
        UNION ALL
        SELECT i + 1 FROM t WHERE i < 600
      )
      INSERT INTO tags (name, note_id) SELECT 'tag-' || i, i FROM t;
    `)
  }
  finally {
    client.close()
  }
}

async function readSnapshot(url: string) {
  const client = openClient(url)
  const read = async (sql: string) => {
    const result = await client.execute(sql)
    return result.rows.map(row => Array.from(result.columns, (_, index) => row[index]).map(value => value instanceof ArrayBuffer ? [...new Uint8Array(value)] : value))
  }
  return {
    notes: await read("SELECT id, title, hex(body), score, typeof(score), data FROM notes ORDER BY id"),
    schema: await read("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name"),
    sequence: await read("SELECT name, seq FROM sqlite_sequence"),
    tags: await read("SELECT name, note_id FROM tags ORDER BY name"),
  }
}

async function trackFileHandleWrites(rootDir: string, maxBytesPerWrite?: number) {
  const probeFile = join(rootDir, ".probe-filehandle")
  const probe = await open(probeFile, "w")
  const prototype = Object.getPrototypeOf(probe) as FileHandle
  await probe.close()
  await rm(probeFile, { force: true })

  let writeCalls = 0
  const originalWrite = prototype.write
  prototype.write = (async function (this: FileHandle, buffer: unknown, offset?: number, length?: number, position?: number | null) {
    writeCalls++
    if (maxBytesPerWrite && Buffer.isBuffer(buffer)) {
      const start = offset ?? 0
      const remaining = length ?? (buffer.byteLength - start)
      const sliceLength = Math.min(remaining, maxBytesPerWrite)
      return await (originalWrite as (this: FileHandle, b: Buffer, o: number, l: number, p?: number | null) => Promise<{ buffer: Buffer, bytesWritten: number }>).call(this, buffer, start, sliceLength, position)
    }
    return await (originalWrite as (this: FileHandle, ...args: unknown[]) => Promise<unknown>).call(this, buffer, offset, length, position)
  }) as FileHandle["write"]
  onTestFinished(() => {
    prototype.write = originalWrite
  })
  return () => writeCalls
}

describe("buffered SQLite dump export", () => {
  it("buffers multi-page local SQLite writes into chunks and preserves exact dump fidelity", async () => {
    const rootDir = await tempDir("vitehub-sqlite-export-buffered-")
    const sourceFile = join(rootDir, "source.db")
    const outputFile = join(rootDir, "dump.sql")
    await seedMultiPageDatabase(sourceFile, 2500)

    const getWriteCalls = await trackFileHandleWrites(rootDir)
    await exportDatabase(createLocalConfig(rootDir), {
      env: {},
      output: outputFile,
      projectRoot: rootDir,
      remote: false,
      spawn: async () => ({ exitCode: 0 }),
    })

    expect(getWriteCalls()).toBeGreaterThan(0)
    expect(getWriteCalls()).toBeLessThan(20)

    const dump = await readFile(outputFile, "utf8")
    expect(dump.startsWith("PRAGMA defer_foreign_keys=TRUE;\n")).toBe(true)
    expect(dump).toContain("CAST(X'6C696E650A627265616B006166746572' AS TEXT)")
    expect(dump).toContain("1e999")
    expect(dump).toContain("-1e999")
    expect(dump).toContain("X'00FFDEADBEEF'")
    expect(dump).toContain("'unicode café 🚀 日本語'")

    const restoredFile = join(rootDir, "restored.db")
    const restored = openClient(`file:${restoredFile}`)
    await restored.executeMultiple(`BEGIN;\n${dump}COMMIT;`)

    const expected = await readSnapshot(`file:${sourceFile}`)
    expect(expected.notes).toHaveLength(2503)
    expect(expected.tags).toHaveLength(600)
    expect(await readSnapshot(`file:${restoredFile}`)).toEqual(expected)
  })

  it("buffers array-row D1 proxy exports and matches local dump output byte-for-byte", async () => {
    const rootDir = await tempDir("vitehub-d1-proxy-export-buffered-")
    const sourceFile = join(rootDir, "source.db")
    const localOutput = join(rootDir, "local.sql")
    const proxyOutput = join(rootDir, "proxy.sql")
    await seedMultiPageDatabase(sourceFile, 1200)

    await exportDatabase(createLocalConfig(rootDir), {
      env: {},
      output: localOutput,
      projectRoot: rootDir,
      remote: false,
      spawn: async () => ({ exitCode: 0 }),
    })

    const source = openClient(`file:${sourceFile}`)
    const getWriteCalls = await trackFileHandleWrites(rootDir)
    const request = async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const { sql } = JSON.parse(String(init!.body)) as { sql: string }
      const result = await source.execute(sql)
      const rows = result.rows.map(row => result.columns.map((_, index) => row[index]))
      return Response.json({ result: [{ results: { columns: [], rows }, success: true }], success: true })
    }

    const proxyConfig: ResolvedDrizzleDatabaseConfig = {
      cloudflare: { binding: "DB", http: { authToken: "proxy-secret", url: "https://proxy.example.com/raw" }, migrationsDir: "migrations" },
      dialect: "sqlite",
      generatedSchemaFile: join(rootDir, "schema.ts"),
      migrationsDir: join(rootDir, "migrations"),
      mode: "default",
      name: "default",
      orm: "drizzle",
    }

    await exportDatabase(proxyConfig, {
      env: {},
      fetch: request as typeof fetch,
      output: proxyOutput,
      projectRoot: rootDir,
      remote: true,
      spawn: async () => ({ exitCode: 0 }),
    })

    expect(getWriteCalls()).toBeGreaterThan(0)
    expect(getWriteCalls()).toBeLessThan(15)
    expect(await readFile(proxyOutput, "utf8")).toBe(await readFile(localOutput, "utf8"))
  })

  it("completes short writes without truncating multi-byte UTF-8 chunks", async () => {
    const rootDir = await tempDir("vitehub-sqlite-export-short-write-")
    const sourceFile = join(rootDir, "source.db")
    const normalOutput = join(rootDir, "normal.sql")
    const shortWriteOutput = join(rootDir, "short.sql")
    await seedMultiPageDatabase(sourceFile, 1200)

    await exportDatabase(createLocalConfig(rootDir), {
      env: {},
      output: normalOutput,
      projectRoot: rootDir,
      remote: false,
      spawn: async () => ({ exitCode: 0 }),
    })

    const getWriteCalls = await trackFileHandleWrites(rootDir, 4096)
    await exportDatabase(createLocalConfig(rootDir), {
      env: {},
      output: shortWriteOutput,
      projectRoot: rootDir,
      remote: false,
      spawn: async () => ({ exitCode: 0 }),
    })

    expect(getWriteCalls()).toBeGreaterThan(10)
    expect(await readFile(shortWriteOutput)).toEqual(await readFile(normalOutput))
  })
})

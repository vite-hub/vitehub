import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { renderShippedMigrationsModule } from "../src/internal/migrate-on-start.ts"
import { migrationsFolderSignature } from "../src/internal/migrations-layout.ts"
import { readMigrations, readPendingMigration } from "../src/internal/migration-journal.ts"
import { ledgerUpgradeProblem, matchHubMigrations, matchLedger, matchRenamedRows } from "../src/internal/migration-ledger.ts"
import { batchD1Files, findDataLoss, withoutNewTableDataLoss } from "../src/internal/migration-sql.ts"
import { mayWrite } from "../src/runtime/d1-sessions.ts"
import { migratePostgres } from "../src/runtime/migrate-on-start.ts"
import { createDriverPostgresDatabase } from "../src/runtime/postgres-database.ts"
import { readPostgresEnvKey } from "../src/runtime/postgres-env.ts"
import { toSqlResult } from "../src/runtime/sqlite-proxy.ts"
import { tempDir } from "./support/temp.ts"

import type { StartD1Migrations } from "../src/runtime/migrate-on-start.ts"
import type { ResolvedDBViteConfig } from "../src/types.ts"

type D1StartFile = StartD1Migrations["files"][number]

function oracleBatchD1Files(pending: readonly D1StartFile[], checked: readonly D1StartFile[]): D1StartFile[][] {
  const lossesFrom = (start: number, end: number) => withoutNewTableDataLoss(pending.slice(start, end + 1), "sqlite").at(-1)!.dataLoss.length
  const starts = pending.map((_, end) => {
    const losses = checked[end]!.dataLoss.length
    if (lossesFrom(end, end) === losses) return end
    let start = end - 1
    while (start > 0 && lossesFrom(start, end) !== losses) start--
    return start
  })
  const batches: D1StartFile[][] = []
  let end = pending.length
  let reach = end
  for (let index = pending.length - 1; index >= 0; index--) {
    reach = Math.min(reach, starts[index]!)
    if (reach < index) continue
    batches.unshift(pending.slice(index, end))
    end = index
  }
  return batches
}

function makeD1File(index: number, statements: string[]): D1StartFile {
  const tag = `20260101${String(index).padStart(6, "0")}_m${index}`
  return {
    dataLoss: findDataLoss(statements, undefined, undefined, "sqlite"),
    name: `${String(index).padStart(4, "0")}_m${index}.sql`,
    sql: statements.join("\n"),
    statements,
    tag,
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

it("invalidates the test migration cache when a timestamped folder lacks SQL", async () => {
  const dir = await tempDir("vitehub-incomplete-")
  const fs = { existsSync, readdirSync, statSync }
  const signature = migrationsFolderSignature(dir, fs)
  mkdirSync(join(dir, "20260101000001_next"))
  expect(migrationsFolderSignature(dir, fs)).not.toBe(signature)
})

it("ships the SQL and loss checks of a flat D1 file that shares a folder tag", async () => {
  const dir = await tempDir("vitehub-mixed-")
  const tag = "20260101000000_init"
  mkdirSync(join(dir, tag))
  writeFileSync(join(dir, tag, "migration.sql"), "CREATE TABLE a(id INTEGER);")
  writeFileSync(join(dir, `${tag}.sql`), "DROP TABLE b;")
  const config = { databaseNames: ["main"], databases: { main: { cloudflare: { binding: "DB", http: true }, dialect: "sqlite", migrationsDir: dir } }, rootDir: dir } as unknown as ResolvedDBViteConfig
  for (const mode of [undefined, "status"]) {
    const source = renderShippedMigrationsModule(config, undefined, mode)
    const shipped = JSON.parse(source.slice("export default ".length))
    expect(shipped.databases.main.d1.files[1]).toMatchObject({
      dataLoss: [{ statement: "DROP TABLE b;" }],
      name: `${tag}.sql`,
      ...!mode && { sql: "DROP TABLE b;" },
      statements: ["DROP TABLE b;"],
    })
  }
})

describe("mayWrite fast path and multi-statement safety", () => {
  it.each([
    ["SELECT id, name FROM users WHERE id = ?", false],
    ["SELECT id, name FROM users WHERE id = ?;", false],
    ["SELECT id, name FROM users WHERE id = ?;   \n\t ", false],
    ["  select 1;", false],
    ["SELECT ';' as literal;", false],
    ["SELECT ';' as literal; -- trailing comment", false],
    ["-- leading comment\nSELECT 1;", false],
    ["/* block comment */ SELECT 1;", false],
    ["SELECT 1; DELETE FROM x", true],
    ["SELECT 1; DELETE FROM x;", true],
    ["SELECT 1; INSERT INTO x VALUES (1);", true],
    ["SELECT 1; UPDATE x SET v = 1;", true],
    ["SELECT ';' as literal; DELETE FROM x", true],
    ["/* comment */ DELETE FROM x;", true],
    ["INSERT INTO x VALUES (1);", true],
    ["PRAGMA user_version = 1;", true],
  ])("classifies %j as mayWrite=%s", (query, expected) => {
    expect(mayWrite(query)).toBe(expected)
  })
})

describe("lazy snapshot.json loading in readPendingMigration", () => {
  it("still reads snapshot.json for DROP TABLE rebuilds and DELETE FROM cascades, and walks past index-only migrations", async () => {
    const dir = await tempDir("vitehub-lazy-snapshot-")
    const m0 = "20260101000000_init"
    const m1 = "20260101000001_idx"
    const m2 = "20260101000002_rebuild_safe"
    const m3 = "20260101000003_rebuild_drops_col"
    const m4 = "20260101000004_delete_cascade"
    const m5 = "20260101000005_alter_drop_col"

    for (const tag of [m0, m1, m2, m3, m4, m5]) mkdirSync(join(dir, tag), { recursive: true })

    writeFileSync(join(dir, m0, "migration.sql"), "CREATE TABLE notes (id integer primary key, title text, body text);\nCREATE TABLE comments (id integer primary key, note_id integer REFERENCES notes(id) ON DELETE CASCADE);\n")
    writeFileSync(join(dir, m0, "snapshot.json"), JSON.stringify({
      ddl: [
        { entityType: "tables", name: "notes" },
        { entityType: "columns", name: "id", table: "notes" },
        { entityType: "columns", name: "title", table: "notes" },
        { entityType: "columns", name: "body", table: "notes" },
        { entityType: "tables", name: "comments" },
        { entityType: "columns", name: "id", table: "comments" },
        { entityType: "columns", name: "note_id", table: "comments" },
        { columns: ["note_id"], entityType: "fks", name: "fk_comments_notes", onDelete: "CASCADE", table: "comments", tableTo: "notes" },
      ],
    }))

    writeFileSync(join(dir, m1, "migration.sql"), "CREATE INDEX idx_notes_title ON notes(title);\n")

    writeFileSync(join(dir, m2, "migration.sql"), [
      "CREATE TABLE __new_notes (id integer primary key, title text, body text);",
      "INSERT INTO __new_notes (id, title, body) SELECT id, title, body FROM notes;",
      "DROP TABLE notes;",
      "ALTER TABLE __new_notes RENAME TO notes;",
    ].join("\n"))
    writeFileSync(join(dir, m2, "snapshot.json"), JSON.stringify({
      ddl: [
        { entityType: "tables", name: "notes" },
        { entityType: "columns", name: "id", table: "notes" },
        { entityType: "columns", name: "title", table: "notes" },
        { entityType: "columns", name: "body", table: "notes" },
      ],
    }))

    writeFileSync(join(dir, m3, "migration.sql"), [
      "CREATE TABLE __new_notes (id integer primary key, title text);",
      "INSERT INTO __new_notes (id, title) SELECT id, title FROM notes;",
      "DROP TABLE notes;",
      "ALTER TABLE __new_notes RENAME TO notes;",
    ].join("\n"))
    writeFileSync(join(dir, m3, "snapshot.json"), JSON.stringify({
      ddl: [
        { entityType: "tables", name: "notes" },
        { entityType: "columns", name: "id", table: "notes" },
        { entityType: "columns", name: "title", table: "notes" },
        { entityType: "tables", name: "comments" },
        { entityType: "columns", name: "note_id", table: "comments" },
        { columns: ["note_id"], entityType: "fks", name: "fk_comments_notes", onDelete: "CASCADE", table: "comments", tableTo: "notes" },
      ],
    }))

    writeFileSync(join(dir, m4, "migration.sql"), "DELETE FROM notes;\n")
    writeFileSync(join(dir, m4, "snapshot.json"), "{ invalid json")
    writeFileSync(join(dir, m5, "migration.sql"), "ALTER TABLE notes DROP COLUMN title;\n")

    const entries = readMigrations(dir)
    const r2 = readPendingMigration(dir, m2, entries, "sqlite")
    expect(r2.dataLoss).toHaveLength(1)
    expect(r2.dataLoss[0]!.reason).toContain('deletes the rows of "comments"."note_id" (ON DELETE CASCADE)')

    const r3 = readPendingMigration(dir, m3, entries, "sqlite")
    expect(r3.dataLoss).toHaveLength(1)
    expect(r3.dataLoss[0]!.reason).toBe('rebuilds table "notes" without column "body"')

    const r4 = readPendingMigration(dir, m4, entries, "sqlite")
    expect(r4.dataLoss).toHaveLength(1)
    expect(r4.dataLoss[0]!.reason).toContain('deletes the rows of "comments"."note_id" (ON DELETE CASCADE)')
    expect(r4.dataLoss[0]!.tables).toEqual(["notes", "comments"])

    const r5 = readPendingMigration(dir, m5, entries, "sqlite")
    expect(r5.dataLoss).toHaveLength(1)
    expect(r5.dataLoss[0]!.reason).toBe('drops column "title" from "notes"')
  })
})

describe("PG* env cache invalidation", () => {
  it("invalidates readPostgresEnvKey immediately when PG* properties mutate on the same env object", () => {
    const env: NodeJS.ProcessEnv = {}
    expect(readPostgresEnvKey(env)).toBeUndefined()
    expect(readPostgresEnvKey(env)).toBeUndefined()

    env.PGHOST = "db1.internal"
    const key1 = readPostgresEnvKey(env)
    expect(key1).toBeTruthy()
    expect(readPostgresEnvKey(env)).toBe(key1)

    env.PGPORT = "5433"
    const key2 = readPostgresEnvKey(env)
    expect(key2).toBeTruthy()
    expect(key2).not.toBe(key1)
    expect(readPostgresEnvKey(env)).toBe(key2)

    delete env.PGHOST
    delete env.PGPORT
    expect(readPostgresEnvKey(env)).toBeUndefined()
  })

  it("recreates the shared Postgres client when PGHOST changes at runtime", () => {
    vi.stubEnv("PGHOST", "host-a")
    vi.stubEnv("PGDATABASE", "db-a")
    const connects: string[] = []
    const ended: string[] = []
    const db = createDriverPostgresDatabase(
      () => {
        const host = process.env.PGHOST!
        connects.push(host)
        return {
          db: { $client: { host }, select: () => host } as never,
          end: () => { ended.push(host) },
        }
      },
      { dialect: "postgresql", name: "default", relations: {} as never, schema: {} } as never,
      { binding: "HYPERDRIVE" },
    )

    expect((db as unknown as { select: () => string }).select()).toBe("host-a")
    expect((db as unknown as { select: () => string }).select()).toBe("host-a")
    expect(connects).toEqual(["host-a"])

    vi.stubEnv("PGHOST", "host-b")
    expect((db as unknown as { select: () => string }).select()).toBe("host-b")
    expect(connects).toEqual(["host-a", "host-b"])
    expect(ended).toEqual(["host-a"])
  })
})

describe("batchD1Files parity with oracle", () => {
  it("matches the linear oracle across mixed create/drop, overlapping, and irreducible chains", () => {
    const scenarios: D1StartFile[][] = [
      [
        makeD1File(0, ["CREATE TABLE child(id INTEGER PRIMARY KEY);"]),
        makeD1File(1, ["ALTER TABLE child ADD COLUMN pid INTEGER REFERENCES parent(id) ON DELETE CASCADE;"]),
        makeD1File(2, ["CREATE TABLE parent(id INTEGER PRIMARY KEY);"]),
        makeD1File(3, ["DROP TABLE parent;"]),
      ],
      [
        makeD1File(0, ["CREATE TABLE a (id integer primary key);"]),
        makeD1File(1, ["CREATE TABLE b (id integer primary key);"]),
        makeD1File(2, ["CREATE INDEX idx_b ON b(id);"]),
      ],
      [
        makeD1File(0, ["CREATE TABLE a (id integer primary key);"]),
        makeD1File(1, ["CREATE TABLE b (id integer primary key);"]),
        makeD1File(2, ["CREATE TABLE c (id integer primary key);"]),
        makeD1File(3, ["DROP TABLE a;"]),
        makeD1File(4, ["DROP TABLE existing_table;"]),
        makeD1File(5, ["DROP TABLE b;"]),
        makeD1File(6, ["CREATE TABLE d (id integer primary key);", "DROP TABLE d;"]),
        makeD1File(7, ["CREATE TABLE e (id integer primary key);"]),
        makeD1File(8, ["INSERT INTO c (id) SELECT id FROM existing_other;"]),
        makeD1File(9, ["DROP TABLE c;"]),
        makeD1File(10, ["DROP TABLE e;"]),
      ],
      Array.from({ length: 40 }, (_, i) => {
        if (i < 8) return makeD1File(i, [`CREATE TABLE tmp_${i} (id integer primary key);`, `CREATE TABLE keep_${i} (id integer primary key);`])
        if (i === 15) return makeD1File(i, ["DROP TABLE legacy_external;"])
        if (i === 20) return makeD1File(i, ["INSERT INTO tmp_3 (id) SELECT id FROM legacy_source;"])
        if (i >= 32) return makeD1File(i, [`DROP TABLE tmp_${i - 32};`])
        return makeD1File(i, [`CREATE TABLE t_${i} (id integer primary key);`])
      }),
    ]

    for (const pending of scenarios) {
      const checked = withoutNewTableDataLoss(pending, "sqlite")
      expect(batchD1Files(pending, checked)).toEqual(oracleBatchD1Files(pending, checked))
    }
  })
})

describe("indexed ledger matchers & batched Postgres ledger flush", () => {
  it("detects overlapping backfill predicates across id, created_at, and hash in O(N)", () => {
    const rows = [
      { createdAt: 1000, hash: "same-hash", id: null, name: undefined },
      { createdAt: 2000, hash: "same-hash", id: null, name: undefined },
    ]
    const migrations = [
      { hash: "same-hash", tag: "20260101000001_a", when: 1000 },
      { hash: "same-hash", tag: "20260101000002_b", when: 2000 },
    ]
    const match = matchLedger(rows, migrations)
    expect(ledgerUpgradeProblem(match)).toBeUndefined()

    const overlap = {
      applied: new Set(["a", "b"]),
      backfill: [
        { column: "hash" as const, name: "a", row: { createdAt: 1000, hash: "dup", id: 1, name: undefined }, value: "dup" },
        { column: "id" as const, name: "b", row: { createdAt: 2000, hash: "dup", id: 2, name: undefined }, value: 2 },
      ],
      unmatched: [],
    }
    expect(ledgerUpgradeProblem(overlap)).toMatch(/overlapping backfill predicates/)
  })

  it("matches renamed rows and renumbered hub migrations accurately", () => {
    const renamed = matchRenamedRows(
      [{ createdAt: 1000, hash: "h1", id: 1, name: "old_a" }, { createdAt: 2000, hash: "h1", id: 2, name: "old_b" }],
      [{ hash: "h1", tag: "new_a", when: 1000 }, { hash: "h1", tag: "new_b", when: 2000 }],
      new Set(),
    )
    expect([...renamed.entries()]).toEqual([["new_a", "old_a"], ["new_b", "old_b"]])

    const hub = matchHubMigrations(
      new Map([["0009_add_users", ["_hub_migrations"]]]),
      [{ database: "default", name: "0001_add_users.sql", tag: "20260101000001_add_users" }],
      new Set(),
      "postgresql",
    )
    expect("problem" in hub && hub.problem).toMatch(/now 0001_add_users/)
  })

  it("batches multiple adopted Postgres ledger inserts into a single multi-row INSERT", async () => {
    const migrations = Array.from({ length: 5 }, (_, i) => ({
      dataLoss: [],
      hash: `hash_${i}`,
      name: `2026010100000${i}_m${i}`,
      statements: [`CREATE TABLE t_${i} (id int);`],
      when: 1700000000000 + i * 1000,
    }))
    const inserts: Array<{ params?: Array<number | string>, query: string }> = []
    const mockSql = {
      unsafe: async (query: string, params?: Array<number | string>) => {
        const lower = query.toLowerCase()
        if (lower.includes("pg_try_advisory_xact_lock")) return [{ locked: true }]
        if (lower.includes("has_schema_privilege")) return [{ can_create: true, can_create_schema: true, can_use: true, database: "test", found: true, role: "postgres" }]
        if (lower.includes("to_regclass")) return [{ ledger: "drizzle.__drizzle_migrations" }]
        if (lower.includes("information_schema.columns")) return [{ column_name: "name" }]
        if (lower.includes('from "drizzle"."__drizzle_migrations"')) return []
        if (lower.includes("from pg_catalog.pg_class") && lower.includes("format")) return [{ name: "public._hub_migrations" }]
        if (lower.includes("from public._hub_migrations")) return migrations.map((_, i) => ({ name: `000${i}_m${i}` }))
        if (lower.startsWith("insert into")) {
          inserts.push({ params, query })
          return []
        }
        return []
      },
    }
    const client = {
      begin: async <T>(fn: (sql: typeof mockSql) => Promise<T>) => await fn(mockSql),
      unsafe: mockSql.unsafe,
    }
    await migratePostgres([{ client, database: { migrations, name: "default" } }], { log: () => {} })
    expect(inserts).toHaveLength(1)
    expect(inserts[0]!.params).toHaveLength(15)
    expect(inserts[0]!.query).toContain("($1, $2, $3), ($4, $5, $6), ($7, $8, $9), ($10, $11, $12), ($13, $14, $15)")
  })
})

describe("toSqlResult __proto__ own-property safety", () => {
  it("preserves __proto__ as an own enumerable data property without mutating prototype", () => {
    const rows = toSqlResult(["id", "__proto__"], [[1, "safe"]], { method: "all", params: [], rowMode: "object", sql: "SELECT 1" }) as Record<string, unknown>[]
    expect(rows).toHaveLength(1)
    expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype)
    expect(Object.hasOwn(rows[0]!, "__proto__")).toBe(true)
    expect(rows[0]!["__proto__"]).toBe("safe")
  })
})

import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { drizzle } from "drizzle-orm/node-sqlite"
import { migrate } from "drizzle-orm/node-sqlite/migrator"
import { afterAll, beforeAll, expect, it } from "vitest"

import { consoleMigrationsFolder } from "./support/database.ts"

const root = mkdtempSync(resolve(tmpdir(), "console-upgrade-check-"))
const command = resolve(root, "upgrade-check.mjs")
const migrations = consoleMigrationsFolder
const sections = "20261212120000_member_app_sections"
const perUser = "20261212180000_mcp_client_per_user"
const signing = "20261111144000_sign_project_calls"
const links = "20270102082940_project_link_tables"

beforeAll(() => {
  execFileSync(process.execPath, [resolve(import.meta.dirname, "../scripts/build-upgrade-check.mjs"), command])
}, 30_000)
afterAll(() => rmSync(root, { force: true, recursive: true }))

function fixture(before?: string) {
  const data = mkdtempSync(resolve(root, "data-"))
  const folder = resolve(data, "migrations")
  cpSync(migrations, folder, { recursive: true, filter: path => !before || path.slice(migrations.length + 1) < before })
  mkdirSync(resolve(data, "database"))
  using db = new DatabaseSync(resolve(data, "database/sqlite.db"))
  migrate(drizzle({ client: db }), { migrationsFolder: folder })
  return data
}

function check(data: string, status: number, approval?: string) {
  const file = resolve(data, "database/sqlite.db")
  const snapshot = () => existsSync(file) && createHash("sha256").update(readFileSync(file)).digest("hex")
  const before = snapshot()
  const run = spawnSync(process.execPath, [command], { encoding: "utf8", env: { VITEHUB_DATA_DIR: data, VITEHUB_BUILD_COMMIT: "candidate", VITEHUB_DATABASE_ALLOW_DATA_LOSS: approval } })
  expect(run.status, run.stderr).toBe(status)
  expect(snapshot()).toBe(before)
  expect(run.stdout).not.toContain("private-value")
  const result = JSON.parse(run.stdout)
  expect(result).toMatchObject({ commit: "candidate", ok: status === 0 })
  return result
}

it("reports pending migrations and only MCP connections that need to reconnect", () => {
  const data = fixture(sections)
  using db = new DatabaseSync(resolve(data, "database/sqlite.db"))
  db.exec("PRAGMA foreign_keys=OFF; INSERT INTO console_mcp_connections VALUES ('c', 'u', 'p', 'private-value', 0, 0)")
  const report = check(data, 0)
  expect(report).toMatchObject({ destructive: [perUser, links], blocked: [], reconnect: { mcp: 1, apps: 0 } })
  expect(report.pending.slice(0, 2)).toEqual([sections, perUser])
  expect(readdirSync(resolve(data, "database"))).toEqual(["sqlite.db"])
})

it("reports app links that need to be replaced and refuses unapproved data loss", () => {
  const data = fixture(signing)
  using db = new DatabaseSync(resolve(data, "database/sqlite.db"))
  db.exec("PRAGMA foreign_keys=OFF; INSERT INTO console_projects VALUES ('p', 't', 'https://example.com', NULL, 'private-value', 'h', 'u', 0)")
  const effects = { destructive: expect.arrayContaining([signing]), reconnect: { apps: 1, mcp: 0 } }
  expect(check(data, 1)).toMatchObject({ ...effects, blocked: [signing] })
  expect(check(data, 1, `other:${signing}`)).toMatchObject({ ...effects, blocked: [signing] })
  for (const approval of [signing, `another, default:${signing}`, "1"]) {
    expect(check(data, 0, approval)).toMatchObject({ ...effects, blocked: [] })
  }
})

it("leaves a current database and its per-user connections alone", () => {
  const data = fixture()
  using db = new DatabaseSync(resolve(data, "database/sqlite.db"))
  db.exec("PRAGMA foreign_keys=OFF; INSERT INTO console_mcp_connections VALUES ('c', 'u', 'private-value', 0, 0)")
  expect(check(data, 0)).toMatchObject({ pending: [], destructive: [], blocked: [], reconnect: { mcp: 0, apps: 0 } })
})

it.each([
  "INSERT INTO __drizzle_migrations (hash, name) VALUES ('future', 'newer')",
  "UPDATE __drizzle_migrations SET hash = 'changed' WHERE id = 1",
  "DELETE FROM __drizzle_migrations WHERE id = 1",
  "DROP TABLE __drizzle_migrations",
])("rejects incompatible history after %s", (sql) => {
  const data = fixture()
  using db = new DatabaseSync(resolve(data, "database/sqlite.db"))
  db.exec(sql)
  expect(check(data, 1).error).toBeTruthy()
})

it("rejects missing and unreadable files without creating a database", () => {
  const data = mkdtempSync(resolve(root, "missing-"))
  mkdirSync(resolve(data, "database"))
  expect(check(data, 1).error).toBeTruthy()
  writeFileSync(resolve(data, "database/sqlite.db"), "invalid")
  expect(check(data, 1).error).toBeTruthy()
})

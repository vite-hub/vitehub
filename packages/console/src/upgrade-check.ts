/**
 * Read the SQLite history in a self-hosted Console volume before starting a candidate image.
 * Only an unmodified prefix of this image's migrations is safe to upgrade automatically.
 */
import { DatabaseSync } from "node:sqlite"
import { fileURLToPath } from "node:url"

import { matchLedger, toLedgerRow } from "../../database/src/internal/migration-ledger.ts"
import { withoutNewTableDataLoss } from "../../database/src/internal/migration-sql.ts"
import { sqliteMigrationsTable } from "../../database/src/internal/sqlite-ledger.ts"
import { allowsDataLoss, resolveDataLossApproval, scopeDataLossApproval } from "../../database/src/runtime/migrate-on-start.ts"
import { selfHostedDatabase } from "./self-hosted-database.ts"

import type { StartMigration } from "../../database/src/runtime/migrate-on-start.ts"

declare const __CONSOLE_MIGRATIONS__: StartMigration[]

function check(migrations: StartMigration[]) {
  const { connection, migrateOnStart } = selfHostedDatabase(process.env.VITEHUB_DATA_DIR ?? "/data")
  using db = new DatabaseSync(fileURLToPath(connection.url), { readOnly: true })
  db.exec("BEGIN")
  if (db.prepare("PRAGMA quick_check").get()?.quick_check !== "ok") return { ok: false, error: "SQLite integrity check failed." }
  const rows = db.prepare(`SELECT * FROM "${sqliteMigrationsTable}"`).all().map(toLedgerRow)
  const { applied, backfill } = matchLedger(rows, migrations.map(({ hash, name, when }) => ({ hash, tag: name, when })))
  const hashes = new Map(rows.map(row => [row.name, row.hash]))
  for (const { name, row } of backfill) hashes.set(name, row.hash)
  const prefix = migrations.slice(0, rows.length)
  if (!rows.length || rows.length !== applied.size || prefix.some(({ name, hash }) => hashes.get(name) !== hash)) {
    return { ok: false, error: "The SQLite migration history is incomplete, changed, or newer than this Console image." }
  }
  const changes = withoutNewTableDataLoss(migrations.slice(rows.length))
  const pending = changes.map(change => change.name)
  const destructive = changes.filter(change => change.dataLoss.length).map(change => change.name)
  const approval = scopeDataLossApproval(resolveDataLossApproval(migrateOnStart.allowDataLoss), [["default", { migrations }]])
  const blocked = destructive.filter(name => !allowsDataLoss(approval, "default", name))
  const reconnect = {
    apps: destructive.includes("20261111144000_sign_project_calls") ? db.prepare("SELECT count(*) AS total FROM console_projects").get()!.total : 0,
    mcp: destructive.includes("20261212180000_mcp_client_per_user") ? db.prepare("SELECT count(*) AS total FROM console_mcp_connections").get()!.total : 0,
  }
  return { ok: !blocked.length, pending, destructive, blocked, reconnect }
}

const commit = process.env.VITEHUB_BUILD_COMMIT
try {
  const result = check(__CONSOLE_MIGRATIONS__)
  console.log(JSON.stringify({ commit, ...result }))
  if (!result.ok) process.exitCode = 1
}
catch (error) {
  console.log(JSON.stringify({ commit, ok: false, error: error instanceof Error ? error.message : String(error) }))
  process.exitCode = 1
}

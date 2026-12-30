import { join } from "pathe"

import type * as fs from "node:fs"

/**
 * The layout of a migrations folder that Drizzle Kit 1.0 cannot read, which `vitehub database up` converts:
 * - `journal`: the `meta/_journal.json` of Drizzle Kit 0.x, beside flat `.sql` files.
 * - `flat`: only flat `.sql` files, such as the ones that `wrangler d1 migrations create` writes. Drizzle Kit 1.0 skips
 *   them, so a local database would start without tables.
 * A folder with migration folders and some flat files is not old: Wrangler applies both.
 */
export type OldMigrationsLayout = "journal" | "flat"

export function readOldMigrationsLayout(migrationsDir: string, { existsSync, readdirSync }: Pick<typeof fs, "existsSync" | "readdirSync">): OldMigrationsLayout | undefined {
  if (!existsSync(migrationsDir)) return
  if (existsSync(join(migrationsDir, "meta", "_journal.json"))) return "journal"
  const entries = readdirSync(migrationsDir, { withFileTypes: true })
  const flat = entries.some(entry => entry.isFile() && entry.name.endsWith(".sql"))
  const folders = entries.some(entry => entry.isDirectory() && existsSync(join(migrationsDir, entry.name, "migration.sql")))
  return flat && !folders ? "flat" : undefined
}

/** Builds a lightweight stat signature for a migrations folder so test DBs can cache parsed SQL safely. */
export function migrationsFolderSignature(
  migrationsDir: string,
  { existsSync, readdirSync, statSync }: Pick<typeof fs, "existsSync" | "readdirSync" | "statSync">,
): string {
  if (!existsSync(migrationsDir)) return ""
  const entries = readdirSync(migrationsDir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  const parts: string[] = []
  const appendStat = (label: string, file: string) => {
    try {
      const stats = statSync(file, { bigint: true })
      parts.push(`${label}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`)
    }
    catch {
      parts.push(`${label}:missing`)
    }
  }
  const journal = join(migrationsDir, "meta", "_journal.json")
  if (existsSync(journal)) appendStat("journal", journal)
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const sqlFile = join(migrationsDir, entry.name, "migration.sql")
      if (/^\d{14}_/.test(entry.name) || existsSync(sqlFile)) appendStat(`d/${entry.name}`, sqlFile)
    }
    else if (entry.isFile() && entry.name.endsWith(".sql")) {
      appendStat(`f/${entry.name}`, join(migrationsDir, entry.name))
    }
  }
  return parts.join("|")
}

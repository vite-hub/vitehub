import { resolve } from "node:path"

import { bundleEsmEntry } from "@vite-hub/internal/build/rolldown"

import { readStartMigrations } from "../../database/src/internal/migrate-on-start.ts"

const migrations = readStartMigrations(resolve(import.meta.dirname, "../server/databases/default/migrations"), "sqlite")
if (!migrations.length) throw new Error("Missing Console migrations")

await bundleEsmEntry(resolve(import.meta.dirname, "../src/upgrade-check.ts"), process.argv[2] ?? "upgrade-check.mjs", {
  define: { __CONSOLE_MIGRATIONS__: JSON.stringify(migrations) },
  platform: "node",
})

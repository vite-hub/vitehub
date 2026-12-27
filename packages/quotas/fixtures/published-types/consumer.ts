import { sql } from "drizzle-orm"
import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { defineQuotas, quotas, type QuotaHold, type QuotaState, type QuotaStatement } from "@vite-hub/quotas"
import { quotasTableNames } from "@vite-hub/quotas/database"
import { quotasOperations } from "@vite-hub/quotas/operations"
import { findQuotasFile, hubQuotas, quotasConsoleSection } from "@vite-hub/quotas/vite"

import type { Result } from "@vite-hub/runtime"
import type { LibSQLDatabase } from "drizzle-orm/libsql"

declare module "@vite-hub/quotas" {
  interface QuotasRegister {
    dialect: "sqlite"
    definition: typeof definition
  }
}

const reports = sqliteTable("reports", { id: text("id").primaryKey() })

export const definition = defineQuotas({
  meters: { runs: { per: "day" }, bytes: { current: (subject: string) => sql`SELECT ${subject}` } },
  plans: { free: { runs: 2, bytes: 100 }, pro: { runs: null, bytes: null } },
  plan: () => "free",
})

// @ts-expect-error A plan needs a limit for each meter.
defineQuotas({ meters: { runs: { per: "day" } }, plans: { free: {} }, plan: () => "free" })

export async function run(db: LibSQLDatabase): Promise<QuotaState | undefined> {
  const reserved: Result<QuotaHold> = await quotas.reserve("user-1", { runs: 1 }, { key: "report" })
  const [error, hold] = reserved
  if (error) return undefined
  await using _ = hold
  const statements: QuotaStatement[] = hold.statements({ when: sql`1 = 1` })
  await db.batch([db.insert(reports).values({ id: "1" }), ...statements])
  const [commitError] = await hold.commit({ runs: 1 })
  if (commitError) return undefined
  // @ts-expect-error No meter is named `run`.
  await quotas.reserve("user-1", { run: 1 })
  // @ts-expect-error `record()` counts only `per` meters.
  await quotas.record("user-1", { bytes: 1 })
  // @ts-expect-error `reset()` takes only `per` meters.
  await quotas.reset("user-1", "bytes")
  await quotas.record("user-1", { runs: 1 })
  await quotas.reset("user-1", "runs")
  const [, state] = await quotas.read("user-1")
  return state
}

export const tables: string[] = [quotasTableNames.quotaUsage, quotasTableNames.quotaHolds]
export const operations = quotasOperations
export const vite = [findQuotasFile, hubQuotas, quotasConsoleSection] as const

import { sql } from "drizzle-orm"
import { createQuotas, defineQuotas, quotaHoldTtlMs, quotas, type QuotaHold, type QuotaState } from "@vite-hub/quotas"
import { quotasSchema, quotasPostgresTables, quotasTableNames } from "@vite-hub/quotas/database"
import { quotasOperations } from "@vite-hub/quotas/operations"
import { installedQuotas, installQuotas } from "@vite-hub/quotas/runtime"
import { findQuotasFile, hubQuotas, quotasConsoleSection } from "@vite-hub/quotas/vite"

export const definition = defineQuotas({
  meters: { runs: { per: "day" }, bytes: { current: (subject: string) => sql`SELECT ${subject}` } },
  plans: { free: { runs: 2, bytes: 100 }, pro: { runs: null, bytes: null } },
  plan: () => "free",
})

// @ts-expect-error A plan needs a limit for each meter.
defineQuotas({ meters: { runs: { per: "day" } }, plans: { free: {} }, plan: () => "free" })

export async function run(): Promise<QuotaState | undefined> {
  const [error, hold] = await quotas.reserve("user-1", { runs: 1 }, { key: "report" })
  if (error) return undefined
  const kept: QuotaHold = hold
  const statements: unknown[] = kept.statements({ when: sql`1 = 1` })
  void statements
  await kept.commit({ runs: 1 })
  const [, state] = await quotas.read("user-1")
  return state
}

export const ttl: number = quotaHoldTtlMs
export const engine = createQuotas
export const tables: string[] = [quotasTableNames.quotaUsage, quotasTableNames.quotaHolds, ...Object.keys(quotasSchema), quotasPostgresTables.length > 0 ? "pg" : ""]
export const operations = quotasOperations
export const runtime = [installQuotas, installedQuotas] as const
export const vite = [findQuotasFile, hubQuotas, quotasConsoleSection] as const

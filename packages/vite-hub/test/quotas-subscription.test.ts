import { createClient } from "@libsql/client"
import { generateDrizzleJson, generateMigration } from "drizzle-kit/payload/sqlite"
import { and, eq, inArray } from "drizzle-orm"
import { drizzle } from "drizzle-orm/libsql"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { createAuthSqliteSchema } from "../src/auth/schema.ts"
import { defineQuotas, quotas } from "../src/quotas.ts"
import { quotasTables } from "../src/quotas/database.ts"
import { installQuotas } from "../src/quotas/runtime.ts"

const schema = createAuthSqliteSchema({ plugins: ["stripe"] })
const paidPlans = ["team", "pro"] as const

let client: ReturnType<typeof createClient>
let db: ReturnType<typeof drizzle>

const useDatabase = () => ({ db, schema })

const definition = defineQuotas({
  meters: {
    runs: { per: "day" },
    publishes: { per: "month" },
  },
  plans: {
    free: { runs: 2, publishes: 10 },
    pro: { runs: 100, publishes: 500 },
    team: { runs: null, publishes: null },
  },
  async plan(userId) {
    const { db, schema } = useDatabase()
    const rows = await db
      .select({ plan: schema.subscription.plan })
      .from(schema.subscription)
      .where(and(
        eq(schema.subscription.referenceId, userId),
        inArray(schema.subscription.status, ["active", "trialing"]),
      ))
    const active = new Set(rows.map(row => row.plan.toLowerCase()))
    return paidPlans.find(name => active.has(name)) ?? "free"
  },
})

async function insertSubscription(row: { id: string, referenceId: string, plan: string, status: string }) {
  await db.insert(schema.subscription).values(row)
}

describe("Quotas plan from Better Auth Stripe subscription", () => {
  beforeAll(async () => {
    client = createClient({ url: ":memory:" })
    const authStatements = await generateMigration(
      await generateDrizzleJson({}),
      await generateDrizzleJson({ subscription: schema.subscription }),
    )
    for (const statement of authStatements) await client.execute(statement)
    await client.executeMultiple(`${quotasTables.join(";\n")};`)
    db = drizzle({ client })
    installQuotas(definition, { useDatabase })
  }, 60_000)

  beforeEach(async () => {
    await db.delete(schema.subscription)
    await client.execute("DELETE FROM vitehub_quota_usage")
    await client.execute("DELETE FROM vitehub_quota_holds")
  })

  afterAll(() => {
    client?.close()
  })

  it("gives the paid plan for an active subscription", async () => {
    await insertSubscription({ id: "sub-1", referenceId: "user-active", plan: "pro", status: "active" })
    const [error, state] = await quotas.read("user-active")
    expect(error).toBeUndefined()
    expect(state?.plan).toBe("pro")
    expect(state?.meters.runs?.limit).toBe(100)
  })

  it("gives the paid plan for a trialing subscription", async () => {
    await insertSubscription({ id: "sub-2", referenceId: "user-trial", plan: "pro", status: "trialing" })
    const [error, state] = await quotas.read("user-trial")
    expect(error).toBeUndefined()
    expect(state?.plan).toBe("pro")
    expect(state?.meters.publishes?.limit).toBe(500)
  })

  it.each(["canceled", "incomplete", "incomplete_expired", "past_due", "paused", "unpaid"])("gives free for a %s subscription", async (status) => {
    await insertSubscription({ id: `sub-${status}`, referenceId: `user-${status}`, plan: "pro", status })
    const [error, state] = await quotas.read(`user-${status}`)
    expect(error).toBeUndefined()
    expect(state?.plan).toBe("free")
    expect(state?.meters.runs?.limit).toBe(2)
  })

  it("gives free when the user has no subscription row", async () => {
    const [error, state] = await quotas.read("user-none")
    expect(error).toBeUndefined()
    expect(state?.plan).toBe("free")
    const [, first] = await quotas.reserve("user-none", { runs: 2 })
    expect(first).toBeDefined()
    await first!.commit()
    const [exceeded] = await quotas.reserve("user-none", { runs: 1 })
    expect(exceeded?.code).toBe("QUOTAS_EXCEEDED")
  })

  it("handles two rows for one user without letting canceled or lower rows win", async () => {
    await insertSubscription({ id: "sub-old", referenceId: "user-rejoined", plan: "team", status: "canceled" })
    await insertSubscription({ id: "sub-new", referenceId: "user-rejoined", plan: "pro", status: "active" })
    const [, rejoined] = await quotas.read("user-rejoined")
    expect(rejoined?.plan).toBe("pro")

    await insertSubscription({ id: "sub-pro", referenceId: "user-two-live", plan: "pro", status: "active" })
    await insertSubscription({ id: "sub-team", referenceId: "user-two-live", plan: "team", status: "trialing" })
    const [, twoLive] = await quotas.read("user-two-live")
    expect(twoLive?.plan).toBe("team")
    expect(twoLive?.meters.runs?.limit).toBeNull()
  })

  it("falls back to free for an unknown plan name and keeps a known sibling row", async () => {
    await insertSubscription({ id: "sub-unknown", referenceId: "user-unknown", plan: "enterprise", status: "active" })
    const [error, unknown] = await quotas.read("user-unknown")
    expect(error).toBeUndefined()
    expect(unknown?.plan).toBe("free")

    await insertSubscription({ id: "sub-legacy", referenceId: "user-mixed", plan: "legacy", status: "active" })
    await insertSubscription({ id: "sub-valid", referenceId: "user-mixed", plan: "Pro", status: "active" })
    const [, mixed] = await quotas.read("user-mixed")
    expect(mixed?.plan).toBe("pro")
  })
})

import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { createPaymentsStore } from "../src/database.ts"
import { definePayments, stripe } from "../src/index.ts"
import { paymentsOperations } from "../src/operations.ts"
import { installPayments } from "../src/runtime.ts"
import { completed, dialects, order, signedRequest, webhookSecret } from "./setup.ts"

import type { Payment } from "../src/types.ts"

beforeEach(() => {
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", webhookSecret)
  vi.stubEnv("STRIPE_SECRET_KEY", "")
})
afterEach(() => vi.unstubAllEnvs())

function operation(name: string) {
  const found = paymentsOperations.find(entry => entry.name === name)
  if (!found) throw new Error(`no operation ${name}`)
  return found
}

const run = (name: string, input: object) => operation(name).run(input, {} as never)
const print = (name: string, value: unknown) => operation(name).cli?.format?.(value as never) ?? ""

async function install(onPaid: () => unknown) {
  const db = await dialects.sqlite()
  const clock = { now: 1_800_000_000_000 }
  const runtime = installPayments({ definition: definePayments({ provider: stripe(), onPaid }), useDatabase: () => ({ db }), local: true, now: () => clock.now })
  vi.spyOn(console, "error").mockImplementation(() => {})
  const [, paid] = await runtime.checkout(order("paid"))
  clock.now += 1000
  await runtime.checkout(order("open"))
  clock.now += 1000
  await runtime.fetch(await signedRequest(completed(paid!.session)))
  return runtime
}

it("lists the payments with and without a status, and gets one order", async () => {
  await install(() => { throw new Error("mail server down") })
  const all = await run("payments.list", {}) as Payment[]
  expect(all.map(row => [row.order, row.status])).toEqual([["paid", "paid"], ["open", "open"]])
  expect((await run("payments.list", { status: "open" }) as Payment[]).map(row => row.order)).toEqual(["open"])
  expect(await run("payments.list", { status: "fulfilled" })).toEqual([])
  expect(await run("payments.get", { order: "paid" })).toMatchObject({ order: "paid", status: "paid", attempts: 1, lastError: "mail server down" })
  await expect(run("payments.get", { order: "missing" })).rejects.toMatchObject({ code: "PAYMENTS_NOT_FOUND" })
})

it("reads the latest payments in index order and keeps SQLite ties in insertion order", async () => {
  const db = await dialects.sqlite()
  const store = createPaymentsStore(db, "stripe")
  for (const [id, now] of [["older", 1], ["z", 2], ["a", 2], ["latest", 3]] as const) {
    await store.open({ ...order(id), user: null }, now)
  }
  expect((await store.list({ limit: 2 })).map(row => row.order)).toEqual(["latest", "z"])
  const plan = await db.all("EXPLAIN QUERY PLAN SELECT * FROM vitehub_payments ORDER BY updated_at DESC LIMIT 100")
  expect(plan).toMatchObject([{ detail: expect.stringContaining("vitehub_payments_updated") }])
})

it("can read the latest payments without a sort on Postgres", async () => {
  const db = await dialects.postgres()
  const plan = await db.execute("EXPLAIN SELECT * FROM vitehub_payments ORDER BY updated_at DESC LIMIT 1")
  expect(plan.rows).toContainEqual({ "QUERY PLAN": expect.stringContaining("Index Scan using vitehub_payments_updated") })
})

it("retries onPaid for a paid order, and refuses an open one", async () => {
  const onPaid = vi.fn().mockRejectedValueOnce(new Error("mail server down")).mockResolvedValue(undefined)
  await install(onPaid)
  const row = await run("payments.retry", { order: "paid" }) as Payment
  expect(row).toMatchObject({ order: "paid", status: "fulfilled", attempts: 2, lastError: null })
  expect(onPaid).toHaveBeenCalledTimes(2)
  expect(operation("payments.retry").report?.(row as never, { order: "paid" } as never)).toBe("Order paid is fulfilled.")
  await expect(run("payments.retry", { order: "open" })).rejects.toMatchObject({ code: "PAYMENTS_RETRY_REFUSED" })
})

it("prints the payments for the CLI", async () => {
  await install(() => { throw new Error("mail server down") })
  const rows = await run("payments.list", {}) as Payment[]
  expect(print("payments.list", rows).split("\n").map(line => line.trimEnd())).toEqual([
    expect.stringMatching(/^ORDER\s+STATUS\s+AMOUNT\s+PAID\s+UPDATED AT$/),
    expect.stringMatching(/^paid\s+paid\s+€19\.90\s+€19\.90\s+2027-01-15T08:00:02\.000Z$/),
    expect.stringMatching(/^open\s+open\s+€19\.90\s+-\s+2027-01-15T08:00:01\.000Z$/),
    "",
  ])
  expect(print("payments.list", [])).toBe("No payments.\n")
  expect(print("payments.get", await run("payments.get", { order: "paid" }))).toBe([
    "Order: paid",
    "Status: paid",
    "Amount: €19.90",
    "Paid: €19.90",
    "onPaid runs: 1",
    "Last error: mail server down",
    "",
  ].join("\n"))
})

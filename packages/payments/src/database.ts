/**
 * The table `vitehub_payments`, one row per order, and every change of state as one conditional statement. The row of
 * an order exists before the provider call. An event finds its row by the stored session id only, never by the order
 * id, because one Stripe account can serve several apps. `claim()` marks the row paid and takes it for `onPaid` in the
 * same statement, with a new token and a lease. Only the holder of the token can finish or release the claim, so a
 * process that lost its lease cannot overwrite the work of the next one. The lease ends by time: a process that stops
 * inside `onPaid` leaves the row claimed until then. `forgotten_at` marks a row whose user was deleted: no later event
 * or `onPaid` run stores an email or an error, which can quote the email, on it again. An empty last_error
 * on a forgotten row records only that onPaid failed. Public reads return null for it.
 */
import { and, desc, eq, inArray, is, isNull, lte, or, sql } from "drizzle-orm"
import { bigint, index as pgIndex, PgAsyncDatabase, pgTable, text as pgText, uniqueIndex as pgUniqueIndex } from "drizzle-orm/pg-core"
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

import { paymentsErrors } from "./errors.ts"

import type { AnyRelations } from "drizzle-orm"
import type { PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"
import type { Payment, PaymentStatus } from "./types.ts"

const statuses = ["open", "paid", "fulfilled", "failed", "refunded"] as const

/** The orders. Times are milliseconds since the epoch, amounts are in the smallest currency unit. */
export const payments = sqliteTable("vitehub_payments", {
  order: text("order_id").primaryKey(),
  status: text("status", { enum: statuses }).notNull(),
  amount: integer("amount").notNull(),
  currency: text("currency").notNull(),
  name: text("name").notNull(),
  email: text("email"),
  user: text("user_id"),
  checkoutAttempt: integer("checkout_attempt").notNull(),
  session: text("session_id"),
  sessionUrl: text("session_url"),
  sessionExpiresAt: integer("session_expires_at"),
  paymentIntent: text("payment_intent"),
  paidAmount: integer("paid_amount"),
  refundedAmount: integer("refunded_amount").notNull(),
  claimToken: text("claim_token"),
  claimedUntil: integer("claimed_until"),
  attempts: integer("attempts").notNull(),
  lastError: text("last_error"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  paidAt: integer("paid_at"),
  fulfilledAt: integer("fulfilled_at"),
  forgottenAt: integer("forgotten_at"),
}, table => [
  uniqueIndex("vitehub_payments_session").on(table.session),
  index("vitehub_payments_intent").on(table.paymentIntent),
  index("vitehub_payments_status").on(table.status, table.updatedAt),
  index("vitehub_payments_user").on(table.user),
])

/** The same table for a Postgres Database. */
export const paymentsPostgres = pgTable("vitehub_payments", {
  order: pgText("order_id").primaryKey(),
  status: pgText("status", { enum: statuses }).notNull(),
  amount: bigint("amount", { mode: "number" }).notNull(),
  currency: pgText("currency").notNull(),
  name: pgText("name").notNull(),
  email: pgText("email"),
  user: pgText("user_id"),
  checkoutAttempt: bigint("checkout_attempt", { mode: "number" }).notNull(),
  session: pgText("session_id"),
  sessionUrl: pgText("session_url"),
  sessionExpiresAt: bigint("session_expires_at", { mode: "number" }),
  paymentIntent: pgText("payment_intent"),
  paidAmount: bigint("paid_amount", { mode: "number" }),
  refundedAmount: bigint("refunded_amount", { mode: "number" }).notNull(),
  claimToken: pgText("claim_token"),
  claimedUntil: bigint("claimed_until", { mode: "number" }),
  attempts: bigint("attempts", { mode: "number" }).notNull(),
  lastError: pgText("last_error"),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  paidAt: bigint("paid_at", { mode: "number" }),
  fulfilledAt: bigint("fulfilled_at", { mode: "number" }),
  forgottenAt: bigint("forgotten_at", { mode: "number" }),
}, table => [
  pgUniqueIndex("vitehub_payments_session").on(table.session),
  pgIndex("vitehub_payments_intent").on(table.paymentIntent),
  pgIndex("vitehub_payments_status").on(table.status, table.updatedAt),
  pgIndex("vitehub_payments_user").on(table.user),
])

/** The table of Payments, for a Database contribution. */
export const paymentsSchema = { payments }

/** The table of Payments for a Postgres Database. */
export const paymentsPostgresSchema = { payments: paymentsPostgres }

export { paymentsTableNames } from "./table-names.ts"

/** A Drizzle Database of a ViteHub app: SQLite (libSQL, D1) or Postgres. */
export type PaymentsDatabase = SQLiteAsyncDatabase<"async", unknown, AnyRelations> | PgAsyncDatabase<PgQueryResultHKT, AnyRelations>

type Row = typeof payments.$inferSelect

/** How long `onPaid` holds an order. Stripe sends a failed event again after that. */
export const paymentsClaimMs = 5 * 60_000

function toPayment(row: Row): Payment {
  return {
    order: row.order,
    status: row.status,
    amount: row.amount,
    paidAmount: row.paidAmount,
    refundedAmount: row.refundedAmount,
    currency: row.currency,
    name: row.name,
    email: row.email,
    user: row.user,
    session: row.session,
    paymentIntent: row.paymentIntent,
    attempts: row.attempts,
    lastError: row.forgottenAt !== null && row.lastError === "" ? null : row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    paidAt: row.paidAt,
    fulfilledAt: row.fulfilledAt,
  }
}

/** A row and the fields that only the runtime reads. */
export interface PaymentRecord extends Payment {
  checkoutAttempt: number
  sessionUrl: string | null
  sessionExpiresAt: number | null
  claimToken: string | null
  claimedUntil: number | null
  hadFailure?: boolean
  forgottenAt: number | null
}

function toRecord(row: Row): PaymentRecord {
  return { ...toPayment(row), checkoutAttempt: row.checkoutAttempt, sessionUrl: row.sessionUrl, sessionExpiresAt: row.sessionExpiresAt, claimToken: row.claimToken, claimedUntil: row.claimedUntil, forgottenAt: row.forgottenAt }
}

export interface CheckoutPayer {
  name: string
  email: string | null
  user: string | null
}

export interface PaidFields {
  paidAmount: number
  email?: string | null
  paymentIntent?: string | null
}

/** A `charge.refunded` event. `order` is the row that the charge names in its metadata, when it names one. */
export interface RefundFields {
  paymentIntent: string
  order: { id: string, createdAt: number } | null
  refundedAmount: number
  full: boolean | undefined
}

export interface ListPaymentsOptions {
  status?: PaymentStatus
  limit?: number
}

export interface PaymentsStore {
  get: (order: string) => Promise<PaymentRecord | undefined>
  bySession: (session: string) => Promise<PaymentRecord | undefined>
  list: (options?: ListPaymentsOptions) => Promise<Payment[]>
  /** Inserts the open row unless the order has one. */
  open: (row: { order: string, amount: number, currency: string, name: string, email: string | null, user: string | null }, now: number) => Promise<void>
  /** Starts the next checkout attempt of an open row whose session expired, or of a failed row. */
  reopen: (order: string, attempt: number, now: number) => Promise<boolean>
  /** Stores the session of an attempt and the payer fields that went to Stripe with it. The first session of an attempt wins. */
  setSession: (order: string, attempt: number, session: { id: string, url: string, expiresAt: number | null }, payer: CheckoutPayer, now: number) => Promise<boolean>
  /** The session completed, and the money is on its way: keep the row open, and stop offering its URL. */
  processing: (session: string, now: number) => Promise<void>
  /** The payer paid, but ViteHub cannot fulfil the order: keep the row open with the reason, so that no new checkout charges again. */
  hold: (session: string, reason: string, now: number) => Promise<void>
  /** Marks the row of `session` paid and takes it for `onPaid`. A failed row can still get its paid event. Returns the row, or `undefined` when it is fulfilled, refunded, or claimed. */
  claim: (session: string, paid: PaidFields, token: string, now: number, claimMs?: number) => Promise<PaymentRecord | undefined>
  /** A full refund came before the paid event: store the facts of the payment, and keep the row refunded with no `onPaid`. */
  paidRefunded: (session: string, paid: PaidFields, now: number) => Promise<void>
  /** Takes a paid row for `onPaid` by order, for `payments.retry`. */
  claimOrder: (order: string, token: string, now: number, claimMs?: number) => Promise<PaymentRecord | undefined>
  finish: (order: string, token: string, now: number) => Promise<boolean>
  release: (order: string, token: string, error: string, now: number) => Promise<boolean>
  /** `expired` and `async_payment_failed`: only an open row with this session fails. */
  fail: (session: string, now: number) => Promise<boolean>
  /** Finds the row by payment intent, or by the order and creation time in the charge metadata when the refund comes before the paid event. */
  refund: (refund: RefundFields, now: number) => Promise<boolean>
  /** Clears the user, the email, and the last error, which can quote the email, of the orders of one user. The mark stops later events and runs from storing them again. The rows stay for the accounts. */
  forgetUser: (user: string, now: number) => Promise<void>
}

function isMissingTable(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    if (/no such table:?\s*[`"']?vitehub_payments|relation "vitehub_payments" does not exist/i.test(current.message)) return true
  }
  return false
}

async function guarded<T>(action: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  }
  catch (cause) {
    throw paymentsErrors.PAYMENTS_STORE_FAILED({ action: isMissingTable(cause) ? `${action}: the table vitehub_payments is missing` : action, cause })
  }
}

/** Orders in a Drizzle Database, SQLite or Postgres. Pass a function when the Database connects per request, as D1 does. */
export function createPaymentsStore(database: PaymentsDatabase | (() => PaymentsDatabase)): PaymentsStore {
  const connect = typeof database === "function" ? database : () => database
  // SAFETY: Both tables have the same columns and query builder methods, so one store serves both dialects.
  const table = () => (is(connect(), PgAsyncDatabase) ? paymentsPostgres : payments) as typeof payments
  // SAFETY: The SQLite and Postgres builders have the same select, insert, and update methods for these calls.
  const db = () => connect() as SQLiteAsyncDatabase<"async", unknown, AnyRelations>
  const one = async (where: ReturnType<typeof eq>) => {
    const rows = await db().select().from(table()).where(where).limit(1)
    return rows[0] ? toRecord(rows[0]) : undefined
  }
  const changed = (rows: readonly unknown[]) => rows.length > 0

  const paidFacts = (paid: PaidFields, now: number) => {
    const t = table()
    return {
      paidAmount: sql`coalesce(${t.paidAmount}, ${paid.paidAmount})`,
      ...paid.email ? { email: sql`case when ${t.forgottenAt} is null then coalesce(${t.email}, ${paid.email}) end` } : {},
      ...paid.paymentIntent ? { paymentIntent: sql`coalesce(${t.paymentIntent}, ${paid.paymentIntent})` } : {},
      paidAt: sql`coalesce(${t.paidAt}, ${now})`,
      sessionUrl: null,
    }
  }

  async function claimWhere(where: ReturnType<typeof and>, paid: PaidFields | undefined, token: string, now: number, claimMs: number) {
    const t = table()
    const rows = await db().update(t).set({
      status: "paid",
      ...paid ? paidFacts(paid, now) : {},
      claimToken: token,
      claimedUntil: now + claimMs,
      attempts: sql`${t.attempts} + 1`,
      lastError: sql`case when ${t.attempts} > 0 then ${t.lastError} end`,
      updatedAt: now,
    }).where(and(where, or(isNull(t.claimedUntil), lte(t.claimedUntil, now)))).returning()
    return rows[0] ? { ...toRecord(rows[0]), hadFailure: rows[0].lastError !== null } : undefined
  }

  return {
    get: order => guarded("read a payment", () => one(eq(table().order, order))),
    bySession: session => guarded("read a payment", () => one(eq(table().session, session))),
    list: ({ status, limit = 100 }: ListPaymentsOptions = {}) => guarded("list payments", async () => {
      const t = table()
      const rows = await db().select().from(t).where(status ? eq(t.status, status) : undefined).orderBy(desc(t.updatedAt)).limit(Math.min(Math.max(1, limit), 500))
      return rows.map(toPayment)
    }),
    open: (row, now) => guarded("open a payment", async () => {
      await db().insert(table()).values({ ...row, status: "open", checkoutAttempt: 1, refundedAmount: 0, attempts: 0, createdAt: now, updatedAt: now }).onConflictDoNothing()
    }),
    reopen: (order, attempt, now) => guarded("reopen a payment", async () => {
      const t = table()
      return changed(await db().update(t).set({ status: "open", checkoutAttempt: attempt + 1, session: null, sessionUrl: null, sessionExpiresAt: null, updatedAt: now })
        .where(and(eq(t.order, order), eq(t.checkoutAttempt, attempt), inArray(t.status, ["open", "failed"]))).returning({ order: t.order }))
    }),
    setSession: (order, attempt, session, payer, now) => guarded("store a checkout session", async () => {
      const t = table()
      return changed(await db().update(t).set({
        session: session.id,
        sessionUrl: session.url,
        sessionExpiresAt: session.expiresAt,
        name: payer.name,
        email: sql`case when ${t.forgottenAt} is null then ${payer.email} end`,
        user: sql`case when ${t.forgottenAt} is null then ${payer.user} end`,
        updatedAt: now,
      })
        .where(and(eq(t.order, order), eq(t.checkoutAttempt, attempt), eq(t.status, "open"), isNull(t.session))).returning({ order: t.order }))
    }),
    processing: (session, now) => guarded("mark a payment as processing", async () => {
      const t = table()
      await db().update(t).set({ sessionUrl: null, updatedAt: now }).where(and(eq(t.session, session), eq(t.status, "open")))
    }),
    hold: (session, reason, now) => guarded("hold a payment", async () => {
      const t = table()
      await db().update(t).set({ status: "open", sessionUrl: null, lastError: reason, updatedAt: now }).where(and(eq(t.session, session), inArray(t.status, ["open", "failed"])))
    }),
    claim: (session, paid, token, now, claimMs = paymentsClaimMs) => guarded("claim a payment", () => {
      const t = table()
      return claimWhere(and(eq(t.session, session), inArray(t.status, ["open", "failed", "paid"])), paid, token, now, claimMs)
    }),
    paidRefunded: (session, paid, now) => guarded("record a payment", async () => {
      const t = table()
      await db().update(t).set({ ...paidFacts(paid, now), updatedAt: now }).where(and(eq(t.session, session), eq(t.status, "refunded")))
    }),
    claimOrder: (order, token, now, claimMs = paymentsClaimMs) => guarded("claim a payment", () => {
      const t = table()
      return claimWhere(and(eq(t.order, order), eq(t.status, "paid")), undefined, token, now, claimMs)
    }),
    finish: (order, token, now) => guarded("finish a payment", async () => {
      const t = table()
      return changed(await db().update(t).set({
        status: sql`case when ${t.status} = 'paid' then 'fulfilled' else ${t.status} end`,
        fulfilledAt: sql`coalesce(${t.fulfilledAt}, ${now})`,
        claimToken: null,
        claimedUntil: null,
        lastError: null,
        updatedAt: now,
      }).where(and(eq(t.order, order), eq(t.claimToken, token))).returning({ order: t.order }))
    }),
    release: (order, token, error, now) => guarded("release a payment", async () => {
      const t = table()
      return changed(await db().update(t).set({ claimToken: null, claimedUntil: null, lastError: sql`case when ${t.forgottenAt} is null then ${error.slice(0, 2000)} else '' end`, updatedAt: now })
        .where(and(eq(t.order, order), eq(t.claimToken, token))).returning({ order: t.order }))
    }),
    fail: (session, now) => guarded("fail a payment", async () => {
      const t = table()
      return changed(await db().update(t).set({ status: "failed", sessionUrl: null, updatedAt: now }).where(and(eq(t.session, session), eq(t.status, "open"))).returning({ order: t.order }))
    }),
    refund: ({ paymentIntent, order, refundedAmount, full }, now) => guarded("record a refund", async () => {
      const t = table()
      const byIntent = eq(t.paymentIntent, paymentIntent)
      return changed(await db().update(t).set({
        paymentIntent: sql`coalesce(${t.paymentIntent}, ${paymentIntent})`,
        refundedAmount: sql`case when ${t.refundedAmount} > ${refundedAmount} then ${t.refundedAmount} else ${refundedAmount} end`,
        status: full === undefined
          ? sql`case when ${refundedAmount} >= ${t.paidAmount} then 'refunded' else ${t.status} end`
          : full ? "refunded" : sql`${t.status}`,
        updatedAt: now,
      }).where(order ? or(byIntent, and(eq(t.order, order.id), eq(t.createdAt, order.createdAt), isNull(t.paymentIntent))) : byIntent).returning({ order: t.order }))
    }),
    forgetUser: (user, now) => guarded("forget a user", async () => {
      const t = table()
      await db().update(t).set({ email: null, user: null, lastError: sql`case when ${t.lastError} is not null and ${t.attempts} > 0 then '' end`, forgottenAt: now, updatedAt: now }).where(eq(t.user, user))
    }),
  }
}


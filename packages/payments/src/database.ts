/**
 * The table `vitehub_payments`, one row per order, and every change of state as one conditional statement. The row of
 * an order exists before the provider call. `vitehub_payment_sessions` keeps every session that an order got, because a
 * payer can still pay a session that a newer one replaced. An event finds its row by a stored session id of the current
 * provider only, never by the order id, because one account at a provider can serve several apps. `claim()` marks the
 * row paid and takes it for `onPaid` in the same statement, with a new token and a lease. Only the holder of the token
 * can finish or release the claim, so a process that lost its lease cannot overwrite the work of the next one. The
 * lease ends by time: a process that stops inside `onPaid` leaves the row claimed until then. `forgotten_at` marks a
 * row whose user was deleted: no later event or `onPaid` run stores an email or an error, which can quote the email, on
 * it again. `held_reason` is about money that a person must check, and quotes no email, so nothing clears it.
 * An empty last_error on a forgotten row records only that onPaid failed. Public reads hide that marker.
 */
import { and, desc, eq, inArray, is, isNotNull, isNull, lte, or, sql } from "drizzle-orm"
import { bigint, index as pgIndex, PgAsyncDatabase, pgTable, text as pgText, uniqueIndex as pgUniqueIndex } from "drizzle-orm/pg-core"
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

import { paymentsErrors } from "./errors.ts"

import type { AnyRelations } from "drizzle-orm"
import type { PgQueryResultHKT } from "drizzle-orm/pg-core"
import type { SQLiteAsyncDatabase } from "drizzle-orm/sqlite-core"
import type { Payment, PaymentSession, PaymentStatus, RefundFields } from "./types.ts"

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
  provider: text("provider").notNull().default("stripe"),
  checkoutAttempt: integer("checkout_attempt").notNull(),
  session: text("session_id"),
  sessionUrl: text("session_url"),
  sessionQr: text("session_qr"),
  sessionExpiresAt: integer("session_expires_at"),
  paymentIntent: text("payment_intent"),
  paidAmount: integer("paid_amount"),
  refundedAmount: integer("refunded_amount").notNull(),
  claimToken: text("claim_token"),
  claimedUntil: integer("claimed_until"),
  attempts: integer("attempts").notNull(),
  lastError: text("last_error"),
  heldReason: text("held_reason"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  paidAt: integer("paid_at"),
  fulfilledAt: integer("fulfilled_at"),
  forgottenAt: integer("forgotten_at"),
}, table => [
  uniqueIndex("vitehub_payments_session").on(table.session),
  index("vitehub_payments_intent").on(table.paymentIntent),
  index("vitehub_payments_status").on(table.status, table.updatedAt),
  index("vitehub_payments_updated").on(desc(table.updatedAt)),
  index("vitehub_payments_user").on(table.user),
])

/** Every session that an order got, also the replaced ones. */
export const paymentSessions = sqliteTable("vitehub_payment_sessions", {
  session: text("session_id").primaryKey(),
  order: text("order_id").notNull(),
  createdAt: integer("created_at").notNull(),
})

/** `payments` for a Postgres Database. */
export const paymentsPostgres = pgTable("vitehub_payments", {
  order: pgText("order_id").primaryKey(),
  status: pgText("status", { enum: statuses }).notNull(),
  amount: bigint("amount", { mode: "number" }).notNull(),
  currency: pgText("currency").notNull(),
  name: pgText("name").notNull(),
  email: pgText("email"),
  user: pgText("user_id"),
  provider: pgText("provider").notNull().default("stripe"),
  checkoutAttempt: bigint("checkout_attempt", { mode: "number" }).notNull(),
  session: pgText("session_id"),
  sessionUrl: pgText("session_url"),
  sessionQr: pgText("session_qr"),
  sessionExpiresAt: bigint("session_expires_at", { mode: "number" }),
  paymentIntent: pgText("payment_intent"),
  paidAmount: bigint("paid_amount", { mode: "number" }),
  refundedAmount: bigint("refunded_amount", { mode: "number" }).notNull(),
  claimToken: pgText("claim_token"),
  claimedUntil: bigint("claimed_until", { mode: "number" }),
  attempts: bigint("attempts", { mode: "number" }).notNull(),
  lastError: pgText("last_error"),
  heldReason: pgText("held_reason"),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  paidAt: bigint("paid_at", { mode: "number" }),
  fulfilledAt: bigint("fulfilled_at", { mode: "number" }),
  forgottenAt: bigint("forgotten_at", { mode: "number" }),
}, table => [
  pgUniqueIndex("vitehub_payments_session").on(table.session),
  pgIndex("vitehub_payments_intent").on(table.paymentIntent),
  pgIndex("vitehub_payments_status").on(table.status, table.updatedAt),
  pgIndex("vitehub_payments_updated").on(table.updatedAt.desc().nullsFirst()),
  pgIndex("vitehub_payments_user").on(table.user),
])

/** `paymentSessions` for a Postgres Database. */
export const paymentSessionsPostgres = pgTable("vitehub_payment_sessions", {
  session: pgText("session_id").primaryKey(),
  order: pgText("order_id").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
})

/** The tables of Payments, for a Database contribution. */
export const paymentsSchema = { payments, paymentSessions }

/** The tables of Payments for a Postgres Database. */
export const paymentsPostgresSchema = { payments: paymentsPostgres, paymentSessions: paymentSessionsPostgres }

export { paymentsTableNames } from "./table-names.ts"

/** A Drizzle Database of a ViteHub app: SQLite (libSQL, D1) or Postgres. */
export type PaymentsDatabase = SQLiteAsyncDatabase<"async", unknown, AnyRelations> | PgAsyncDatabase<PgQueryResultHKT, AnyRelations>

type Row = typeof payments.$inferSelect

/** How long `onPaid` holds an order. An event that comes after that runs it again. */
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
    provider: row.provider,
    session: row.session,
    paymentIntent: row.paymentIntent,
    attempts: row.attempts,
    lastError: [row.heldReason, row.lastError].filter(Boolean).join(" ") || null,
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
  sessionQr: string | null
  sessionExpiresAt: number | null
  claimToken: string | null
  claimedUntil: number | null
  hadFailure?: boolean
}

function toRecord(row: Row): PaymentRecord {
  return { ...toPayment(row), checkoutAttempt: row.checkoutAttempt, sessionUrl: row.sessionUrl, sessionQr: row.sessionQr, sessionExpiresAt: row.sessionExpiresAt, claimToken: row.claimToken, claimedUntil: row.claimedUntil }
}

export interface CheckoutPayer {
  name: string
  email: string | null
  user: string | null
}

export interface PaidFields {
  refundedAmount?: number
  paidAmount: number
  email?: string | null
  paymentIntent?: string | null
}

export type { RefundFields } from "./types.ts"

export interface ListPaymentsOptions {
  status?: PaymentStatus
  limit?: number
}

export interface PaymentsStore {
  get: (order: string) => Promise<PaymentRecord | undefined>
  /** Finds the order that got this session, also when a newer session replaced it. */
  bySession: (session: string) => Promise<PaymentRecord | undefined>
  list: (options?: ListPaymentsOptions) => Promise<Payment[]>
  /** Inserts the open row unless the order has one. */
  open: (row: { order: string, amount: number, currency: string, name: string, email: string | null, user: string | null }, now: number) => Promise<void>
  /** Starts the next checkout attempt of an open row whose session expired, or of a failed row. A row that got a payment since the read offers no URL or QR code, and stays. */
  reopen: (row: PaymentRecord, now: number) => Promise<void>
  /** Stores the session of an attempt and the payer fields that went to the provider with it. The first session of an attempt wins. */
  setSession: (order: string, attempt: number, session: PaymentSession, payer: CheckoutPayer, now: number) => Promise<boolean>
  /** The session completed, and the money is on its way: keep the row open, and stop offering its URL or QR code. */
  processing: (session: string, now: number) => Promise<void>
  /** The payer paid, but ViteHub cannot fulfil the order: keep the row open with the reason, so that no new checkout charges again. */
  hold: (session: string, reason: string, now: number) => Promise<boolean>
  /** Stores a reason on an order that keeps its state, such as a second payment. */
  note: (order: string, reason: string, now: number) => Promise<void>
  /** Marks the row of `session` paid with that session, and takes it for `onPaid`. A failed row and a replaced session can still get their paid event. Returns the row, or `undefined` when it is fulfilled, refunded, claimed, or paid with another session. */
  claim: (session: string, paid: PaidFields, token: string, now: number, claimMs?: number) => Promise<PaymentRecord | undefined>
  /** A full refund came before the paid event: store the facts of the payment, and keep the row refunded with no `onPaid`. */
  paidRefunded: (session: string, paid: PaidFields, now: number) => Promise<void>
  /** Takes a paid row for `onPaid` by order, for `payments.retry`. */
  claimOrder: (order: string, token: string, now: number, claimMs?: number) => Promise<PaymentRecord | undefined>
  finish: (order: string, token: string, now: number) => Promise<boolean>
  release: (order: string, token: string, error: string, now: number) => Promise<boolean>
  /** Only an open row with this current session fails. A row that `hold` keeps for a payment stays open. */
  fail: (session: string, now: number) => Promise<boolean>
  /** Finds the row by current session, by payment intent, or by the order and creation time in the event when the row has no payment intent yet. A paid row with no payment intent and a noted second payment stays: the refund can be of either one. */
  refund: (refund: RefundFields, now: number) => Promise<boolean>
  /** Clears the user, the email, and the last error of `onPaid`, which can quote the email, of the orders of one user. The mark stops later events and runs from storing them again. The rows stay for the accounts. */
  forgetUser: (user: string, now: number) => Promise<void>
}

function isMissingTable(error: unknown): boolean {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    if (/no such (?:column|table)|has no column named|(?:column|relation) .+ does not exist/i.test(current.message)) return true
  }
  return false
}

async function guarded<T>(action: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  }
  catch (cause) {
    if (paymentsErrors.is(cause)) throw cause
    throw paymentsErrors.PAYMENTS_STORE_FAILED({ action: isMissingTable(cause) ? `${action}: the table vitehub_payments or vitehub_payment_sessions is missing or out of date` : action, cause })
  }
}

/** Orders in a Drizzle Database, SQLite or Postgres. Pass a function when the Database connects per request, as D1 does. `provider` is the id of the provider that opens the sessions: an event finds only its orders. */
export function createPaymentsStore(database: PaymentsDatabase | (() => PaymentsDatabase), provider: string): PaymentsStore {
  const connect = typeof database === "function" ? database : () => database
  // SAFETY: The tables of both dialects have the same columns and query builder methods, so one store serves both.
  const schema = () => (is(connect(), PgAsyncDatabase) ? paymentsPostgresSchema : paymentsSchema) as typeof paymentsSchema
  const table = () => schema().payments
  const sessions = () => schema().paymentSessions
  // SAFETY: The SQLite and Postgres builders have the same select, insert, and update methods for these calls.
  const db = () => connect() as SQLiteAsyncDatabase<"async", unknown, AnyRelations>
  const current = (session: string) => and(eq(table().provider, provider), eq(table().session, session))
  const ofSession = (session: string) => {
    const t = table()
    const s = sessions()
    return and(eq(t.provider, provider), or(eq(t.session, session), eq(t.order, db().select({ order: s.order }).from(s).where(eq(s.session, session)))))
  }
  const keepSession = async (order: string, session: string, now: number) => {
    const s = sessions()
    const kept = await db().insert(s).values({ order, session, createdAt: now }).onConflictDoUpdate({ target: s.session, set: { order }, setWhere: eq(s.order, order) }).returning({ order: s.order })
    if (!kept.length) throw paymentsErrors.PAYMENTS_STORE_FAILED({ action: "assign the same provider session to two orders" })
  }
  const one = async (where: ReturnType<typeof and>) => {
    const rows = await db().select().from(table()).where(where).limit(1)
    return rows[0] ? toRecord(rows[0]) : undefined
  }
  const changed = (rows: readonly unknown[]) => rows.length > 0

  const paidFacts = (session: string, paid: PaidFields, now: number) => {
    const t = table()
    const refunded = paid.refundedAmount ?? 0
    return {
      paidAmount: sql`coalesce(${t.paidAmount}, ${paid.paidAmount})`,
      ...paid.email ? { email: sql`case when ${t.forgottenAt} is null then coalesce(${t.email}, ${paid.email}) end` } : {},
      ...paid.paymentIntent ? { paymentIntent: paid.paymentIntent } : {},
      refundedAmount: sql`case when ${t.paymentIntent} <> ${paid.paymentIntent ?? null} or ${t.refundedAmount} < ${refunded} then ${refunded} else ${t.refundedAmount} end`,
      paidAt: sql`coalesce(${t.paidAt}, ${now})`,
      session,
      sessionUrl: null,
      sessionQr: null,
    }
  }

  async function claimWhere(where: ReturnType<typeof and>, facts: Partial<ReturnType<typeof paidFacts>>, token: string, now: number, claimMs: number) {
    const t = table()
    const rows = await db().update(t).set({
      status: "paid",
      ...facts,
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
    bySession: session => guarded("read a payment", () => one(ofSession(session))),
    list: ({ status, limit = 100 }: ListPaymentsOptions = {}) => guarded("list payments", async () => {
      const t = table()
      const rows = await db().select().from(t).where(status ? eq(t.status, status) : undefined).orderBy(desc(t.updatedAt)).limit(Math.min(Math.max(1, limit), 500))
      return rows.map(toPayment)
    }),
    open: (row, now) => guarded("open a payment", async () => {
      await db().insert(table()).values({ ...row, provider, status: "open", checkoutAttempt: 1, refundedAmount: 0, attempts: 0, createdAt: now, updatedAt: now }).onConflictDoNothing()
    }),
    reopen: ({ order, checkoutAttempt, session }, now) => guarded("reopen a payment", async () => {
      const t = table()
      if (session) await keepSession(order, session, now)
      await db().update(t).set({ status: "open", checkoutAttempt: checkoutAttempt + 1, session: null, sessionUrl: null, sessionQr: null, sessionExpiresAt: null, updatedAt: now })
        .where(and(eq(t.order, order), eq(t.checkoutAttempt, checkoutAttempt), or(eq(t.status, "failed"), and(eq(t.status, "open"), or(isNotNull(t.sessionUrl), isNotNull(t.sessionQr))))))
    }),
    setSession: (order, attempt, session, payer, now) => guarded("store a checkout session", async () => {
      const t = table()
      await keepSession(order, session.id, now)
      return changed(await db().update(t).set({
        provider,
        session: session.id,
        sessionUrl: session.url,
        sessionQr: session.qr,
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
      await db().update(t).set({ session, sessionUrl: null, sessionQr: null, updatedAt: now }).where(and(ofSession(session), eq(t.status, "open"), isNull(t.heldReason), or(isNull(t.session), isNotNull(t.sessionUrl), isNotNull(t.sessionQr))))
    }),
    hold: (session, reason, now) => guarded("hold a payment", async () => {
      const t = table()
      return changed(await db().update(t).set({ status: "open", session, sessionUrl: null, sessionQr: null, heldReason: reason, updatedAt: now }).where(and(ofSession(session), inArray(t.status, ["open", "failed"]))).returning({ order: t.order }))
    }),
    note: (order, reason, now) => guarded("note a payment", async () => {
      const t = table()
      await db().update(t).set({ heldReason: reason, updatedAt: now }).where(eq(t.order, order))
    }),
    claim: (session, paid, token, now, claimMs = paymentsClaimMs) => guarded("claim a payment", () => {
      const t = table()
      const samePayment = and(eq(t.session, session), paid.paymentIntent ? or(isNull(t.paymentIntent), eq(t.paymentIntent, paid.paymentIntent)) : undefined)
      return claimWhere(and(ofSession(session), or(inArray(t.status, ["open", "failed"]), and(eq(t.status, "paid"), samePayment))), paidFacts(session, paid, now), token, now, claimMs)
    }),
    paidRefunded: (session, paid, now) => guarded("record a payment", async () => {
      const t = table()
      await db().update(t).set({ ...paidFacts(session, paid, now), updatedAt: now }).where(and(ofSession(session), eq(t.status, "refunded")))
    }),
    claimOrder: (order, token, now, claimMs = paymentsClaimMs) => guarded("claim a payment", () => {
      const t = table()
      return claimWhere(and(eq(t.order, order), eq(t.status, "paid")), {}, token, now, claimMs)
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
      return changed(await db().update(t).set({ status: "failed", sessionUrl: null, sessionQr: null, updatedAt: now }).where(and(current(session), eq(t.status, "open"), isNull(t.heldReason))).returning({ order: t.order }))
    }),
    refund: ({ session, paymentIntent, order, refundedAmount, full }, now) => guarded("record a refund", async () => {
      const t = table()
      const byIntent = paymentIntent === undefined ? current(session) : eq(t.paymentIntent, paymentIntent)
      return changed(await db().update(t).set({
        paymentIntent: paymentIntent === undefined ? undefined : sql`coalesce(${t.paymentIntent}, ${paymentIntent})`,
        refundedAmount: sql`case when ${t.refundedAmount} > ${refundedAmount} then ${t.refundedAmount} else ${refundedAmount} end`,
        status: full === undefined
          ? sql`case when ${refundedAmount} >= coalesce(${t.paidAmount}, ${t.amount}) then 'refunded' else ${t.status} end`
          : full ? "refunded" : sql`${t.status}`,
        updatedAt: now,
      }).where(and(eq(t.provider, provider), order ? or(byIntent, and(eq(t.order, order.id), eq(t.createdAt, order.createdAt), isNull(t.paymentIntent), or(isNull(t.paidAt), isNull(t.heldReason)))) : byIntent)).returning({ order: t.order }))
    }),
    forgetUser: (user, now) => guarded("forget a user", async () => {
      const t = table()
      await db().update(t).set({ email: null, user: null, lastError: sql`case when ${t.lastError} is not null and ${t.attempts} > 0 then '' end`, forgottenAt: now, updatedAt: now }).where(eq(t.user, user))
    }),
  }
}


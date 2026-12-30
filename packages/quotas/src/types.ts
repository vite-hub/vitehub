import type { Result, ResultError } from "@vite-hub/runtime"
import type { SQL } from "drizzle-orm"
import type { BatchItem } from "drizzle-orm/batch"

/** A UTC window. A `per` meter starts again at the start of each window. */
export type QuotaPeriod = "hour" | "day" | "month"

/** A meter that Quotas counts. The count starts again in each `per` window. */
export interface QuotaFlowMeter {
  per: QuotaPeriod
}

/**
 * A meter whose value the app's rows hold, such as the bytes of the files of a user. `current` returns one SQL
 * expression that reads the value for the subject. Quotas adds the pending holds to it.
 */
export interface QuotaStockMeter {
  current: (subject: string) => SQL
}

export type QuotaMeter = QuotaFlowMeter | QuotaStockMeter

/** The limit of each meter in a plan. `null` is no limit. */
export type QuotaPlanLimits<TMeters extends Record<string, QuotaMeter>> = { readonly [K in keyof TMeters]: number | null }

export interface DefineQuotasOptions<TMeters extends Record<string, QuotaMeter>, TPlan extends string> {
  meters: TMeters
  plans: Record<TPlan, QuotaPlanLimits<TMeters>>
  /** The plan of a subject, such as `"pro"` for a paying user. */
  plan: (subject: string) => NoInfer<TPlan> | Promise<NoInfer<TPlan>>
}

export interface QuotasDefinition<TMeters extends Record<string, QuotaMeter> = Record<string, QuotaMeter>, TPlan extends string = string> {
  readonly "~quotas": true
  readonly meters: TMeters
  readonly plans: Record<TPlan, QuotaPlanLimits<TMeters>>
  readonly plan: (subject: string) => TPlan | Promise<TPlan>
}

type RegisteredMeters = QuotasRegister extends { definition: QuotasDefinition<infer TMeters, string> } ? TMeters : Record<string, QuotaMeter>

/** The name of a meter of `server/quotas.ts`. */
export type QuotaMeterName = keyof RegisteredMeters & string

/** The name of a `per` meter of `server/quotas.ts`. */
export type QuotaFlowMeterName = string extends QuotaMeterName ? string : { [K in QuotaMeterName]: RegisteredMeters[K] extends QuotaFlowMeter ? K : never }[QuotaMeterName]

/** An amount for each meter, such as `{ publishes: 1, bytes: 2048 }`. */
export type QuotaAmounts<TMeter extends string = QuotaMeterName> = { readonly [K in TMeter]?: number }

export interface QuotaReserveOptions {
  /**
   * Only one pending hold of the subject can have this key, such as the id of the record that the work changes. A
   * second reserve with the key fails with `QUOTAS_BUSY` until the first hold is committed, released, or expired.
   */
  key?: string
}

export interface QuotaStatementsOptions {
  /**
   * An SQL condition. When it is false, the hold statement fails and the whole batch rolls back with `QUOTAS_ABORTED`.
   * Put the statements after your own writes, so that the condition sees them.
   */
  when?: SQL
  /**
   * A transaction of the app's Database, such as the `tx` of `db.transaction(async tx => ...)`. The statements then run
   * on it, so await them in the transaction. The hold stays pending in memory, so keep `await using`: after a commit its
   * release query finds no row, and after a rollback it removes the hold.
   */
  transaction?: object
}

/**
 * The Database dialect and the definition of the app. The generated `.vitehub/quotas.d.ts` fills them, so
 * `hold.statements()` returns statements for the `db.batch([...])` of the app's Database, and meter names are checked.
 */
export interface QuotasRegister {}

/** The Drizzle dialect of the app's Database: `sqlite` (SQLite, libSQL, D1) or `pg` (Postgres). */
export type QuotasDialect = QuotasRegister extends { dialect: infer Dialect extends "pg" | "sqlite" } ? Dialect : "sqlite"

/** A statement for the app's `db.batch([...])`. */
export type QuotaStatement = BatchItem<QuotasDialect>

/**
 * Amounts that a reserve keeps for the subject until a commit or a release. A hold that nobody settles stops counting
 * after 15 minutes. A later commit still counts once while the hold row exists. A reserve of the same subject deletes
 * the holds that expired at least 24 hours ago, and a commit after that counts nothing.
 */
export interface QuotaHold extends AsyncDisposable {
  readonly id: string
  readonly subject: string
  readonly amounts: QuotaAmounts
  readonly createdAt: number
  readonly expiresAt: number
  /** The statements that count the hold and remove it, for `db.batch([...yourWrites, ...hold.statements()])`. */
  statements: (options?: QuotaStatementsOptions) => QuotaStatement[]
  /** Counts the hold alone. `actual` replaces the amounts of reserved meters, such as the real token count. */
  commit: (actual?: QuotaAmounts) => Promise<Result<void>>
  /** Removes the hold without counting it. `await using` calls it unless the hold was committed. */
  release: () => Promise<void>
}

export interface QuotaMeterState {
  used: number
  limit: number | null
  remaining: number | null
  /** The start of the next window of a `per` meter. `null` for a stock meter. */
  resetAt: Date | null
}

export interface QuotaState {
  plan: string
  meters: Record<string, QuotaMeterState>
}

export interface QuotaUsageRow {
  subject: string
  meter: string
  window: string
  used: number
}

export interface QuotasExceededData {
  meter: string
  used: number
  limit: number
  requested: number
  resetAt: Date | null
  retryAfter?: number
}

export interface Quotas {
  /** Keeps the amounts for the subject, or fails with `QUOTAS_EXCEEDED` when a meter would pass its limit. */
  reserve: (subject: string, amounts: QuotaAmounts, options?: QuotaReserveOptions) => Promise<Result<QuotaHold>>
  /** Counts work that is already done. It never refuses. Only `per` meters. */
  record: (subject: string, amounts: QuotaAmounts<QuotaFlowMeterName>) => Promise<Result<void>>
  /** The plan and the state of each meter. */
  read: (subject: string) => Promise<Result<QuotaState>>
  /** The subjects that used the most of a `per` meter in its current window. */
  list: (options?: { meter?: QuotaFlowMeterName, limit?: number }) => Promise<Result<QuotaUsageRow[]>>
  /** Sets a `per` meter of the subject to 0 for the current window. */
  reset: (subject: string, meter: QuotaFlowMeterName) => Promise<Result<void>>
  /** The `QUOTAS_ABORTED` error when a batch failed because a `when` condition was false, else `undefined`. */
  aborted: (error: unknown) => ResultError<"QUOTAS_ABORTED"> | undefined
}

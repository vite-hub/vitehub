import type { QuotaPeriod } from "./types.ts"

/** The UTC window of `time`, such as `2026-12` for a month, `2026-12-23` for a day, or `2026-12-23T10` for an hour. */
export function windowOf(period: QuotaPeriod, time: number): string {
  const iso = new Date(time).toISOString()
  return period === "month" ? iso.slice(0, 7) : period === "day" ? iso.slice(0, 10) : iso.slice(0, 13)
}

/** The start of the window after the window of `time`. */
export function windowEnd(period: QuotaPeriod, time: number): Date {
  const date = new Date(time)
  if (period === "month") return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1))
  if (period === "day") return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1))
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours() + 1))
}

/** The start of the window of `time`, in milliseconds. */
export function windowStart(period: QuotaPeriod, time: number): number {
  const date = new Date(time)
  if (period === "month") return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
  if (period === "day") return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours())
}

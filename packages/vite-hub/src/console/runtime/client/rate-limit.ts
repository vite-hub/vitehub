import { requestConsole } from "./request.ts"
import { consoleClientErrorDiagnostics } from "../../../console-client-diagnostics.ts"

/** The counter of one policy of a Rate Limit, as the Console shows it. */
export interface ConsoleRateLimitCounter {
  limit: number
  remaining: number
  /** End of the current window as an ISO 8601 timestamp. Absent when the key has no active counter. */
  resetAt?: string
  used: number
  window: string
}

/** The answer to one peek: the counters, or why there are none. */
export interface ConsoleRateLimitPeek {
  counters: ConsoleRateLimitCounter[]
  key: string
  name: string
  driver: string
  /** Why no counters exist. Set for `unused`, `unsupported`, and `unavailable`. */
  reason?: string
  scope?: string
  status: "known" | "unavailable" | "unsupported" | "unused"
}

/** The answer to one reset. `reset` means the next request starts a new window. */
export interface ConsoleRateLimitReset {
  key: string
  driver: string
  name: string
  reason?: string
  status: "reset" | "unavailable" | "unsupported"
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value instanceof Object && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function invalid(): never {
  throw consoleClientErrorDiagnostics.VITE_HUB_R0098({ message: "The Console returned an invalid Rate Limit result." })
}

function target(value: Record<string, unknown>): { driver: string, key: string, name: string } {
  const key = text(value.key)
  const name = text(value.name)
  const driver = text(value.driver)
  if (key === undefined || name === undefined || driver === undefined) return invalid()
  return { driver, key, name }
}

export function parseConsoleRateLimitPeek(value: unknown): ConsoleRateLimitPeek {
  const result = record(value)
  const status = text(result?.status)
  if (!result || (status !== "known" && status !== "unavailable" && status !== "unsupported" && status !== "unused")) return invalid()
  const counters: ConsoleRateLimitCounter[] = []
  if (status === "known") {
    if (!Array.isArray(result.counters)) return invalid()
    for (const entry of result.counters) {
      const counter = record(entry)
      const limit = finite(counter?.limit)
      const remaining = finite(counter?.remaining)
      const used = finite(counter?.used)
      const window = text(counter?.window)
      if (limit === undefined || remaining === undefined || used === undefined || window === undefined) return invalid()
      const resetAt = text(counter?.resetAt)
      counters.push({ limit, remaining, ...(resetAt === undefined ? {} : { resetAt }), used, window })
    }
  }
  const reason = text(result.reason)
  const scope = text(result.scope)
  return { counters, ...target(result), ...(reason ? { reason } : {}), ...(scope ? { scope } : {}), status }
}

export function parseConsoleRateLimitReset(value: unknown): ConsoleRateLimitReset {
  const result = record(value)
  const status = text(result?.status)
  if (!result || (status !== "reset" && status !== "unavailable" && status !== "unsupported")) return invalid()
  const reason = text(result.reason)
  return { ...target(result), ...(reason ? { reason } : {}), status }
}

/** Reads the counter of one key without consuming a token. */
export async function peekConsoleRateLimit(base: string, name: string, key: string, signal?: AbortSignal): Promise<ConsoleRateLimitPeek> {
  return parseConsoleRateLimitPeek(await requestConsole(base, { body: { action: "peek", key, name }, method: "POST", signal }))
}

/** Deletes the counter of one key, where the driver supports it. */
export async function resetConsoleRateLimit(base: string, name: string, key: string): Promise<ConsoleRateLimitReset> {
  return parseConsoleRateLimitReset(await requestConsole(base, { body: { action: "reset", key, name }, method: "POST" }))
}

/**
 * How ViteHub waits when another process has locked a local SQLite file, such as `vitehub agent invocations prune`
 * next to a running server. SQLite waits inside `BEGIN`, because libSQL cannot commit on a connection whose `BEGIN`
 * failed with `SQLITE_BUSY`. The retry covers clients that the app passes in and stops after the same time.
 */

import type { Config } from "@libsql/client"

const busyTimeoutMs = 5_000

export function withSqliteBusyTimeout(config: Config): Config {
  return /^file:/i.test(config.url) ? { timeout: busyTimeoutMs, ...config } : config
}

export function isSqliteBusy(error: unknown): boolean {
  let current = error
  while (current && typeof current === "object") {
    if ("code" in current && current.code === "SQLITE_BUSY") return true
    current = "cause" in current ? current.cause : undefined
  }
  return false
}

export async function retrySqliteBusy<T>(operation: () => Promise<T>, timeoutMs = busyTimeoutMs): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation()
    } catch (error) {
      if (!isSqliteBusy(error) || Date.now() >= deadline) throw error
      const maximumDelayMs = Math.min(100, 2 ** attempt)
      await new Promise(resolve => setTimeout(resolve, 1 + Math.floor(Math.random() * maximumDelayMs)))
    }
  }
}

import postgres from "postgres"

import { protectSupabaseTables } from "../internal/supabase-tables.ts"

const protectedUrls = new Set<string>()

async function protectTables(url: string, options: postgres.Options<{}>) {
  const client = postgres(url, { ...options, connect_timeout: 10, max: 1 })
  try {
    await client.unsafe(protectSupabaseTables)
    protectedUrls.add(url)
  }
  catch (error) {
    console.error("[vitehub] Could not turn on row level security for ViteHub's tables on Supabase. Anyone with the publishable key may read them.", error)
  }
  finally {
    await client.end({ timeout: 5 })
  }
}

/**
 * The `password` option of a Supabase client. postgres.js awaits it for each connection, so no query runs before the
 * tables are protected. It must not reject: postgres.js does not handle that. A failed run repeats on the next connection.
 */
export function supabasePassword(url: string, options: postgres.Options<{}>): () => Promise<string> {
  let running: Promise<void> | undefined
  return async () => {
    if (!protectedUrls.has(url)) await (running ??= protectTables(url, options).finally(() => running = undefined))
    return decodeURIComponent(new URL(url).password)
  }
}

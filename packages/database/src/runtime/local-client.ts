import { isWebContainer } from "@vite-hub/web-container/env"

import { deferLibsqlClient } from "./deferred-libsql-client.ts"
import { createLibsqlDrizzle } from "./libsql-drizzle.ts"
import { resolveLocalSqlitePath } from "./local-path.ts"
import { withSqliteWriteQueue, withTransactionScopes } from "./sqlite-write-queue.ts"
import { markFileBackedWasmSqliteClient } from "./wasm-sqlite-files.ts"

import type { Client, Config } from "@libsql/client"
import type { LibsqlClientFactory } from "./drizzle-adapter.ts"

function libsqlProtocol(url: string) {
  const scheme = /^([a-z][\w+.-]*):/i.exec(url)?.[1]?.toLowerCase()
  if (scheme === "http" || scheme === "https") return "http"
  if (scheme === "ws" || scheme === "wss" || scheme === "libsql") return "ws"
  return "file"
}

const localSqliteBusyTimeoutMs = 5_000

async function useWriteAheadLog(client: Client, file: string): Promise<boolean> {
  let reason = "the file keeps its journal mode"
  try {
    const { rows } = await client.execute("PRAGMA journal_mode = WAL")
    if (rows[0]?.[0] === "wal") return true
  }
  catch (error) {
    reason = error instanceof Error ? error.message : String(error)
  }
  console.warn(`[vitehub] Database could not switch ${file} to WAL mode: ${reason}`)
  return false
}

const walClients = new Set<Client>()

/** Moves the commits in the `-wal` file into the database file, so that a copy of it after a clean stop is complete. */
async function checkpointWalClients(): Promise<void> {
  for (const client of walClients) {
    if (!client.closed) await client.execute("PRAGMA wal_checkpoint(TRUNCATE)")
  }
}

async function checkpointOnShutdown(client: Client): Promise<void> {
  for (const other of walClients) if (other.closed) walClients.delete(other)
  walClients.add(client)
  const { onShutdownRelease, shutdownState } = await import("@vite-hub/runtime/internal/shutdown")
  const registered = [...shutdownState().releases].some(entry => entry.release === checkpointWalClients)
  if (!registered) onShutdownRelease("database.sqlite", checkpointWalClients)
}

/**
 * The libSQL client for a local SQLite database. It loads `@libsql/client` on the first query, so an app that reaches
 * its database through a D1 binding never loads libSQL. A StackBlitz WebContainer cannot load native libSQL or
 * `node:sqlite`, so there a local file opens with SQLite WASM, which keeps the database in memory and writes the file
 * after each committed write. It logs that once, and Database inspection shows it. A `file:` client waits up to
 * `localSqliteBusyTimeoutMs` for the lock of another process, unless `config.timeout` sets another wait. Writes and
 * transactions on a `file:` database of this process take turns in a queue for the file. A `file:` database switches to
 * WAL mode when it opens, and each write sets `synchronous = NORMAL` on the connection it runs on, because libSQL opens
 * several connections and that setting is per connection. A commit then waits for no disk flush: a process crash loses
 * nothing, and a power loss can lose the last commits but cannot corrupt the file. When the file cannot switch to WAL,
 * it keeps its journal mode and its full flush. A server that stops cleanly empties the `-wal` file before it exits.
 */
export function createLocalSqliteClient(config: Config): Client {
  const protocol = libsqlProtocol(config.url)
  const client = deferLibsqlClient(protocol, async () => {
    if (isWebContainer()) {
      const { createWasmSqliteClient, localSqliteFilePath } = await import("@vite-hub/internal/runtime/sqlite-wasm")
      if (localSqliteFilePath(config.url)) {
        markFileBackedWasmSqliteClient(client)
        // SAFETY: The SQLite WASM client implements the libSQL `Client` methods that Drizzle and ViteHub call.
        const wasm = createWasmSqliteClient({ intMode: config.intMode, url: config.url }) as unknown as Client
        return withSqliteWriteQueue(wasm, config.url)
      }
    }
    const { createClient } = await import("@libsql/client")
    if (protocol !== "file") return createClient(config)
    const sqlite = createClient({ ...config, timeout: config.timeout ?? localSqliteBusyTimeoutMs })
    const file = resolveLocalSqlitePath(config.url)
    const wal = !config.syncUrl && file !== ":memory:" && await useWriteAheadLog(sqlite, file)
    if (!wal) return withSqliteWriteQueue(sqlite, config.url)
    await checkpointOnShutdown(sqlite)
    return withSqliteWriteQueue(sqlite, config.url, async () => {
      const { rows } = await sqlite.execute("PRAGMA journal_mode")
      await sqlite.execute(rows[0]?.[0] === "wal" ? "PRAGMA synchronous = NORMAL" : "PRAGMA synchronous = FULL")
    })
  })
  return client
}

/** The libSQL factory for `createDrizzleSqliteAdapter()` on a local SQLite database. */
export const localLibsql: LibsqlClientFactory = {
  createClient: createLocalSqliteClient,
  drizzle: (client, config) => withTransactionScopes(createLibsqlDrizzle(client, config)),
}

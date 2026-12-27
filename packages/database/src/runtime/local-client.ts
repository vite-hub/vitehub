import { isWebContainer } from "@vite-hub/web-container/env"

import { databaseErrorDiagnostics } from "../error-diagnostics.ts"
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
const localSqliteWalPragmas = [
  "PRAGMA synchronous = NORMAL",
  "PRAGMA journal_size_limit = 67108864",
  "PRAGMA temp_store = MEMORY",
  "PRAGMA cache_size = -16000",
].join("; ")

function isWritableLocalSqliteFile(url: string): boolean {
  const path = resolveLocalSqlitePath(url)
  return path !== "" && path !== ":memory:" && !/[?&]mode=(?:memory|ro)(?:[&#]|$)/i.test(url)
}

async function configureLocalSqliteClient(client: Client, connections: number): Promise<void> {
  if (process.env.VITEHUB_SQLITE_JOURNAL_MODE?.toLowerCase() === "delete") {
    try {
      const result = await client.execute("PRAGMA journal_mode = DELETE")
      if (String(result.rows[0]?.journal_mode).toLowerCase() !== "delete") {
        throw databaseErrorDiagnostics.DATABASE_SQLITE_JOURNAL_MODE_FAILED()
      }
      return
    }
    catch (error) {
      client.close()
      throw error
    }
  }
  try {
    const result = await client.execute("PRAGMA journal_mode = WAL")
    if (String(result.rows[0]?.journal_mode ?? "").toLowerCase() === "wal") {
      await Promise.all(Array.from({ length: connections }, () => client.executeMultiple(localSqliteWalPragmas)))
    }
  }
  catch {
    // SQLite can refuse a journal change when another connection holds the file.
  }
}

/**
 * The libSQL client for a local SQLite database. It loads `@libsql/client` on the first query, so an app that reaches
 * its database through a D1 binding never loads libSQL. A StackBlitz WebContainer cannot load native libSQL or
 * `node:sqlite`, so there a local file opens with SQLite WASM, which keeps the database in memory and writes the file
 * after each committed write. It logs that once, and Database inspection shows it. A `file:` client waits up to
 * `localSqliteBusyTimeoutMs` for the lock of another process, unless `config.timeout` sets another wait. Writes and
 * transactions on a `file:` database of this process take turns in a queue for the file.
 * One connection can hold a transaction while a second serves reads. Concurrent setup calls borrow
 * both connections before libSQL releases either one.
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
    const local = { ...config, timeout: config.timeout ?? localSqliteBusyTimeoutMs }
    if (!isWritableLocalSqliteFile(config.url)) return withSqliteWriteQueue(createClient(local), config.url)
    const concurrency = config.syncUrl || config.concurrency === 1 ? 1 : 2
    const raw = createClient({ ...local, concurrency })
    await configureLocalSqliteClient(raw, concurrency)
    return withSqliteWriteQueue(raw, config.url)
  }, () => protocol === "file" && !isWebContainer() && isWritableLocalSqliteFile(config.url))
  return client
}

/** The libSQL factory for `createDrizzleSqliteAdapter()` on a local SQLite database. */
export const localLibsql: LibsqlClientFactory = {
  createClient: createLocalSqliteClient,
  drizzle: (client, config) => withTransactionScopes(createLibsqlDrizzle(client, config)),
}

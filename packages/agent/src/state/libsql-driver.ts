/**
 * libSQL driver wrapper for Agent State.
 * Owns local file preparation, WAL/PRAGMA setup on open, write serialization per file/client,
 * periodic WAL checkpoints, and batch/transaction execution with fallback for custom clients.
 */

import { agentDiagnostics } from "../agent-diagnostics.ts"
import { retrySqliteBusy, withSqliteBusyTimeout } from "../internal/sqlite-busy.ts"
import type { LibsqlFile } from "./libsql-file.ts"
import {
  rows,
  type LibsqlAgentStateClient,
  type LibsqlAgentStateOptions,
  type MaybePromise,
  type SqliteAgentStateDriver,
  type SqliteAgentStateExecutor,
  type SqliteAgentStateResult,
} from "./sqlite-schema.ts"

function libsqlExecute(client: Pick<LibsqlAgentStateClient, "execute">): SqliteAgentStateExecutor["execute"] {
  return async (statement, args = []) => await client.execute({ args, sql: statement })
}

const libsqlWriteTails = new Map<string | LibsqlAgentStateClient, Promise<void>>()

async function serializeLibsqlWrite<T>(key: string | LibsqlAgentStateClient | undefined, run: () => Promise<T>): Promise<T> {
  if (key === undefined) return await run()
  const previous = libsqlWriteTails.get(key)
  let release!: () => void
  const tail = new Promise<void>(resolve => { release = resolve })
  libsqlWriteTails.set(key, tail)
  await previous
  try {
    return await run()
  } finally {
    if (libsqlWriteTails.get(key) === tail) libsqlWriteTails.delete(key)
    release()
  }
}

function libsqlSharedMemoryKey(url: string | undefined): string | undefined {
  if (!url || !/^file:/i.test(url)) return
  const [path, query] = url.slice(5).split("?", 2)
  if (decodeURIComponent(path!) === ":memory:" && new URLSearchParams(query).getAll("cache").at(-1) === "shared") {
    return "file::memory:?cache=shared"
  }
}

export function createLibsqlAgentStateDriver(options: LibsqlAgentStateOptions): SqliteAgentStateDriver {
  if (!options.client && !options.url) {
    throw agentDiagnostics.AGENT_R0852({ message: "[vitehub] libSQL Agent State requires `url` or `client`." })
  }
  const ownsClient = !options.client
  let client: LibsqlAgentStateClient | undefined
  let writeKey: string | LibsqlAgentStateClient | undefined
  let synchronousNormal = false
  let stopCheckpoints: (() => Promise<void>) | undefined

  const openClient = async (file: LibsqlFile | undefined) => {
    if (options.client) return options.client
    // SAFETY: The WebAssembly SQLite client implements the same execute, batch and close methods as the libSQL client.
    if (file?.wasm) return file.wasm() as LibsqlAgentStateClient
    const { createClient } = await import("@libsql/client")
    // SAFETY: @libsql/client's Client implements execute, batch, transaction, and close compatible with LibsqlAgentStateClient.
    const opened = createClient(withSqliteBusyTimeout({ authToken: options.authToken, ...(file ? { concurrency: 1 } : {}), url: options.url! })) as LibsqlAgentStateClient
    if (file) {
      try {
        const requested = options.journalMode === "delete" ? "delete" : "wal"
        const result = await retrySqliteBusy(async () => await opened.execute(`PRAGMA journal_mode = ${requested.toUpperCase()}`), 30_000)
        const actual = rows(result)[0]?.journal_mode
        if (actual !== requested) throw agentDiagnostics.AGENT_R0947({ requested, actual: String(actual) })
        synchronousNormal = actual === "wal"
        if (synchronousNormal) await opened.execute("PRAGMA synchronous = NORMAL")
        await opened.execute("PRAGMA temp_store = MEMORY")
        await opened.execute("PRAGMA cache_size = -16000")
      } catch (error) {
        await opened.close?.()
        throw error
      }
    }
    return opened
  }

  const runTransaction = async <T>(connected: LibsqlAgentStateClient, run: (executor: SqliteAgentStateExecutor) => MaybePromise<T>): Promise<T> => {
    if (!connected.transaction) {
      throw agentDiagnostics.AGENT_R0855({ message: "[vitehub] libSQL Agent State clients must support transactions." })
    }
    const transaction = await connected.transaction("write")
    try {
      const result = await run({ execute: libsqlExecute(transaction) })
      await transaction.commit()
      return result
    } catch (error) {
      await Promise.resolve(transaction.rollback()).catch(() => undefined)
      throw error
    } finally {
      await transaction.close?.()
    }
  }

  return {
    async batch(statements, mode = "write") {
      if (!client) throw agentDiagnostics.AGENT_R0853({ message: "[vitehub] libSQL Agent State is not connected." })
      const connected = client
      return await serializeLibsqlWrite(writeKey, async () => {
        if (connected.batch) {
          return await connected.batch(statements.map(statement => ({ args: statement.args ?? [], sql: statement.sql })), mode)
        }
        if (mode === "read") {
          const results: SqliteAgentStateResult[] = []
          for (const statement of statements) results.push(await connected.execute({ args: statement.args ?? [], sql: statement.sql }))
          return results
        }
        return await runTransaction(connected, async (tx) => {
          const results: SqliteAgentStateResult[] = []
          for (const statement of statements) {
            const result = await tx.execute(statement.sql, statement.args)
            results.push(Array.isArray(result) ? { rows: result } : result ?? { rows: [] })
          }
          return results
        })
      })
    },
    async connect() {
      writeKey = options.client ?? libsqlSharedMemoryKey(options.url)
      const file = !options.client && options.url && /^file:/i.test(options.url)
        ? await (await import("./libsql-file.ts")).prepareLibsqlFile(options.url)
        : undefined
      if (file) writeKey = file.key
      client ||= await serializeLibsqlWrite(writeKey, () => openClient(file))
      if (synchronousNormal && file) stopCheckpoints ??= file.startCheckpoints()
      if (options.url === ":memory:" || /^file:/i.test(options.url || "")) writeKey ??= client
    },
    async disconnect() {
      const closing = client
      client = undefined
      const stopping = stopCheckpoints
      stopCheckpoints = undefined
      await stopping?.()
      await serializeLibsqlWrite(writeKey, async () => {
        if (ownsClient) await closing?.close?.()
      })
    },
    async execute(statement, args) {
      if (!client) throw agentDiagnostics.AGENT_R0853({ message: "[vitehub] libSQL Agent State is not connected." })
      const connected = client
      return await serializeLibsqlWrite(writeKey, async () => await libsqlExecute(connected)(statement, args))
    },
    async transaction(run) {
      if (!client) throw agentDiagnostics.AGENT_R0854({ message: "[vitehub] libSQL Agent State is not connected." })
      const connected = client
      return await serializeLibsqlWrite(writeKey, async () => await runTransaction(connected, run))
    },
  }
}

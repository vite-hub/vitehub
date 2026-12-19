/**
 * A file holds all provider sessions for a host. Migrate the previous table
 * under a write lock, then replace each claimed cursor in one transaction.
 * The JSON envelope stays opaque until a Driver consumes the record.
 */
import { existsSync } from "node:fs"
import { chmod, mkdir } from "node:fs/promises"
import { dirname } from "node:path"

export async function openProviderSessionDatabase(path: string) {
  const { DatabaseSync } = await import("node:sqlite")
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const database = new DatabaseSync(path)
  try {
    await chmod(path, 0o600)
    database.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS vitehub_provider_sessions (
        thread_id TEXT PRIMARY KEY,
        resume_cursor_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `)
    if (database.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 't3_provider_runtime_sessions'").get()) {
      database.exec(`
        INSERT INTO vitehub_provider_sessions (thread_id, resume_cursor_json, updated_at)
        SELECT thread_id, resume_cursor_json, updated_at FROM t3_provider_runtime_sessions WHERE true
        ON CONFLICT (thread_id) DO UPDATE SET
          resume_cursor_json = excluded.resume_cursor_json,
          updated_at = excluded.updated_at
        WHERE excluded.updated_at > vitehub_provider_sessions.updated_at;
        DROP TABLE t3_provider_runtime_sessions;
      `)
    }
    database.exec("COMMIT")
    const take = database.prepare("DELETE FROM vitehub_provider_sessions WHERE thread_id = ? RETURNING resume_cursor_json")
    const remove = database.prepare("DELETE FROM vitehub_provider_sessions WHERE thread_id = ?")
    const save = database.prepare("INSERT OR REPLACE INTO vitehub_provider_sessions (thread_id, resume_cursor_json, updated_at) VALUES (?, ?, ?)")
    return {
      close: () => database.close(),
      delete(key: string) { remove.run(key) },
      deleteThread(threadId: string) {
        database.prepare("DELETE FROM vitehub_provider_sessions WHERE json_valid(thread_id) AND json_extract(thread_id, '$[3]') = ?").run(threadId)
      },
      take(key: string, replacement: (cursor: unknown) => unknown) {
        database.exec("BEGIN IMMEDIATE")
        try {
          const value = take.get(key)?.resume_cursor_json
          const cursor: unknown = typeof value === "string" ? JSON.parse(value) : undefined
          const next = replacement(cursor)
          if (next !== undefined) save.run(key, JSON.stringify(next), Date.now())
          database.exec("COMMIT")
        }
        catch (error) {
          database.exec("ROLLBACK")
          throw error
        }
      },
      set(key: string, value: unknown) { save.run(key, JSON.stringify(value), Date.now()) },
    }
  }
  catch (error) {
    database.close()
    throw error
  }
}

export async function deleteStoredProviderSession(path: string, threadId: string): Promise<void> {
  if (!existsSync(path)) return
  const database = await openProviderSessionDatabase(path)
  try {
    database.deleteThread(threadId)
  }
  finally {
    database.close()
  }
}

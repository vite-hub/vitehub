import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { expect, it } from "vitest"
import { deleteStoredProviderSession } from "../src/internal/provider-session-database.ts"
import { openProviderSessionStore } from "../src/internal/provider-session-store.ts"

it("migrates saved sessions on first access, including deletion before the first run", async () => {
  const root = await mkdtemp(join(tmpdir(), "provider-sessions-"))
  const path = join(root, "store.sqlite")
  const key = (thread: string) => JSON.stringify(["unknown", "user", "caller", thread])
  const session = (thread: string) => openProviderSessionStore(path, key(thread), "claude-code")
  const database = new DatabaseSync(path)
  try {
    database.exec("CREATE TABLE t3_provider_runtime_sessions (thread_id TEXT PRIMARY KEY, resume_cursor_json TEXT NOT NULL, updated_at INTEGER NOT NULL) STRICT")
    const save = database.prepare("INSERT INTO t3_provider_runtime_sessions VALUES (?, ?, ?)")
    const value = { version: 2, providerThread: { nativeThreadRef: { nativeId: "native-id" } } }
    const ready = { __vitehubProviderSessionCursor: "ready", value, instructions: "digest", provider: "claude-code" }
    for (const [thread, cursor] of Object.entries({
      saved: ready,
      bare: value,
      removed: ready,
      invalid: { ...ready, __vitehubProviderSessionCursor: "invalidated" },
      switched: { ...ready, provider: "codex" },
    })) save.run(key(thread), JSON.stringify(cursor), Date.now())

    await deleteStoredProviderSession(path, "removed")
    expect(database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 't3_provider_runtime_sessions'").get()).toBeUndefined()
    expect(database.prepare("PRAGMA journal_mode").get()).toMatchObject({ journal_mode: "wal" })
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600)
    for (const thread of ["removed", "invalid", "switched"]) expect(await (await session(thread)).consume()).toBeUndefined()
    expect(await (await session("bare")).consume()).toEqual({ cursor: "native-id" })
    const saved = await session("saved")
    expect(await saved.consume()).toEqual({ cursor: "native-id", instructions: "digest" })
    expect(await saved.consume()).toBeUndefined()
    await saved.commit({ cursor: "updated" })
    expect(await Promise.all([saved.consume(), saved.consume()])).toEqual([{ cursor: "updated" }, undefined])
  }
  finally {
    database.close()
    await rm(root, { force: true, recursive: true })
  }
})

it("returns the session of an interrupted turn only to the retry of that turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "provider-sessions-"))
  try {
    const store = await openProviderSessionStore(join(root, "store.sqlite"), "thread", "claude-code")
    await store.commit({ cursor: "previous" })
    expect(await store.consume("41")).toEqual({ cursor: "previous" })
    expect(await store.consume("41#vitehub-retry")).toEqual({ cursor: "previous" })
    await store.begin({ cursor: "running" }, "42")
    expect(await store.consume()).toBeUndefined()
    expect(await store.consume("42#vitehub-retry")).toEqual({ cursor: "running" })
    await store.begin({ cursor: "running" }, "42")
    expect(await store.consume("43#vitehub-retry")).toBeUndefined()
    expect(await store.consume("42#vitehub-retry")).toEqual({ cursor: "running" })
    await store.begin({ cursor: "running", instructions: "digest" }, "42")
    expect(await store.consume("42#vitehub-retry")).toEqual({ cursor: "running", instructions: "digest" })
    await store.begin({ cursor: "running" }, "42")
    await store.commit({ cursor: "ready" })
    expect(await store.consume()).toEqual({ cursor: "ready" })
  }
  finally {
    await rm(root, { force: true, recursive: true })
  }
})

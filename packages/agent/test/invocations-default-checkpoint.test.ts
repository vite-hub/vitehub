import { join } from "node:path"
import { afterEach, expect, it, vi } from "vitest"
import { tempDir } from "./support/temp-dir-g.ts"

const started = vi.hoisted(() => [] as string[])
vi.mock("../src/internal/sqlite-wal-checkpointer.ts", () => ({
  startWalCheckpointer: (path: string) => {
    started.push(path)
    return async () => {}
  },
}))

const { openDefaultLibsqlJournal } = await import("../src/invocations/default-libsql.ts")
const { createLibsqlAgentInvocationStore } = await import("../src/invocations/sqlite.ts")
const { createClient } = await import("@libsql/client")

afterEach(async () => {
  started.length = 0
})

it("checkpoints the default journal file on a worker thread", async () => {
  const directory = await tempDir("vitehub-journal-checkpoint-")
  const file = join(directory, "journal.db")
  const { client, store } = await openDefaultLibsqlJournal({ file, url: `file:${file}` }, undefined)
  try {
    await store.list({})
    expect(started).toEqual([file])
  }
  finally {
    client.close()
  }
}, 30_000)

it("leaves a caller's client to its own checkpoints", async () => {
  const directory = await tempDir("vitehub-journal-checkpoint-")
  const file = join(directory, "journal.db")
  const client = createClient({ url: `file:${file}` })
  try {
    await createLibsqlAgentInvocationStore({ client }).list({})
    expect(started).toEqual([])
  }
  finally {
    client.close()
  }
}, 30_000)

import { createServer } from "node:http"

import { sqliteTable, text } from "drizzle-orm/sqlite-core"

import { createSyncStore } from "../src/client/store.ts"
import { createMemoryStorage } from "../src/client/storage.ts"
import { defineSync } from "../src/define.ts"
import { syncRoute } from "../src/protocol.ts"
import { createFakeBrowser } from "./client-harness.ts"
import { createHarness } from "./handler-harness.ts"

import type { AddressInfo } from "node:net"
import type { SyncStoreWithReset } from "../src/client/store.ts"
import type { FakeBrowser } from "./client-harness.ts"

export const notes = sqliteTable("notes", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  body: text("body").notNull(),
})

export interface Note {
  id: string
  ownerId: string
  body: string
}

export type SyncProxy = (request: { method: string, bytes: number }) => Response | undefined

export async function serveNotes() {
  const app = await createHarness({
    name: "notes",
    definition: defineSync({ table: notes, where: ({ user }) => user ? { ownerId: user.id } : false }),
    ddl: ["CREATE TABLE `notes` (`id` text PRIMARY KEY NOT NULL, `owner_id` text NOT NULL, `body` text NOT NULL)"],
  })
  const state: { offline: boolean, proxy: SyncProxy | undefined, pushes: { status: number, bytes: number, mutations: number }[] } = { offline: false, proxy: undefined, pushes: [] }
  const server = createServer((incoming, outgoing) => {
    const chunks: Buffer[] = []
    incoming.on("data", (chunk: Buffer) => chunks.push(chunk))
    incoming.on("end", () => {
      void (async () => {
        const body = Buffer.concat(chunks)
        const method = incoming.method ?? "GET"
        const headers = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (typeof value === "string") headers.set(name, value)
        }
        const request = new Request(new URL(incoming.url ?? "/", "http://127.0.0.1"), { method, headers, ...(method === "POST" ? { body } : {}) })
        const response = state.proxy?.({ method, bytes: body.byteLength }) ?? await app.call(request)
        if (method === "POST") {
          state.pushes.push({ status: response.status, bytes: body.byteLength, mutations: (JSON.parse(body.toString("utf8")) as { mutations: unknown[] }).mutations.length })
        }
        outgoing.writeHead(response.status, Object.fromEntries(response.headers))
        outgoing.end(Buffer.from(await response.arrayBuffer()))
      })()
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const fetchAsAda: typeof fetch = async (input, init) => {
    if (state.offline) throw new TypeError("fetch failed")
    const headers = new Headers(init?.headers)
    headers.set("x-user", "ada")
    return await fetch(new URL(String(input), base), { ...init, headers })
  }

  function open(): { store: SyncStoreWithReset<Note>, browser: FakeBrowser } {
    const browser = createFakeBrowser()
    const store = createSyncStore<Note>("notes", { url: syncRoute("notes"), fetch: fetchAsAda, storage: createMemoryStorage(), environment: browser, interval: false })
    return { store, browser }
  }

  async function rows(): Promise<Note[]> {
    return await app.db.select().from(notes).orderBy(notes.id)
  }

  return {
    state,
    open,
    rows,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  }
}

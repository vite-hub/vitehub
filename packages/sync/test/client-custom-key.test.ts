import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { describe, expect, it } from "vitest"

import { createSyncStore } from "../src/client/store.ts"
import { createMemoryStorage } from "../src/client/storage.ts"
import { defineSync } from "../src/define.ts"
import { syncRoute } from "../src/protocol.ts"
import { createFakeBrowser, until } from "./client-harness.ts"
import { createHarness, origin } from "./handler-harness.ts"

const pages = sqliteTable("pages", {
  slug: text("slug").primaryKey(),
  ownerId: text("owner_id").notNull(),
  title: text("title").notNull(),
})

interface Page {
  slug: string
  ownerId: string
  title: string
}

async function openPages() {
  const app = await createHarness({
    name: "pages",
    definition: defineSync({ table: pages, where: ({ user }) => user ? { ownerId: user.id } : false }),
    ddl: ["CREATE TABLE `pages` (`slug` text PRIMARY KEY NOT NULL, `owner_id` text NOT NULL, `title` text NOT NULL)"],
  })
  const fetchAsAda: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers)
    headers.set("x-user", "ada")
    headers.set("origin", origin)
    return await app.call(new Request(new URL(String(input), origin), { ...init, headers }))
  }
  const store = createSyncStore<Page>("pages", { url: syncRoute("pages"), fetch: fetchAsAda, storage: createMemoryStorage(), environment: createFakeBrowser(), interval: false })
  const rows = async () => await app.db.select().from(pages)
  return { store, rows }
}

describe("insert before the first pull", () => {
  it("keeps a key column that is not called id", async () => {
    const { store, rows } = await openPages()
    expect(store.getState().complete).toBe(false)
    const write = store.insert({ slug: "about-us", title: "About us" })
    await write
    expect(await rows()).toMatchObject([{ slug: "about-us", title: "About us" }])
    expect(write.key).toBe("about-us")
    expect(store.get("about-us")).toMatchObject({ slug: "about-us", title: "About us" })
    expect(store.getState().rows).toHaveLength(1)
  })

  it("makes a key in the real key column when the value has none", async () => {
    const { store, rows } = await openPages()
    const write = store.insert({ title: "Contact" })
    const saved = await write
    const [row] = await rows()
    expect(row?.slug).toMatch(/^[0-9a-f-]{36}$/)
    expect(write.key).toBe(row?.slug)
    expect(saved).toMatchObject({ slug: row?.slug, title: "Contact" })
    expect(store.getState().rows).toEqual([expect.objectContaining({ slug: row?.slug })])
  })

  it("sends an update of the new key after the insert", async () => {
    const { store, rows } = await openPages()
    store.insert({ slug: "about-us", title: "About" })
    await store.update("about-us", { title: "About us" })
    await until(() => store.getState().queued === 0)
    expect(await rows()).toMatchObject([{ slug: "about-us", title: "About us" }])
  })
})

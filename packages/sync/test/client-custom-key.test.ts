import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { afterEach, describe, expect, it } from "vitest"

import { setKnownUser } from "../src/client/account.ts"
import { createSyncStore } from "../src/client/store.ts"
import { createMemoryStorage } from "../src/client/storage.ts"
import { defineSync } from "../src/define.ts"
import { syncRoute } from "../src/protocol.ts"
import { createFakeBrowser, createFakeBus, until } from "./client-harness.ts"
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

afterEach(() => { setKnownUser(null) })

async function openPages(browser = createFakeBrowser()) {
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
  const storage = createMemoryStorage()
  const open = (environment = browser) => createSyncStore<Page>("pages", { url: syncRoute("pages"), fetch: (input, init) => environment.online ? fetchAsAda(input, init) : Promise.reject(new Error("Offline")), storage, environment, interval: false })
  const store = open()
  const rows = async () => await app.db.select().from(pages)
  return { store, rows, open, storage }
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

  it.each(["update", "delete"] as const)("sends a pre-pull %s to the insert's final key", async (op) => {
    const { store, rows } = await openPages()
    const write = store.insert({ slug: "about-us", title: "About" })
    const edit = op === "update" ? store.update(write.key, { title: "About us" }) : store.delete(write.key)
    expect(store.getState().complete).toBe(false)
    await Promise.all([write, edit])
    expect(edit.key).toBe("about-us")
    expect(await rows()).toEqual(op === "update" ? [{ slug: "about-us", title: "About us", ownerId: "ada" }] : [])
  })

  it("settles with the final key when another tab drained the outbox", async () => {
    const bus = createFakeBus()
    const browser = createFakeBrowser(bus)
    const notifications: (() => void)[] = []
    const receive = browser.receive
    browser.receive = listener => receive(message => notifications.push(() => listener(message)))
    browser.emit("offline")
    const { store, open, storage } = await openPages(browser)
    const write = store.insert({ slug: "about-us", title: "About us" })
    await expect.poll(async () => (await storage.read(syncRoute("pages"))).writes.length).toBe(1)
    const other = open(createFakeBrowser(bus))
    await other.refresh()
    expect(other.get("about-us")).toBeDefined()
    expect(write.state).toBe("queued")
    expect(notifications.length).toBeGreaterThan(0)
    for (const deliver of notifications) deliver()
    expect(await write).toMatchObject({ slug: "about-us", title: "About us" })
    expect(write.key).toBe("about-us")
  })

  it("keeps a generated key when retrying an insert claimed on the first pull", async () => {
    setKnownUser("ada")
    const { store } = await openPages()
    const write = store.insert({})
    const key = write.key
    await expect(write).rejects.toBeDefined()
    const [failure] = store.getState().failures
    expect(failure?.key).toBe(key)
    const retry = store.retry(failure!)
    await expect(retry).rejects.toBeDefined()
    const [retried] = store.getState().failures
    expect(retried?.key).toBe(key)
    expect(retried?.mutation.id).not.toBe(failure?.mutation.id)
  })
})

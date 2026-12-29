import { afterEach, describe, expect, it, vi } from "vitest"
import { defineRelations, sql } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

import { createRuntimeEnvConfigValue } from "../src/config-value.ts"
import { createDrizzleSqliteAdapter } from "../src/runtime/drizzle-adapter.ts"
import { createCloudflareD1HttpResolver } from "../src/runtime/d1-http.ts"

const schema = { notes: sqliteTable("notes", { id: integer("id"), title: text("title") }) }
const relations = defineRelations(schema)

function configuration() {
  return {
    name: "notes",
    cloudflare: {
      databaseId: "notes-id",
      http: {
        authToken: createRuntimeEnvConfigValue(["DESIGN_D1_TOKEN"]),
        url: createRuntimeEnvConfigValue(["DESIGN_D1_URL"]),
      },
    },
  }
}

afterEach(() => vi.unstubAllEnvs())

describe("Cloudflare D1 HTTP resolver", () => {
  it("keeps a deferred query on the connection that prepared it", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "first-token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/first")
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
      success: true,
      result: [{ success: true, results: { rows: [] } }],
    }))
    try {
      const db = createDrizzleSqliteAdapter(configuration(), relations, { missingConnection: "a URL", requireRemoteUrl: true })
      const batch = db.batch
      const write = db.insert(schema.notes).values({ id: 1 })
      const first = db.select().from(schema.notes)
      vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/second")
      const second = db.select().from(schema.notes)
      await batch([write])
      await first
      await second
      expect(request.mock.calls.map(([url]) => String(url))).toEqual(["https://d1.example.com/first", "https://d1.example.com/first", "https://d1.example.com/second"])
    }
    finally {
      request.mockRestore()
    }
  })

  it("shares matching connections and uses current credentials through the injected transport", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "first-token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/first")
    const request = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => Response.json({
      success: true,
      result: [{ success: true, results: { rows: [[1, "hello"]] } }],
    }))
    const getDatabase = createCloudflareD1HttpResolver(configuration(), relations, request)
    const first = getDatabase()
    expect(getDatabase()).toBe(first)
    await expect(first.select().from(schema.notes)).resolves.toEqual([{ id: 1, title: "hello" }])

    vi.stubEnv("DESIGN_D1_TOKEN", "second-token")
    const second = getDatabase()
    expect(second).not.toBe(first)
    expect(getDatabase()).toBe(second)
    await second.select().from(schema.notes)
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/second")
    expect(getDatabase()).not.toBe(second)
    await getDatabase().select().from(schema.notes)

    expect(request.mock.calls.map(([url, options]) => [url, options?.headers])).toEqual([
      ["https://d1.example.com/first", { Authorization: "Bearer first-token", "Content-Type": "application/json" }],
      ["https://d1.example.com/first", { Authorization: "Bearer second-token", "Content-Type": "application/json" }],
      ["https://d1.example.com/second", { Authorization: "Bearer second-token", "Content-Type": "application/json" }],
    ])
    expect(request.mock.calls.every(([, options]) => options?.signal instanceof AbortSignal)).toBe(true)
    vi.stubEnv("DESIGN_D1_TOKEN", "")
    expect(getDatabase).toThrow(expect.objectContaining({ code: "DATABASE_MISSING_D1_HTTP_CONFIG", why: expect.stringContaining("`cloudflare.http.url` and `cloudflare.http.authToken`") }))
  })

  it("sends db.$query() as one statement with positional parameters and maps the rows to objects", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const request = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => Response.json({
      success: true,
      result: [{ success: true, results: { columns: ["id", "title"], rows: [[1, "hello"]] } }],
    }))
    const database = createCloudflareD1HttpResolver(configuration(), relations, request)()

    await expect(database.$query("select id, title from notes where id = ?", [1])).resolves.toEqual([{ id: 1, title: "hello" }])
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual({ params: [1], sql: "select id, title from notes where id = ?" })
  })

  it("keeps duplicate and special column names on independent rows", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const results = { columns: ["id", "__proto__", "id"], rows: [[1, "one", 2], [3, null, 4]] }
    const request = async () => Response.json({ success: true, result: [{ success: true, results }] })
    const database = createCloudflareD1HttpResolver(configuration(), relations, request)()

    const query = sql`select id, title as "__proto__", id + 1 as id from notes`
    const rows = await database.all(query)
    expect(rows).toStrictEqual([{ id: 2, ["__proto__"]: "one" }, { id: 4, ["__proto__"]: null }])
    expect(await database.get(query)).toStrictEqual(rows[0])
  })

  it("rejects a malformed later row even when get only reads the first", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const results = { columns: ["id"], rows: [[1], null] }
    const request = async () => Response.json({ success: true, result: [{ success: true, results }] })
    const database = createCloudflareD1HttpResolver(configuration(), relations, request)()

    await expect(database.get(sql`select id from notes`)).rejects.toMatchObject({ cause: { code: "DATABASE_D1_INVALID_RESPONSE" } })
  })

  it.each([undefined, {}, { rows: [] }])("returns no rows for a successful D1 write with results %j", async (results) => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const request = vi.fn(async () => Response.json({ success: true, result: [{ success: true, results }] }))
    const database = createCloudflareD1HttpResolver(configuration(), relations, request)()
    await expect(database.$query("update notes set title = ?", ["hello"])).resolves.toEqual([])
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each([
    [{ success: false }, "DATABASE_D1_REQUEST_FAILED"],
    [{ success: true, results: { rows: [[1]] } }, "DATABASE_D1_INVALID_RESPONSE"],
  ])("rejects unsuccessful or malformed D1 responses (%j)", async (result, code) => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const request = async () => Response.json({ success: true, result: [result] })
    const database = createCloudflareD1HttpResolver(configuration(), relations, request)()
    await expect(database.$query("select id from notes")).rejects.toMatchObject({ code })
  })

  it("keeps malformed error fields within the D1 diagnostic", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const request = vi.fn(async () => Response.json({
      error: {},
      errors: [{ message: 123 }],
      success: false,
    }, { status: 502 }))
    const database = createCloudflareD1HttpResolver(configuration(), relations, request)()

    const error = await database.select().from(schema.notes).then(() => undefined, error => error)
    expect(error).toMatchObject({ cause: { code: "DATABASE_D1_REQUEST_FAILED", message: "Cloudflare D1 request failed with HTTP 502." } })
  })

  it("rejects successful responses whose rows payload is malformed", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const request = vi.fn(async () => Response.json({
      success: true,
      result: [{ success: true, results: { rows: "not-an-array" } }],
    }))
    const database = createCloudflareD1HttpResolver(configuration(), relations, request)()

    const error = await database.select().from(schema.notes).then(() => undefined, error => error)
    expect(error).toMatchObject({ cause: { code: "DATABASE_D1_INVALID_RESPONSE" } })
  })

  it("decodes boolean and JSON columns from the raw rows", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const flags = sqliteTable("flags", { id: integer("id"), on: integer("on", { mode: "boolean" }), data: text("data", { mode: "json" }) })
    const request = vi.fn(async () => Response.json({
      success: true,
      result: [{ success: true, results: { columns: ["id", "on", "data"], rows: [[1, 1, "{\"a\":1}"]] } }],
    }))
    const database = createCloudflareD1HttpResolver(configuration(), defineRelations({ flags }), request)()

    await expect(database.select().from(flags)).resolves.toEqual([{ id: 1, on: true, data: { a: 1 } }])
  })

  it("accepts successful rowless write responses", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const request = vi.fn(async () => Response.json({
      success: true,
      result: [{ success: true }],
    }))
    const database = createCloudflareD1HttpResolver(configuration(), relations, request)()

    await expect(database.insert(schema.notes).values({ id: 1, title: "hello" }).run()).resolves.toEqual({ rows: [] })
  })

  it("gives each startup migration request a deadline", async () => {
    vi.stubEnv("DESIGN_D1_TOKEN", "token")
    vi.stubEnv("DESIGN_D1_URL", "https://d1.example.com/raw")
    const request = vi.fn(async (_input: Parameters<typeof fetch>[0], _init?: Parameters<typeof fetch>[1]) => Response.json({ success: true, result: [{ success: true, results: [] }] }))
    const database = createCloudflareD1HttpResolver(configuration(), relations, request)()
    const client = Reflect.get(database, "$client") as { query: (sql: string) => Promise<unknown[]> }

    await client.query("SELECT 1")
    expect(request.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal)
  })
})

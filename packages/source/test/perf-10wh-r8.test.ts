import { renameSync, symlinkSync } from "node:fs"
import { mkdir, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { drizzle } from "drizzle-orm/node-sqlite"
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { describe, expect, it, vi } from "vitest"
import * as v from "valibot"

import { array, defineCollection, defineSource, file, files, glob, useSource } from "../src/index.ts"
import { table } from "../src/drizzle.ts"
import { mcpResources } from "../src/mcp.ts"
import { defineCollectionHandler } from "../src/server.ts"
import { github } from "../src/sources/github/index.ts"
import { tempRoot } from "./support/temp-root.ts"

function createGate() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe("10WH r8 source optimizations", () => {
  describe("drizzle row-value keyset seek", () => {
    function createSqliteFixture() {
      const sqlite = new DatabaseSync(":memory:")
      sqlite.exec(`
        CREATE TABLE events (
          id TEXT PRIMARY KEY NOT NULL,
          created_at INTEGER NOT NULL,
          label TEXT NOT NULL
        );
        CREATE INDEX events_created_at_id_idx ON events (created_at, id);
      `)
      const events = sqliteTable(
        "events",
        {
          id: text("id").primaryKey(),
          createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
          label: text("label").notNull(),
        },
        t => [index("events_created_at_id_idx").on(t.createdAt, t.id)],
      )

      const captured: Array<{ params: unknown[], sql: string }> = []
      const origPrepare = sqlite.prepare.bind(sqlite)
      const proxy = new Proxy(sqlite, {
        get(target, prop) {
          if (prop === "prepare") {
            return (sqlStr: string) => {
              const stmt = origPrepare(sqlStr)
              return new Proxy(stmt, {
                get(sTarget, sProp) {
                  if (sProp === "all" || sProp === "values" || sProp === "raw") {
                    return (...args: unknown[]) => {
                      captured.push({ params: args, sql: sqlStr })
                      return (sTarget[sProp as keyof typeof sTarget] as (...a: unknown[]) => unknown)(...args)
                    }
                  }
                  const val = Reflect.get(sTarget, sProp, sTarget)
                  return typeof val === "function" ? val.bind(sTarget) : val
                },
              })
            }
          }
          const val = Reflect.get(target, prop, target)
          return typeof val === "function" ? val.bind(target) : val
        },
      })

      const insert = sqlite.prepare("INSERT INTO events (id, created_at, label) VALUES (?, ?, ?)")
      const rows = [
        { createdAt: 1_000, id: "e1", label: "a" },
        { createdAt: 1_000, id: "e2", label: "b" },
        { createdAt: 1_000, id: "e3", label: "c" },
        { createdAt: 2_000, id: "e4", label: "d" },
        { createdAt: 2_000, id: "e5", label: "e" },
        { createdAt: 3_000, id: "e6", label: "f" },
        { createdAt: 3_000, id: "e7", label: "g" },
      ]
      for (const row of rows) insert.run(row.id, row.createdAt, row.label)

      return { captured, db: drizzle({ client: proxy }), events, origPrepare, rows, sqlite }
    }

    it.each(["asc", "desc"] as const)(
      "uses index SEARCH with row-value seek and preserves duplicate boundary ties (%s)",
      async (direction) => {
        const { captured, db, events, origPrepare, rows, sqlite } = createSqliteFixture()
        try {
          const collection = defineCollection({
            route: false,
            source: table({
              db,
              defaultLimit: 2,
              orderBy: { column: events.createdAt, direction, tieBreaker: events.id },
              table: events,
            }),
          })

          const seenIds: string[] = []
          let cursor: string | undefined
          let seekSql: { params: unknown[], sql: string } | undefined
          do {
            captured.length = 0
            const page = await collection.page({ cursor, limit: 2, query: {} })
            if (cursor && !seekSql) seekSql = captured.at(-1)
            for (const item of page.items) seenIds.push(item.id)
            cursor = page.nextCursor ?? undefined
          } while (cursor)

          const expected = direction === "asc"
            ? rows.map(r => r.id)
            : [...rows].reverse().map(r => r.id)
          expect(seenIds).toEqual(expected)
          expect(seekSql).toBeDefined()

          const plan = origPrepare(`EXPLAIN QUERY PLAN ${seekSql!.sql}`).all(...(seekSql!.params as never[])) as Array<{ detail: string }>
          expect(plan.some(step => step.detail.includes("SEARCH events USING INDEX events_created_at_id_idx"))).toBe(true)
          expect(plan.some(step => step.detail.includes("SCAN events"))).toBe(false)
        }
        finally {
          sqlite.close()
        }
      },
    )

    it.each(["asc", "desc"] as const)(
      "emits single-column index SEARCH when orderBy column === tieBreaker (%s)",
      async (direction) => {
        const { captured, db, events, origPrepare, rows, sqlite } = createSqliteFixture()
        try {
          const collection = defineCollection({
            route: false,
            source: table({
              db,
              defaultLimit: 3,
              orderBy: { column: events.id, direction, tieBreaker: events.id },
              table: events,
            }),
          })

          const seenIds: string[] = []
          let cursor: string | undefined
          let seekSql: { params: unknown[], sql: string } | undefined
          do {
            captured.length = 0
            const page = await collection.page({ cursor, limit: 3, query: {} })
            if (cursor && !seekSql) seekSql = captured.at(-1)
            for (const item of page.items) seenIds.push(item.id)
            cursor = page.nextCursor ?? undefined
          } while (cursor)

          const expected = direction === "asc"
            ? rows.map(r => r.id)
            : [...rows].reverse().map(r => r.id)
          expect(seenIds).toEqual(expected)
          expect(seekSql).toBeDefined()
          expect(seekSql!.sql).not.toContain(" or ")

          const plan = origPrepare(`EXPLAIN QUERY PLAN ${seekSql!.sql}`).all(...(seekSql!.params as never[])) as Array<{ detail: string }>
          expect(plan.some(step => step.detail.includes("SEARCH events USING INDEX"))).toBe(true)
          expect(plan.some(step => step.detail.includes("SCAN events"))).toBe(false)
        }
        finally {
          sqlite.close()
        }
      },
    )
  })

  describe("array() single-pass all(), deferred cursor digest, and top-k heap sort", () => {
    it("bounds concurrent transforms by the requested page size", async () => {
      let active = 0
      let peak = 0
      const rows = Array.from({ length: 10 }, (_, id) => ({ id }))
      const collection = defineCollection({
        route: false,
        source: array(rows),
        async transform(item) {
          peak = Math.max(peak, ++active)
          await Promise.resolve()
          active--
          return item
        },
      })
      expect(await collection.all({ limit: 3 })).toEqual(rows)
      expect(peak).toBe(3)
    })

    it("uses a replaced array loader for all rows", async () => {
      const source = array([{ id: 1 }, { id: 2 }])
      source.load = async () => ({ items: [{ id: 1 }], nextCursor: null })
      const collection = defineCollection({ route: false, source })
      expect(await collection.all()).toEqual([{ id: 1 }])
    })

    it("loads array() once in collection.all() while preserving schema, filter, sort, transform, and select", async () => {
      const raw = Array.from({ length: 250 }, (_, i) => ({
        category: i % 2 === 0 ? "guide" : "note",
        id: `doc-${i}`,
        rank: String((i * 37) % 50),
      }))
      const loader = vi.fn(() => raw)
      const collection = defineCollection({
        route: false,
        source: array(loader, {
          defaultLimit: 10,
          facets: ["category"],
          filters: ["category"],
          maxLimit: 20,
          schema: v.object({
            category: v.string(),
            id: v.string(),
            rank: v.pipe(v.string(), v.transform(Number)),
          }),
          sort: { direction: "desc", field: "rank" },
        }),
        transform: item => ({ ...item, label: `${item.id}:${item.rank}` }),
      })

      const allProjected = await collection.query({ category: "guide" }).select("id", "label").all()
      expect(loader).toHaveBeenCalledTimes(1)
      expect(allProjected).toHaveLength(125)

      const paged: Array<{ id: string, label: string }> = []
      let cursor: string | undefined
      do {
        const page = await collection.query({ category: "guide" }).select("id", "label").page({ cursor, limit: 20 })
        paged.push(...page.items)
        cursor = page.nextCursor ?? undefined
      } while (cursor)

      expect(allProjected).toEqual(paged)
      await expect(collection.all({ limit: 0 })).rejects.toThrow("positive integer")
    })

    it("binds a cursor to the input before asynchronous schema validation", async () => {
      const rows = [{ id: 1 }, { id: 2 }]
      const started = createGate()
      const resume = createGate()
      const schema = v.pipeAsync(v.object({ id: v.number() }), v.transformAsync(async (row) => {
        started.resolve()
        await resume.promise
        return row
      }))
      const collection = defineCollection({ route: false, source: array(rows, { schema }) })
      const pending = collection.page({ limit: 1, query: {} })
      await started.promise
      rows.unshift({ id: 0 })
      resume.resolve()
      const first = await pending
      await expect(collection.page({ cursor: first.nextCursor!, limit: 1, query: {} }))
        .rejects.toMatchObject({ reason: "stale" })
    })

    it("defers cursor hashing for selective single-page queries and still detects in-place mutations on multi-page cursors", async () => {
      const withBigInt = Array.from({ length: 200 }, (_, i) => ({
        category: i === 42 ? "rare" : "common",
        id: i,
        secret: BigInt(i),
      }))
      const selectiveCollection = defineCollection({
        route: false,
        source: array(withBigInt, { filters: ["category"] }),
        transform: ({ id }) => ({ id }),
      })
      await expect(selectiveCollection.page({ limit: 10, query: { category: ["rare"] } })).resolves.toMatchObject({
        items: [{ id: 42 }],
        nextCursor: null,
        total: 1,
      })

      const mutable = Array.from({ length: 20 }, (_, i) => ({ id: i, title: `Item ${i}` }))
      const mutableCollection = defineCollection({
        route: false,
        source: array(mutable, { sort: { field: "id" } }),
      })
      const first = await mutableCollection.page({ limit: 5, query: {} })
      expect(first.nextCursor).toEqual(expect.any(String))
      mutable[10]!.title = "Mutated in place"
      await expect(mutableCollection.page({ cursor: first.nextCursor!, limit: 5, query: {} }))
        .rejects.toMatchObject({ reason: "stale" })
    })

    it.each(["asc", "desc"] as const)(
      "matches full sort exactly with bounded top-k heap across mixed values and duplicate ties (%s)",
      async (direction) => {
        const values: unknown[] = [
          10, 2, "beta", "Beta", "Éclair", "eclair", 2, undefined, null,
          new Date("2026-05-01T00:00:00.000Z"), 10, "Åland", "A\u030Aland", "alpha", 0, -5, Number.NaN,
        ]
        const items = Array.from({ length: 500 }, (_, index) => ({
          id: `row-${index}`,
          key: values[(index * 7 + (index % 5)) % values.length],
        }))
        const collection = defineCollection({
          route: false,
          source: array(items, { sort: { direction, field: "key" } }),
        })

        const full = await collection.all()
        const p1 = await collection.page({ limit: 10, query: {} })
        const p2 = await collection.page({ cursor: p1.nextCursor!, limit: 10, query: {} })
        const p3 = await collection.page({ cursor: p2.nextCursor!, limit: 10, query: {} })

        expect(p1.items).toEqual(full.slice(0, 10))
        expect(p2.items).toEqual(full.slice(10, 20))
        expect(p3.items).toEqual(full.slice(20, 30))
      },
    )
  })

  describe("O(1) hasKey(), glob getItems(), and mcpResources fast ignore", () => {
    it("uses source.hasKey() in reader.exists() without calling getKeys(), and falls back when omitted", async () => {
      const getKeys = vi.fn(async () => ["a.md", "b.md"])
      const hasKey = vi.fn(async (key: string) => key === "a.md")
      const withHasKey = useSource(defineSource({
        name: "indexed",
        getKeys,
        hasKey,
        async getItem(key: string) { return { key, content: key } },
      }))

      await expect(withHasKey.exists("a.md")).resolves.toEqual([undefined, true])
      await expect(withHasKey.exists("missing.md")).resolves.toEqual([undefined, false])
      expect(hasKey).toHaveBeenCalledTimes(2)
      expect(getKeys).not.toHaveBeenCalled()

      const fallbackKeys = vi.fn(async () => ["x.md"])
      const withoutHasKey = useSource(defineSource({
        name: "plain",
        getKeys: fallbackKeys,
        async getItem(key: string) { return { key, content: key } },
      }))
      await expect(withoutHasKey.exists("x.md")).resolves.toEqual([undefined, true])
      await expect(withoutHasKey.exists("y.md")).resolves.toEqual([undefined, false])
      expect(fallbackKeys).toHaveBeenCalledTimes(2)
    })

    it("supports hasKey() on files(), file(), mcpResources(), and github()", async () => {
      const filesSrc = files({ "a.md": "A", "b.md": "B" })
      await expect(filesSrc.hasKey?.("a.md", { rootDir: "/" })).resolves.toBe(true)
      await expect(filesSrc.hasKey?.("c.md", { rootDir: "/" })).resolves.toBe(false)

      const filtered = useSource({ ...filesSrc, async getKeys() { return ["a.md"] } })
      await expect(filtered.exists("b.md")).resolves.toEqual([undefined, false])

      filesSrc.getKeys = async () => ["a.md"]
      await expect(useSource(filesSrc).exists("b.md")).resolves.toEqual([undefined, false])

      const fileSrc = file({ content: "A", workspacePath: "only.md" })
      await expect(fileSrc.hasKey?.("only.md", { rootDir: "/" })).resolves.toBe(true)
      await expect(fileSrc.hasKey?.("other.md", { rootDir: "/" })).resolves.toBe(false)

      const listResources = vi.fn(async () => ({
        resources: [{ mimeType: "text/plain", name: "a", uri: "file:///docs/a.txt" }],
      }))
      const mcpSrc = mcpResources({
        server: {
          listResources,
          readResource: async () => ({ contents: [{ mimeType: "text/plain", text: "a", uri: "file:///docs/a.txt" }] }),
        },
      })
      const mcpReader = useSource(mcpSrc)
      await expect(mcpReader.exists("docs/a.txt")).resolves.toEqual([undefined, true])
      await expect(mcpReader.exists("docs/missing.txt")).resolves.toEqual([undefined, false])
      expect(listResources).toHaveBeenCalledTimes(1)

      expect(typeof github({ auth: false, repo: "acme/docs" }).hasKey).toBe("function")
    })

    it("honors key and item overrides on a wrapped glob", async () => {
      const rootDir = await tempRoot("vitehub-glob-wrapper-", tmpdir())
      await writeFile(join(rootDir, "hidden.md"), "hidden")
      await writeFile(join(rootDir, "visible.md"), "original")
      const wrapped = {
        ...glob("*.md"),
        async getKeys() { return ["visible.md"] },
        async getItem(key: string) { return { key, content: "edited" } },
      }
      const reader = useSource(wrapped, { rootDir })
      await expect(reader.exists("hidden.md")).resolves.toEqual([undefined, false])
      await expect(reader.items()).resolves.toEqual([undefined, [{ key: "visible.md", content: "edited" }]])
    })

    it("rejects a cwd swapped during the initial listing", async () => {
      const rootDir = await tempRoot("vitehub-glob-list-", tmpdir())
      const outside = await tempRoot("vitehub-glob-outside-", tmpdir())
      const docs = join(rootDir, "docs")
      await mkdir(docs)
      await writeFile(join(outside, "private.md"), "private")
      const source = glob({
        cwd: "docs",
        get include() {
          renameSync(docs, join(rootDir, "original"))
          symlinkSync(outside, docs)
          return "*.md"
        },
      })
      await expect(source.getItem("private.md", { rootDir })).rejects.toThrow(/glob cwd escapes/)
    })

    it.each([".", "docs"])("rechecks directory links during a batch with cwd %s", async (cwd) => {
      const rootDir = await tempRoot("vitehub-glob-batch-", tmpdir())
      const outside = await tempRoot("vitehub-glob-outside-", tmpdir())
      const docs = join(rootDir, "docs")
      await mkdir(docs)
      for (let i = 0; i < 33; i++) await writeFile(join(docs, `${i}.md`), "public")
      const source = glob({ cwd, include: "**/*.md" })
      const ctx = { rootDir }
      const last = (await source.getKeys(ctx)).at(-1)!
      await writeFile(join(outside, last.split("/").at(-1)!), "private")
      const ready = createGate()
      let completed = 0
      const wrapped = {
        ...source,
        async getItem(key: string) {
          if (key === last) {
            await ready.promise
            await rm(docs, { recursive: true })
            await symlink(outside, docs)
          }
          const item = await source.getItem(key, ctx)
          if (++completed === 32) ready.resolve()
          return item
        },
      }
      await expect(wrapped.getItems!(ctx)).rejects.toThrow(/glob (cwd escapes|could not find)/)
    })

    it("reads glob() items with shared pending checks while detecting symlink swaps across calls and refreshing keyCache: false", async () => {
      const root = await tempRoot("vitehub-r8-glob-", tmpdir())
      const outside = await tempRoot("vitehub-r8-outside-", tmpdir())
      await mkdir(join(root, "docs", "sub"), { recursive: true })
      await writeFile(join(root, "docs", "sub", "a.md"), "# A")
      await writeFile(join(root, "docs", "sub", "b.md"), "# B")
      await writeFile(join(outside, "secret.md"), "# SECRET")

      const uncached = glob({ include: "**/*.md", keyCache: false })
      const uncachedReader = useSource(uncached, { rootDir: root })
      await expect(uncachedReader.exists("docs/sub/a.md")).resolves.toEqual([undefined, true])
      await expect(uncachedReader.exists("docs/sub/c.md")).resolves.toEqual([undefined, false])
      await writeFile(join(root, "docs", "sub", "c.md"), "# C")
      await expect(uncachedReader.exists("docs/sub/c.md")).resolves.toEqual([undefined, true])

      const cached = glob({ include: "**/*.md", prefix: "content" })
      const ctx = { rootDir: root }
      const firstBatch = await cached.getItems!(ctx)
      expect(firstBatch.map(item => item.key)).toEqual(["docs/sub/a.md", "docs/sub/b.md", "docs/sub/c.md"])
      expect(firstBatch[0]?.path).toBe("content/docs/sub/a.md")

      expect(firstBatch[0]?.metadata).toMatchObject({
        ...await cached.getMeta!("docs/sub/a.md", ctx),
        mtime: expect.any(Number),
      })

      await rm(join(root, "docs", "sub"), { recursive: true })
      await symlink(outside, join(root, "docs", "sub"))

      await expect(cached.getItems!(ctx)).rejects.toThrow("glob could not find")
    })

    it("ignores extensionless MCP resources immediately for ** and **/* without calling readResource", async () => {
      const readResource = vi.fn(async () => ({
        contents: [{ mimeType: "text/plain", text: "body", uri: "file:///docs/readme" }],
      }))
      const client = {
        listResources: async () => ({
          resources: [{ name: "readme", uri: "file:///docs/readme" }],
        }),
        readResource,
      }

      for (const ignore of ["**", "**/*"]) {
        const src = mcpResources({ ignore, server: client })
        await expect(src.getKeys({ rootDir: "" })).resolves.toEqual([])
      }
      expect(readResource).not.toHaveBeenCalled()
    })
  })

  describe("server.ts single-pass JSON serialization", () => {
    it("serializes pages in one pass with exact content-type header and rejects prototype-backed objects", async () => {
      let toJsonCalls = 0
      const okCollection = defineCollection(
        async () => [{
          custom: {
            toJSON() {
              toJsonCalls++
              return { ok: true }
            },
          },
          id: "one",
        }],
        { access: "public", cursor: item => item.id, cursorSchema: v.string() },
      )
      const okRes = await defineCollectionHandler(okCollection).fetch(new Request("https://app.test/items"))
      expect(okRes.status).toBe(200)
      expect(okRes.headers.get("content-type")).toBe("application/json")
      expect(await okRes.json()).toEqual({ items: [{ custom: { ok: true }, id: "one" }], nextCursor: null })
      expect(toJsonCalls).toBe(1)

      const customProto = Object.create({ polluted: true })
      const badItem = Object.create(customProto)
      badItem.id = "bad"
      const badCollection = defineCollection(
        async () => [badItem],
        { access: "public", cursor: () => "bad", cursorSchema: v.string() },
      )
      await expect(
        defineCollectionHandler(badCollection).fetch(new Request("https://app.test/items")),
      ).rejects.toMatchObject({ code: "SOURCE_R0014" })
    })
  })
})

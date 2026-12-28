import { writeFile } from "node:fs/promises"
import { join } from "node:path"

import { installStandardContext } from "@vite-hub/runtime/internal/h3"
import { describe, expect, it } from "vitest"
import { defineRelations } from "drizzle-orm"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { runWithActiveCloudflareEnv } from "@vite-hub/internal/runtime/cloudflare-env"

import { inspectDatabaseDefinitions } from "../src/inspect.ts"
import { cloudflareOptions } from "../src/internal/cloudflare.ts"
import { mergeCloudflareConfig } from "../src/internal/cloudflare-config.ts"
import { createOutbox } from "../src/runtime/outbox.ts"
import { createDrizzleSqliteAdapter } from "../src/runtime/drizzle-adapter.ts"
import { d1BookmarkCookieName, runWithDatabaseRequest } from "../src/runtime/d1-sessions.ts"
import { createDatabaseBindingLookup } from "../src/runtime/agent.ts"
import { tempDir, writeProjectFile } from "./support/temp.ts"

const schema = {
  notes: sqliteTable("notes", {
    id: integer("id").primaryKey({ autoIncrement: true }),
    title: text("title").notNull(),
  }),
}

function createReplicatedD1() {
  const queries: string[] = []
  const constraints: string[] = []
  const client = (name: string) => ({
    batch: async (statements: { query: string }[]) => statements.map(({ query }) => {
      queries.push(`${name}: ${query}`)
      return { results: [], meta: { changed_db: query.startsWith("insert") } }
    }),
    prepare(query: string) {
      return {
        query,
        bind() {
          return this
        },
        all: async () => {
          queries.push(`${name}: ${query}`)
          return { results: [] }
        },
        raw: async () => {
          queries.push(`${name}: ${query}`)
          return []
        },
        run: async () => {
          queries.push(`${name}: ${query}`)
          return {}
        },
      }
    },
  })
  let sessions = 0
  const binding = {
    ...client("primary"),
    withSession(constraint: string) {
      constraints.push(constraint)
      const bookmark = `bookmark-${++sessions}`
      return { ...client(`session ${sessions}`), getBookmark: () => bookmark }
    },
  }
  return { binding, constraints, queries }
}

function createDb(readReplication: boolean | undefined) {
  return createDrizzleSqliteAdapter({
    cloudflare: { binding: "DB", ...(readReplication === undefined ? {} : { readReplication }) },
    name: "default",
  }, defineRelations(schema), { missingConnection: "a D1 binding", requireRemoteUrl: true })
}

function createEvent(method: string, cookie?: string, url = "https://app.example/api/notes") {
  const event = {
    req: new Request(url, { method, headers: cookie ? { cookie } : {} }),
    res: { headers: new Headers() },
  }
  installStandardContext(event)
  return event
}

async function inRequest<T>(binding: object, event: ReturnType<typeof createEvent>, callback: () => Promise<T>) {
  return await runWithActiveCloudflareEnv({ DB: binding }, () => runWithDatabaseRequest(event, callback))
}

describe("D1 read replication", () => {
  it("sets up the outbox once per binding across sessions", async () => {
    const db = createDb(true)
    const outbox = createOutbox(db as never)
    for (const { binding, queries } of [createReplicatedD1(), createReplicatedD1()]) {
      for (let i = 0; i < 2; i++) {
        await inRequest(binding, createEvent("POST"), () => outbox.statement({ payload: "test", topic: "jobs" }, () => {}))
      }
      expect(queries.filter(query => /create table/i.test(query))).toHaveLength(1)
    }
  })

  it("reads a GET from any replica and sets no cookie", async () => {
    const { binding, constraints, queries } = createReplicatedD1()
    const db = createDb(true)
    const event = createEvent("GET")
    await inRequest(binding, event, async () => {
      await db.select().from(schema.notes)
      await db.select().from(schema.notes)
    })
    expect(constraints).toEqual(["first-unconstrained"])
    expect(queries).toEqual([
      "session 1: select \"id\", \"title\" from \"notes\"",
      "session 1: select \"id\", \"title\" from \"notes\"",
    ])
    expect(event.res.headers.get("set-cookie")).toBeNull()
  })

  it("skips a malformed or empty duplicate bookmark cookie", async () => {
    const { binding, constraints } = createReplicatedD1()
    const name = d1BookmarkCookieName("DB")
    await inRequest(binding, createEvent("GET", `${name}=%E0%A4%A; ${name}=; ${name}=bookmark-valid`), () => createDb(true).select().from(schema.notes))
    expect(constraints).toEqual(["bookmark-valid"])
  })

  it("starts a write on the primary and carries its bookmark to the next read", async () => {
    const { binding, constraints } = createReplicatedD1()
    const db = createDb(true)
    const write = createEvent("POST")
    await inRequest(binding, write, async () => {
      await db.insert(schema.notes).values({ title: "First" })
    })
    const cookie = write.res.headers.get("set-cookie")
    expect(cookie).toBe(`${d1BookmarkCookieName("DB")}=bookmark-1; Path=/; HttpOnly; SameSite=Lax; Secure`)

    const read = createEvent("GET", cookie!.split(";")[0])
    await inRequest(binding, read, async () => {
      await db.select().from(schema.notes)
    })
    expect(constraints).toEqual(["first-primary", "bookmark-1"])
  })

  it("carries the bookmark of a GET that writes, such as an OAuth callback, to the next read (#6396)", async () => {
    const { binding, constraints } = createReplicatedD1()
    const db = createDb(true)
    const callback = createEvent("GET", undefined, "https://app.example/api/auth/callback/github")
    await inRequest(binding, callback, async () => {
      await db.select().from(schema.notes)
      await db.insert(schema.notes).values({ title: "Session" }).returning()
    })
    const cookie = callback.res.headers.get("set-cookie")
    expect(cookie).toBe(`${d1BookmarkCookieName("DB")}=bookmark-1; Path=/; HttpOnly; SameSite=Lax; Secure`)

    await inRequest(binding, createEvent("GET", cookie!.split(";")[0]), async () => {
      await db.select().from(schema.notes)
    })
    expect(constraints).toEqual(["first-unconstrained", "bookmark-1"])
  })

  it("sets a cookie for a GET that writes after a SELECT in the same SQL string", async () => {
    const { binding } = createReplicatedD1()
    const lookup = createDatabaseBindingLookup({ default: { db: createDb(true) } })
    const event = createEvent("GET")
    await inRequest(binding, event, () => lookup("default").prepare("select 1; insert into notes (title) values ('First') returning id").raw())
    expect(event.res.headers.get("set-cookie")).toBe(`${d1BookmarkCookieName("DB")}=bookmark-1; Path=/; HttpOnly; SameSite=Lax; Secure`)
  })

  it("carries the receiving session's bookmark after a GET batches a write prepared on the raw binding", async () => {
    const { binding, constraints, queries } = createReplicatedD1()
    const lookup = createDatabaseBindingLookup({ default: { db: createDb(true) } })
    const write = createEvent("GET")
    const select = "select 1"
    const insert = "insert into notes (title) values ('First') returning id"
    const [readStatement, writeStatement] = runWithActiveCloudflareEnv({ DB: binding }, () => {
      const raw = lookup("default")
      return [raw.prepare(select), raw.prepare(insert)] as const
    })
    await inRequest(binding, write, () => lookup("default").batch([readStatement, writeStatement]))
    const cookie = write.res.headers.get("set-cookie")
    expect(cookie).toBe(`${d1BookmarkCookieName("DB")}=bookmark-1; Path=/; HttpOnly; SameSite=Lax; Secure`)

    const read = createEvent("GET", cookie!.split(";")[0])
    await inRequest(binding, read, () => lookup("default").batch([readStatement]))
    expect(constraints).toEqual(["first-unconstrained", "bookmark-1"])
    expect(queries).toEqual([`session 1: ${select}`, `session 1: ${insert}`, `session 2: ${select}`])
    expect(read.res.headers.get("set-cookie")).toBeNull()
  })

  it("sets no cookie for a prepared write that never runs", async () => {
    const { binding } = createReplicatedD1()
    const lookup = createDatabaseBindingLookup({ default: { db: createDb(true) } })
    const event = createEvent("GET")
    await inRequest(binding, event, async () => {
      const session = lookup("default")
      session.prepare("delete from notes").bind()
      await session.prepare("select ';' as title; -- read only").all()
    })
    expect(event.res.headers.get("set-cookie")).toBeNull()
  })

  it("routes direct $client queries through the request's session", async () => {
    const { binding, constraints, queries } = createReplicatedD1()
    const db = createDb(true)
    await inRequest(binding, createEvent("GET"), async () => {
      const client = (db as unknown as { $client: ReturnType<typeof createReplicatedD1>["binding"] }).$client
      await client.prepare("select 1").bind().all()
    })
    expect(constraints).toEqual(["first-unconstrained"])
    expect(queries).toEqual(["session 1: select 1"])
  })

  it("returns the current request's session from the binding lookup", async () => {
    const { binding, constraints, queries } = createReplicatedD1()
    const lookup = createDatabaseBindingLookup({ default: { db: createDb(true) } })
    const sessions: object[] = []

    await runWithActiveCloudflareEnv({ DB: binding }, async () => {
      expect(lookup("default")).toBe(binding)
      for (let request = 0; request < 2; request++) {
        await inRequest(binding, createEvent("GET"), async () => {
          const session = lookup("default")
          sessions.push(session)
          expect(session).toBe(lookup("default"))
          expect(session).not.toBe(binding)
          expect(session).not.toHaveProperty("exec")
          await session.prepare("select 1").bind().all()
          await expect(session.batch([])).resolves.toEqual([])
        })
      }
    })
    expect(sessions[0]).not.toBe(sessions[1])
    expect(constraints).toEqual(["first-unconstrained", "first-unconstrained"])
    expect(queries).toEqual(["session 1: select 1", "session 2: select 1"])
  })

  it("leaves Secure off over plain HTTP", async () => {
    const { binding } = createReplicatedD1()
    const db = createDb(true)
    const event = createEvent("DELETE", undefined, "http://localhost:3000/api/notes/1")
    await inRequest(binding, event, async () => {
      await db.delete(schema.notes)
    })
    expect(event.res.headers.get("set-cookie")).toBe(`${d1BookmarkCookieName("DB")}=bookmark-1; Path=/; HttpOnly; SameSite=Lax`)
  })

  it("uses the binding without sessions when read replication is off or no request is active", async () => {
    const off = createReplicatedD1()
    await inRequest(off.binding, createEvent("GET"), async () => {
      await createDb(undefined).select().from(schema.notes)
    })
    expect(off.constraints).toEqual([])
    expect(off.queries).toEqual(["primary: select \"id\", \"title\" from \"notes\""])

    const outside = createReplicatedD1()
    await runWithActiveCloudflareEnv({ DB: outside.binding }, async () => {
      await createDb(true).select().from(schema.notes)
    })
    expect(outside.constraints).toEqual([])
    expect(outside.queries).toEqual(["primary: select \"id\", \"title\" from \"notes\""])
  })

  it("uses the binding when it has no Sessions API", async () => {
    const { binding, queries } = createReplicatedD1()
    const { withSession: _, ...plain } = binding
    await inRequest(plain, createEvent("POST"), async () => {
      await createDb(true).select().from(schema.notes)
    })
    expect(queries).toEqual(["primary: select \"id\", \"title\" from \"notes\""])
  })

  it("gives each request its own session", async () => {
    const { binding, constraints } = createReplicatedD1()
    const db = createDb(true)
    await Promise.all([
      inRequest(binding, createEvent("GET", `${d1BookmarkCookieName("DB")}=bookmark-a`), () => db.select().from(schema.notes)),
      inRequest(binding, createEvent("GET"), () => db.select().from(schema.notes)),
    ])
    expect(constraints.sort()).toEqual(["bookmark-a", "first-unconstrained"])
  })

  it("returns the active request D1Session from db.$client.getBookmark() while reusing one Drizzle instance", async () => {
    const { binding } = createReplicatedD1()
    const db = createDb(true)
    const bookmarks: Array<string | null> = []
    for (let index = 0; index < 3; index++) {
      await inRequest(binding, createEvent("GET"), async () => {
        await db.select().from(schema.notes)
        const client = (db as unknown as { $client: { getBookmark: () => string | null } }).$client
        bookmarks.push(client.getBookmark())
      })
    }
    expect(bookmarks).toEqual(["bookmark-1", "bookmark-2", "bookmark-3"])
  })

  it("inherits the integration option and lets a Definition turn it off", () => {
    const defaults = cloudflareOptions({ driver: "cloudflare", databaseName: "app", readReplication: true })
    expect(defaults).toEqual({ databaseName: "app", readReplication: true })
    expect(mergeCloudflareConfig(defaults, { binding: "DB" })?.readReplication).toBe(true)
    expect(mergeCloudflareConfig(defaults, { readReplication: false })?.readReplication).toBe(false)
  })

  it("says in inspect output when a Database reads from replicas", async () => {
    const rootDir = await tempDir("vitehub-db-replication-")
    const definitionFile = await writeProjectFile(join(rootDir, "server", "databases", "default.ts"), [
      "import { defineDatabase } from '@vite-hub/database'",
      "export default defineDatabase({ cloudflare: { readReplication: true }, schema: {} })",
    ])
    const [definition] = await inspectDatabaseDefinitions({ projectRoot: rootDir, rootDir })
    expect(definition?.fields).toContainEqual(expect.objectContaining({ label: "Read replication" }))

    await writeFile(definitionFile, "import { defineDatabase } from '@vite-hub/database'\nexport default defineDatabase({ schema: {} })\n", "utf8")
    const [inherited] = await inspectDatabaseDefinitions({ projectRoot: rootDir, readReplication: true, rootDir })
    expect(inherited?.fields).toContainEqual(expect.objectContaining({ label: "Read replication" }))
    const [plain] = await inspectDatabaseDefinitions({ projectRoot: rootDir, rootDir })
    expect(plain?.fields.map(field => field.label)).not.toContain("Read replication")
  })
})

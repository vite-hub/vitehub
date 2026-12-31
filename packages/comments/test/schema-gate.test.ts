import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createClient } from "@libsql/client"
import { drizzle } from "drizzle-orm/libsql"
import { H3 } from "h3"
import { afterEach, describe, expect, it, vi } from "vitest"

import { connectDatabase } from "../src/runtime/connect/node.ts"
import { defineComments } from "../src/index.ts"
import { installComments } from "../src/install.ts"
import { commentsSchemaGate, migrateComments } from "../src/migrate.ts"
import { createCommentsHandler } from "../src/runtime/handler.ts"
import { ada } from "./harness.ts"

import type { CommentsDatabase } from "../src/operations-core/store.ts"

const directories: string[] = []

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { force: true, recursive: true })
})

describe("a Database that Comments opens itself", () => {
  it("creates the tables of an empty Database", async () => {
    const directory = await mkdtemp(join(tmpdir(), "comments-schema-"))
    directories.push(directory)
    const database = connectDatabase(`file:${join(directory, "new.sqlite")}`, { name: "comments" }) as unknown as CommentsDatabase
    const comments = defineComments({ authorize: () => true })
    installComments(comments, { database, schema: "comments" })
    const [, created] = await comments.create({ page: "/", body: "First", author: ada })
    expect(created?.n).toBe(1)
  })

  it("creates the tables for calls that start together", async () => {
    const directory = await mkdtemp(join(tmpdir(), "comments-schema-"))
    directories.push(directory)
    const database = connectDatabase(`file:${join(directory, "new.sqlite")}`, { name: "comments" }) as unknown as CommentsDatabase
    const comments = defineComments({ authorize: () => true })
    installComments(comments, { database, schema: "comments" })
    const results = await Promise.all([comments.list(), comments.list(), comments.list()])
    expect(results.map(([error]) => error)).toEqual([undefined, undefined, undefined])
  })
})

describe("a Database that the app migrates", () => {
  it("fails with COMMENTS_R0019 until the tables exist, then works without a restart", async () => {
    const client = createClient({ url: ":memory:" })
    const database = drizzle({ client }) as unknown as CommentsDatabase
    const comments = defineComments({ authorize: () => true })
    installComments(comments, { database })
    const failure = await comments.list().then(() => undefined, (error: unknown) => error)
    expect(failure).toMatchObject({ code: "COMMENTS_R0019", status: 503 })

    await migrateComments(database)
    const [error, threads] = await comments.list()
    expect(error).toBeUndefined()
    expect(threads).toEqual([])
    client.close()
  })

  it("answers the overlay API with the diagnostic and status 503", async () => {
    const client = createClient({ url: ":memory:" })
    const comments = defineComments({ authorize: () => true })
    installComments(comments, { database: drizzle({ client }) as unknown as CommentsDatabase })
    const app = new H3().all("/_vitehub/comments/**", createCommentsHandler({ comments, realtime: false }))
    const response = await app.fetch(new Request("http://site.test/_vitehub/comments/threads?page=/"))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: { code: "COMMENTS_R0019" } })
    client.close()
  })

  it("rejects a database without batch() or transaction()", async () => {
    await expect(migrateComments({})).rejects.toMatchObject({ code: "COMMENTS_MIGRATION_DATABASE_UNSUPPORTED" })
  })

  it("reads the tables once when they are current", async () => {
    const client = createClient({ url: ":memory:" })
    const { commentsMigration } = await import("./harness.ts")
    await client.executeMultiple(commentsMigration)
    const execute = vi.spyOn(client, "execute")
    const comments = defineComments({ authorize: () => true })
    installComments(comments, { database: drizzle({ client }) as unknown as CommentsDatabase })
    await comments.list()
    await comments.list()
    expect(execute.mock.calls.filter(([query]) => String(Reflect.get(Object(query), "sql") ?? query).includes("pragma_table_info"))).toHaveLength(1)
    client.close()
  })

  it("reads the tables again when the read of a request that ended never settles", async () => {
    let reads = 0
    const ready = commentsSchemaGate({ all: () => reads++ === 0 ? new Promise<never>(() => {}) : [{ name: "id" }] }, "app")
    void ready()
    const later = await Promise.race([ready().then(() => "ready"), new Promise(resolve => setTimeout(resolve, 200, "blocked"))])
    expect(later).toBe("ready")
  })

  it("throws a Database failure of list() and does not call it invalid input", async () => {
    const database = { all: () => Promise.reject(new Error("The Database is not reachable.")) } as unknown as CommentsDatabase
    const comments = defineComments({ authorize: () => true })
    installComments(comments, { database })
    await expect(comments.list()).rejects.toThrow("The Database is not reachable.")
  })
})

import { setImmediate } from "node:timers/promises"

import { defineRelations } from "drizzle-orm"
import { drizzle } from "drizzle-orm/node-sqlite"
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from "vitest"

import { withSqliteBatch } from "../src/index.ts"
import { afterBatchCommit } from "../src/runtime/after-commit.ts"

import type { StatementResultingChanges } from "node:sqlite"
import type { BatchItem } from "drizzle-orm/batch"

const notes = sqliteTable("notes", { id: integer().primaryKey(), title: text().notNull() })
const note = { id: 1, title: "first" }

function open() {
  const db = withSqliteBatch(drizzle({ relations: defineRelations({ notes }) }))
  onTestFinished(() => db.$client.close())
  db.run("create table notes (id integer primary key, title text not null)")
  return db
}

describe("withSqliteBatch()", () => {
  it("returns each query's result in order on the same connection", async () => {
    const db = open()
    const [write, rows, updated, found] = await db.batch([
      db.insert(notes).values(note),
      db.select({ title: notes.title }).from(notes),
      db.update(notes).set({ title: "second" }).returning({ id: notes.id }),
      db.query.notes.findFirst(),
    ])
    expectTypeOf(write).toEqualTypeOf<StatementResultingChanges>()
    expectTypeOf(rows).toEqualTypeOf<Array<{ title: string }>>()
    expectTypeOf(updated).toEqualTypeOf<Array<{ id: number }>>()
    expectTypeOf(found).toEqualTypeOf<typeof note | undefined>()
    expect(write.changes).toBe(1)
    expect(rows).toEqual([{ title: "first" }])
    expect(updated).toEqual([{ id: 1 }])
    expect(found).toEqual({ id: 1, title: "second" })
  })

  it("uses the batch connection without changing the original query", async () => {
    const db = open()
    const other = open()
    const insert = other.insert(notes).values(note)
    await db.batch([insert])
    expect(db.select().from(notes).all()).toEqual([note])
    expect(other.select().from(notes).all()).toEqual([])
    insert.run()
    expect(other.select().from(notes).all()).toEqual([note])
  })

  it("rolls back earlier writes and drops their hooks on failure", async () => {
    const db = open()
    const hook = vi.fn()
    const first = afterBatchCommit(db.insert(notes).values(note), hook)
    await expect(db.batch([first, db.insert(notes).values(note)])).rejects.toThrow()
    expect(db.select().from(notes).all()).toEqual([])
    expect(hook).not.toHaveBeenCalled()
  })

  it("waits for statement hooks after committing the whole batch", async () => {
    const db = open()
    const committed: string[] = []
    const first = afterBatchCommit(db.insert(notes).values(note), async () => {
      const rows = db.transaction(tx => tx.select().from(notes).all())
      await setImmediate()
      committed.push(...rows.map(row => row.title))
    })
    await db.batch([first, db.update(notes).set({ title: "second" })])
    expect(committed).toEqual(["second"])
  })

  it("rejects a batch inside an open transaction and leaves the outer rollback in charge", async () => {
    const db = open()
    const hook = vi.fn()
    let pending: Promise<unknown> | undefined
    expect(() => db.transaction((tx) => {
      pending = withSqliteBatch(tx).batch([afterBatchCommit(tx.insert(notes).values(note), hook)])
      tx.insert(notes).values({ id: 2, title: "outer" }).run()
      tx.rollback()
    })).toThrow()
    await expect(pending).rejects.toThrow()
    expect(db.select().from(notes).all()).toEqual([])
    expect(hook).not.toHaveBeenCalled()
  })

  it("skips the transaction for an empty list", async () => {
    const db = open()
    const run = vi.spyOn(db, "run")
    const queries: BatchItem<"sqlite">[] = []
    const results = await db.batch(queries)
    expectTypeOf(results).toEqualTypeOf<unknown[]>()
    expect(results).toEqual([])
    expect(run).not.toHaveBeenCalled()
  })
})

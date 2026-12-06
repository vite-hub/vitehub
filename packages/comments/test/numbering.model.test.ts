import { randomUUID } from "node:crypto"

import { PGlite } from "@electric-sql/pglite"
import { eq, sql } from "drizzle-orm"
import { drizzle as drizzlePglite } from "drizzle-orm/pglite"
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js"
import fc from "fast-check"
import postgres from "postgres"
import { afterAll, describe, expect, it, vi } from "vitest"

import { connectDatabase } from "../../database/src/connect/node.ts"
import { trackPostgresTransactionScopes } from "../../database/src/runtime/postgres-transaction.ts"
import { propertyRuns } from "../../internal/test-utils/property.ts"
import { defineComments, defineCommentSubject } from "../src/index.ts"
import { installComments } from "../src/install.ts"
import { commentCounters } from "../src/operations-core/database.ts"
import { commentsPostgresSchema } from "../src/operations-core/database/postgres.ts"
import { commentsTables } from "../src/tables.ts"
import { ada, commentsMigration, createDatabase, grace } from "./harness.ts"

import type { Comments } from "../src/index.ts"
import type { CommentsDatabase, CommentsTables } from "../src/operations-core/store.ts"
import type { CommentThread } from "../src/types.ts"

vi.setConfig({ hookTimeout: 120_000, testTimeout: 3_600_000 })

const optInRuns = Boolean(process.env.VITEHUB_PROPERTY_RUNS?.trim())
const runs = (fast: number) => {
  const configured = propertyRuns()
  return { ...configured, numRuns: optInRuns ? configured.numRuns : fast }
}

const process_ = randomUUID().slice(0, 8)
const subjects = [defineCommentSubject({ kind: "doc", scope: id => `doc:${id.split("@")[0]}` })]
const authors = [ada, grace] as const
const keys = ["k0", "k1", "k2"] as const

const postgresTables = commentsTables
  .filter(statement => !statement.includes("forge"))
  .map(statement => statement.replaceAll("`", "\"").replaceAll(" integer", " bigint"))

interface Installed {
  database: CommentsDatabase
  postgres: boolean
}

interface Driver {
  name: string
  open: () => Promise<Installed>
  close?: () => Promise<void>
}

const postgresUrl = process.env.VITEHUB_TEST_POSTGRES_URL
const postgresClient = postgresUrl ? postgres(postgresUrl, { max: 4, onnotice: () => {} }) : undefined
let pglite: PGlite | undefined

const drivers: Driver[] = [
  { name: "libsql", open: async () => ({ database: await createDatabase(), postgres: false }) },
  {
    name: "node:sqlite",
    open: async () => {
      const database = connectDatabase("file::memory:")
      for (const statement of commentsMigration.split(";\n").filter(Boolean)) await database.run(sql.raw(statement))
      return { database: database as unknown as CommentsDatabase, postgres: false }
    },
  },
  {
    name: "pglite",
    open: async () => {
      pglite ??= new PGlite()
      for (const statement of postgresTables) await pglite.exec(statement)
      return { database: drizzlePglite({ client: pglite }) as unknown as CommentsDatabase, postgres: true }
    },
  },
  ...(postgresClient
    ? [{
        name: "postgres",
        open: async () => {
          const database = drizzlePostgres({ client: postgresClient })
          for (const statement of postgresTables) await database.execute(sql.raw(statement))
          return { database: database as unknown as CommentsDatabase, postgres: true }
        },
      }]
    : []),
]

afterAll(async () => {
  await pglite?.close()
  await postgresClient?.end()
})

const postgresNumberingTables = {
  commentCounters: commentsPostgresSchema.vitehubCommentCounters,
  commentMessages: commentsPostgresSchema.vitehubCommentMessages,
  commentThreads: commentsPostgresSchema.vitehubCommentThreads,
} as unknown as CommentsTables

function install(target: Installed): Comments {
  const comments = defineComments({ subjects })
  if (!target.postgres) {
    installComments(comments, { database: target.database })
    return comments
  }
  installComments(comments, { database: target.database, dialect: "postgresql", tables: postgresNumberingTables })
  return comments
}

interface Create {
  kind: "create"
  doc: number
  version: number
  author: number
  key: number | undefined
}

type Round =
  | { kind: "creates", creates: Create[] }
  | { kind: "remove", doc: number, pick: number }
  | { kind: "removeScope", doc: number }
  | { kind: "restart" }

const create: fc.Arbitrary<Create> = fc.record({
  kind: fc.constant("create"),
  doc: fc.nat({ max: 1 }),
  version: fc.nat({ max: 1 }),
  author: fc.nat({ max: 1 }),
  key: fc.option(fc.nat({ max: keys.length - 1 }), { nil: undefined }),
})

const round: fc.Arbitrary<Round> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("creates"), creates: fc.array(create, { minLength: 1, maxLength: 6 }) }), weight: 6 },
  { arbitrary: fc.record({ kind: fc.constant("remove"), doc: fc.nat({ max: 1 }), pick: fc.nat({ max: 7 }) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("removeScope"), doc: fc.nat({ max: 1 }) }), weight: 1 },
  { arbitrary: fc.constant({ kind: "restart" as const }), weight: 1 },
)

interface Live {
  id: string
  n: number
  author: string
  subject: string
  key: string | undefined
}

interface ScopeModel {
  issued: number
  live: Live[]
}

let place = 0

async function check(driver: Driver, rounds: Round[]) {
  const target = await driver.open()
  const run = `${process_}-${driver.name}-${place++}`
  const docs = [`${run}a`, `${run}b`]
  const scopeOf = (doc: number) => `doc:${docs[doc]}`
  const model: ScopeModel[] = [{ issued: 0, live: [] }, { issued: 0, live: [] }]
  let comments = install(target)

  for (const step of rounds) {
    if (step.kind === "restart") {
      comments = install(target)
      continue
    }
    if (step.kind === "removeScope") {
      const [error, result] = await comments.removeScope(scopeOf(step.doc))
      expect(error).toBeUndefined()
      expect(result?.removed).toBe(model[step.doc]!.live.length)
      model[step.doc]!.live = []
      await compare(comments, scopeOf(step.doc), model[step.doc]!)
      continue
    }
    if (step.kind === "remove") {
      const scope = model[step.doc]!
      if (!scope.live.length) continue
      const gone = scope.live[step.pick % scope.live.length]!
      const [error] = await comments.remove(gone.id)
      expect(error).toBeUndefined()
      scope.live = scope.live.filter(thread => thread.id !== gone.id)
      await compare(comments, scopeOf(step.doc), scope)
      continue
    }

    const results = await Promise.all(step.creates.map(entry => comments.create({
      subject: { kind: "doc", id: `${docs[entry.doc]}@${entry.version}` },
      body: "A comment",
      author: authors[entry.author]!,
      ...(entry.key === undefined ? {} : { requestId: keys[entry.key] }),
    })))

    for (const doc of [0, 1]) {
      const scope = model[doc]!
      const added: Live[] = []
      const byKey = new Map<string, Array<{ entry: Create, error: { code: string } | undefined, thread: CommentThread | undefined }>>()
      step.creates.forEach((entry, index) => {
        if (entry.doc !== doc) return
        const [error, thread] = results[index]!
        const subject = `${docs[doc]}@${entry.version}`
        const author = authors[entry.author]!.id
        if (entry.key === undefined) {
          expect(error).toBeUndefined()
          added.push({ id: thread!.id, n: thread!.n, author, subject, key: undefined })
          return
        }
        const key = keys[entry.key]!
        const earlier = scope.live.find(live => live.key === key)
        if (earlier) {
          if (earlier.author === author && earlier.subject === subject) {
            expect(error).toBeUndefined()
            expect(thread!.id).toBe(earlier.id)
            expect(thread!.n).toBe(earlier.n)
          }
          else {
            expect(error?.code).toBe("COMMENTS_INVALID_INPUT")
          }
          return
        }
        const group = byKey.get(key) ?? []
        group.push({ entry, error, thread })
        byKey.set(key, group)
      })

      for (const [key, group] of byKey) {
        const ids = new Set(group.flatMap(result => result.thread ? [result.thread.id] : []))
        expect(ids.size).toBe(1)
        const winner = group.find(result => result.thread)!.thread!
        const author = winner.author.id
        const subject = winner.subject.id
        for (const result of group) {
          const same = authors[result.entry.author]!.id === author && `${docs[doc]}@${result.entry.version}` === subject
          if (same) {
            expect(result.error).toBeUndefined()
            expect(result.thread!.id).toBe(winner.id)
          }
          else {
            expect(result.error?.code).toBe("COMMENTS_INVALID_INPUT")
          }
        }
        added.push({ id: winner.id, n: winner.n, author, subject, key })
      }

      const numbers = added.map(thread => thread.n).sort((a, b) => a - b)
      expect(numbers).toEqual(numbers.map((_, index) => scope.issued + index + 1))
      scope.issued += added.length
      scope.live.push(...added)
      await compare(comments, scopeOf(doc), scope)
    }
  }
}

async function compare(comments: Comments, scope: string, model: ScopeModel) {
  const [error, threads] = await comments.list({ scope })
  expect(error).toBeUndefined()
  const listed = threads!.map(thread => [thread.n, thread.id] as const).sort((a, b) => a[0] - b[0])
  const expected = model.live.map(thread => [thread.n, thread.id] as const).sort((a, b) => a[0] - b[0])
  expect(listed).toEqual(expected)
  for (let n = 1; n <= model.issued + 1; n++) {
    const live = model.live.find(thread => thread.n === n)
    const [missing, found] = await comments.getByNumber(scope, n)
    if (live) expect(found?.id).toBe(live.id)
    else expect(missing?.code).toBe("COMMENTS_NOT_FOUND")
  }
}

describe.each(drivers)("thread numbers on $name", (driver) => {
  it("recovers a stale counter without filling a gap left by deletion", async () => {
    const target = await driver.open()
    const comments = install(target)
    const id = `${process_}-${driver.name}-stale`
    const input = { subject: { kind: "doc", id }, body: "A comment", author: ada }
    expect((await comments.create(input))[1]?.n).toBe(1)
    const [, second] = await comments.create(input)
    expect(second?.n).toBe(2)
    expect((await comments.create(input))[1]?.n).toBe(3)
    expect((await comments.remove(second!.id))[0]).toBeUndefined()

    const counters = target.postgres ? postgresNumberingTables.commentCounters : commentCounters
    await target.database.update(counters).set({ next: 1 }).where(eq(counters.scope, `doc:${id}`))

    const [error, next] = await comments.create(input)
    expect(error).toBeUndefined()
    expect(next?.n).toBe(4)
  })

  it("gives each scope unique numbers with no gaps and returns the first thread for a repeated requestId", async () => {
    await fc.assert(fc.asyncProperty(fc.array(round, { minLength: 1, maxLength: 8 }), rounds => check(driver, rounds)), runs(40))
  })
})

describe.skipIf(!postgresUrl)("first thread of a scope on Postgres at REPEATABLE READ", () => {
  it("creates both threads when two creates start a new scope at the same time", async () => {
    const client = postgres(postgresUrl!, { connection: { default_transaction_isolation: "repeatable read" }, max: 4, onnotice: () => {} })
    try {
      const database = drizzlePostgres({ client })
      for (const statement of postgresTables) await database.execute(sql.raw(statement))
      trackPostgresTransactionScopes(database)
      const comments = install({ database: database as unknown as CommentsDatabase, postgres: true })
      const doc = `rr-${randomUUID().slice(0, 8)}`
      // Hold each counter insert for a moment, so both creates have their snapshot before either one commits.
      await database.execute(sql.raw(`create or replace function vitehub_counter_barrier() returns trigger language plpgsql as $$ begin perform pg_sleep(0.5); return new; end $$`))
      await database.execute(sql.raw(`drop trigger if exists vitehub_counter_barrier on vitehub_comment_counters`))
      await database.execute(sql.raw(`create trigger vitehub_counter_barrier before insert on vitehub_comment_counters for each row when (new.scope = 'doc:${doc}') execute function vitehub_counter_barrier()`))
      const results = await Promise.all([ada, grace].map(author => comments.create({ subject: { kind: "doc", id: `${doc}@1` }, body: "A comment", author })))
      expect(results.map(([error]) => error)).toEqual([undefined, undefined])
      expect(results.map(([, thread]) => thread?.n).sort()).toEqual([1, 2])
    }
    finally {
      await client.unsafe("drop trigger if exists vitehub_counter_barrier on vitehub_comment_counters")
      await client.end()
    }
  })
})

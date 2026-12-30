import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import { expect, it, onTestFinished } from "vitest"

import createDatabaseKVDriver, { type KVSqlClient, type KVSqlParam } from "../src/runtime/database.ts"

const rows = 20_000
const rare = ["rare-1", "rare-2", "rare-\u{10FFFF}"]

function open(client: KVSqlClient) {
  const statements: { sql: string, params: KVSqlParam[] }[] = []
  const driver = createDatabaseKVDriver({ driver: "database", database: "default", namespace: "default" }, async () => ({
    ...client,
    query(sql, params) {
      statements.push({ sql, params })
      return client.query(sql, params)
    },
  }))
  return { driver, statements }
}

async function prefixStatements(client: KVSqlClient) {
  const { driver, statements } = open(client)
  await driver.setItems!([...rare, "rare.3"].map(key => ({ key, value: "1" })), {})
  if (client.dialect === "sqlite") await driver.getKeys("rare-", {})
  statements.length = 0
  expect((await driver.listKeys({ limit: 100, prefix: "rare-" })).keys).toEqual(rare)
  expect(await driver.getKeys("rare-", {})).toEqual(rare)
  await driver.clear!("rare-", {})
  expect(await driver.getKeys("rare", {})).toEqual(["rare.3"])
  return statements.slice(0, 3)
}

it("reads an existing table without a prefix index on a read-only Postgres connection", async () => {
  const pglite = new PGlite()
  onTestFinished(() => pglite.close())
  await pglite.exec(`
    create table vitehub_kv (namespace text, "key" text, value text, expires_at bigint, metadata text);
    insert into vitehub_kv (namespace, "key", value) values ('default', 'rare-1', '1');
    set default_transaction_read_only = on;
  `)
  const { driver } = open({ dialect: "postgresql", query: async (sql, params) => (await pglite.query<Record<string, unknown>>(sql, params)).rows })
  expect((await driver.listKeys({ limit: 10, prefix: "rare-" })).keys).toEqual(["rare-1"])
}, 30_000)

it("lists and clears a prefix longer than the JavaScript argument limit", async () => {
  const libsql = createClient({ url: ":memory:" })
  onTestFinished(() => libsql.close())
  const { driver } = open({ dialect: "sqlite", query: async (sql, args) => (await libsql.execute({ sql, args })).rows })
  const prefix = "a".repeat(200_000)
  expect((await driver.listKeys({ limit: 10, prefix })).keys).toEqual([])
  await driver.clear!(prefix, {})
})

it("keeps unrelated keys when listing and clearing a UTF-16LE SQLite prefix", async () => {
  const libsql = createClient({ url: ":memory:" })
  onTestFinished(() => libsql.close())
  await libsql.execute("pragma encoding = 'UTF-16le'")
  const { driver } = open({ dialect: "sqlite", query: async (sql, args) => (await libsql.execute({ sql, args })).rows })
  await driver.setItems!([{ key: "ax", value: "1" }, { key: "šx", value: "2" }], {})
  expect((await driver.listKeys({ limit: 10, prefix: "a" })).keys).toEqual(["ax"])
  await driver.clear!("a", {})
  expect(await driver.getKeys("", {})).toEqual(["šx"])
})

it("reads only the rows of a prefix without a trailing colon on SQLite", async () => {
  const libsql = createClient({ url: ":memory:" })
  onTestFinished(() => libsql.close())
  const client: KVSqlClient = { dialect: "sqlite", query: async (sql, args) => (await libsql.execute({ sql, args })).rows }
  await open(client).driver.hasItem("ready", {})
  await libsql.execute(`with recursive n(i) as (select 1 union all select i + 1 from n where i < ${rows}) insert into vitehub_kv (namespace, "key", value) select 'default', 'item:' || i, '1' from n`)

  for (const { sql, params } of await prefixStatements(client)) {
    const plan = (await client.query(`explain query plan ${sql}`, params)).map(row => String(row.detail)).join("\n")
    expect(plan).toContain("(namespace=? AND key>? AND key<?)")
  }
}, 30_000)

it.each([
  { collation: "", index: "vitehub_kv_pkey" },
  { collation: 'collate "POSIX"', index: "vitehub_kv_key_bytes" },
])("uses $index for Postgres prefix ranges on an earlier table", async ({ collation, index }) => {
  const pglite = new PGlite()
  onTestFinished(() => pglite.close())
  const client: KVSqlClient = { dialect: "postgresql", query: async (sql, params) => (await pglite.query<Record<string, unknown>>(sql, params)).rows }
  await pglite.exec(`
    create table vitehub_kv (namespace text not null, "key" text ${collation} not null, value text not null, expires_at bigint, metadata text, primary key (namespace, "key"));
    create index vitehub_kv_expires_at on vitehub_kv (expires_at);
    insert into vitehub_kv (namespace, "key", value) select 'default', 'item:' || i, '1' from generate_series(1, ${rows}) i;
  `)

  const first = open(client)
  await first.driver.hasItem("ready", {})
  expect(first.statements).toHaveLength(4)
  const indexes = await client.query("select indexdef from pg_indexes where indexname = 'vitehub_kv_key_bytes'", [])
  expect(indexes).toEqual(collation ? [
    { indexdef: `CREATE INDEX vitehub_kv_key_bytes ON public.vitehub_kv USING btree (namespace, key COLLATE "C")` },
  ] : [])
  const second = open(client)
  await second.driver.hasItem("ready", {})
  expect(second.statements).toHaveLength(3)

  const keys = ["é:Z", "é:a", "é:\uD7FF", "é:\uE000", "é:😀", "é:\u{10FFFF}"]
  await second.driver.setItems!([...keys, "é;", "ê:"].map(key => ({ key, value: "1" })), {})
  const page = await second.driver.listKeys({ prefix: "é:", limit: 3 })
  expect(page.keys).toEqual(keys.slice(0, 3))
  expect((await second.driver.listKeys({ prefix: "é:", limit: 3, cursor: page.cursor })).keys).toEqual(keys.slice(3))
  await second.driver.clear!("é:", {})
  expect(await second.driver.getKeys("é", {})).toEqual(["é;"])

  await pglite.exec("analyze vitehub_kv")
  for (const { sql, params } of await prefixStatements(client)) {
    const plan = (await client.query(`explain (analyze, timing off, summary off) ${sql}`, params)).map(row => String(row["QUERY PLAN"])).join("\n")
    expect(plan).toContain(index)
    expect(plan).toMatch(/Index Cond: .*>= .*< /)
    expect(plan).not.toContain("Rows Removed by Filter")
  }
}, 30_000)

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

/** The statements of a list, a full key read and a clear of `rare-`, a prefix that 3 of the 20,004 keys have. */
async function prefixStatements(client: KVSqlClient) {
  const { driver, statements } = open(client)
  await driver.setItems!([...rare, "rare.3"].map(key => ({ key, value: "1" })), {})
  statements.length = 0
  expect((await driver.listKeys({ limit: 100, prefix: "rare-" })).keys).toEqual(rare)
  expect(await driver.getKeys("rare-", {})).toEqual(rare)
  await driver.clear!("rare-", {})
  expect(await driver.getKeys("rare", {})).toEqual(["rare.3"])
  return statements.slice(0, 3)
}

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
})

it("reads only the rows of a prefix on Postgres, and adds the index to a table from an earlier version", async () => {
  const pglite = new PGlite()
  onTestFinished(() => pglite.close())
  const client: KVSqlClient = { dialect: "postgresql", query: async (sql, params) => (await pglite.query<Record<string, unknown>>(sql, params)).rows }
  await pglite.exec(`
    create table vitehub_kv (namespace text not null, "key" text not null, value text not null, expires_at bigint, metadata text, primary key (namespace, "key"));
    create index vitehub_kv_expires_at on vitehub_kv (expires_at);
    insert into vitehub_kv (namespace, "key", value) select 'default', 'item:' || i, '1' from generate_series(1, ${rows}) i;
  `)

  const first = open(client)
  await first.driver.hasItem("ready", {})
  expect(first.statements).toHaveLength(3)
  expect(await client.query("select indexdef from pg_indexes where indexname = 'vitehub_kv_key_bytes'", [])).toEqual([
    { indexdef: `CREATE INDEX vitehub_kv_key_bytes ON public.vitehub_kv USING btree (namespace, key COLLATE "C")` },
  ])
  const second = open(client)
  await second.driver.hasItem("ready", {})
  expect(second.statements).toHaveLength(2)

  await pglite.exec("analyze vitehub_kv")
  for (const { sql, params } of await prefixStatements(client)) {
    const plan = (await client.query(`explain (analyze, timing off, summary off) ${sql}`, params)).map(row => String(row["QUERY PLAN"])).join("\n")
    expect(plan).toContain("vitehub_kv_key_bytes")
    expect(plan).not.toContain("Rows Removed by Filter")
  }
})

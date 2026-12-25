import postgres from "postgres"
import { afterAll, describe, expect, it, onTestFinished } from "vitest"

import createDatabaseKVDriver, { type KVSqlClient } from "../src/runtime/database.ts"

const url = process.env.VITEHUB_TEST_POSTGRES_URL
const admin = url ? postgres(url, { max: 2, onnotice: () => {} }) : undefined

afterAll(async () => {
  await admin?.end()
})

function open(connection: ReturnType<typeof postgres>) {
  const client: KVSqlClient = { dialect: "postgresql", query: async (sql, params) => await connection.unsafe(sql, params) }
  return createDatabaseKVDriver({ driver: "database", database: "default", namespace: "default" }, async () => client)
}

const prefixIndexes = async () => (await admin!`select indexdef from pg_indexes where tablename = 'vitehub_kv' and indexname = 'vitehub_kv_key_bytes'`).length

describe.skipIf(!url)("database KV on a Postgres table from an earlier version", { timeout: 60_000 }, () => {
  async function earlierTable() {
    await admin!.unsafe(`
      drop table if exists vitehub_kv;
      create table vitehub_kv (namespace text not null, "key" text not null, value text not null, expires_at bigint, metadata text, primary key (namespace, "key"));
      create index vitehub_kv_expires_at on vitehub_kv (expires_at);
      insert into vitehub_kv (namespace, "key", value) values ('default', 'rare-1', '1'), ('default', 'rare-2', '1'), ('default', 'other', '1');
    `)
  }

  it("builds the prefix index once when two servers start together", async () => {
    await earlierTable()
    const connections = [postgres(url!, { max: 1, onnotice: () => {} }), postgres(url!, { max: 1, onnotice: () => {} })]
    onTestFinished(async () => { await Promise.all(connections.map(connection => connection.end())) })
    const lists = await Promise.all(connections.map(connection => open(connection).listKeys({ limit: 10, prefix: "rare-" })))
    expect(lists.map(page => page.keys)).toEqual([["rare-1", "rare-2"], ["rare-1", "rare-2"]])
    expect(await prefixIndexes()).toBe(1)
  })

  it("keeps working without the index when the app role does not own the table", async () => {
    await earlierTable()
    const role = `kv_reader_${Date.now()}`
    await admin!.unsafe(`create role ${role} login password 'pw'; grant select, insert, update, delete on vitehub_kv to ${role}`)
    onTestFinished(async () => { await admin!.unsafe(`drop owned by ${role}; drop role ${role}`) })
    const guest = new URL(url!)
    guest.username = role
    guest.password = "pw"
    const connection = postgres(guest.href, { max: 1, onnotice: () => {} })
    onTestFinished(() => connection.end())
    const driver = open(connection)

    expect((await driver.listKeys({ limit: 10, prefix: "rare-" })).keys).toEqual(["rare-1", "rare-2"])
    await driver.clear!("rare-", {})
    expect(await driver.getKeys("", {})).toEqual(["other"])
    expect(await prefixIndexes()).toBe(0)
  })
})

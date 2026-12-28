import { randomUUID } from "node:crypto"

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

function connect(address: string, schema?: string) {
  const connection = postgres(address, { max: 1, onnotice: () => {}, ...schema ? { connection: { search_path: schema } } : {} })
  onTestFinished(() => connection.end())
  return connection
}

describe.skipIf(!url)("database KV on a Postgres table from an earlier version", { timeout: 60_000 }, () => {
  async function earlierTable() {
    const schema = `kv_upgrade_${randomUUID().replaceAll("-", "")}`
    await admin!.unsafe(`
      create schema ${schema};
      create table ${schema}.vitehub_kv (namespace text not null, "key" text collate "POSIX" not null, value text not null, expires_at bigint, metadata text, primary key (namespace, "key"));
      create index vitehub_kv_expires_at on ${schema}.vitehub_kv (expires_at);
      insert into ${schema}.vitehub_kv (namespace, "key", value) values ('default', 'rare-1', '1'), ('default', 'rare-2', '1'), ('default', 'other', '1');
    `)
    onTestFinished(async () => { await admin!.unsafe(`drop schema ${schema} cascade`) })
    const prefixIndexes = async () => (await admin!`select 1 from pg_indexes where schemaname = ${schema} and indexname = 'vitehub_kv_key_bytes'`).length
    return { schema, prefixIndexes }
  }

  it("builds the prefix index once when two servers start together", async () => {
    const { schema, prefixIndexes } = await earlierTable()
    const connections = [connect(url!, schema), connect(url!, schema)]
    const lists = await Promise.all(connections.map(connection => open(connection).listKeys({ limit: 10, prefix: "rare-" })))
    expect(lists.map(page => page.keys)).toEqual([["rare-1", "rare-2"], ["rare-1", "rare-2"]])
    expect(await prefixIndexes()).toBe(1)
  })

  it("keeps working without the index when the app role does not own the table", async () => {
    const { schema, prefixIndexes } = await earlierTable()
    const role = `kv_reader_${randomUUID().replaceAll("-", "")}`
    await admin!.unsafe(`create role ${role} login password 'pw'; grant usage on schema ${schema} to ${role}; grant select, insert, update, delete on ${schema}.vitehub_kv to ${role}`)
    onTestFinished(async () => { await admin!.unsafe(`drop owned by ${role}; drop role ${role}`) })
    const guest = new URL(url!)
    guest.username = role
    guest.password = "pw"
    const driver = open(connect(guest.href, schema))

    expect((await driver.listKeys({ limit: 10, prefix: "rare-" })).keys).toEqual(["rare-1", "rare-2"])
    await driver.clear!("rare-", {})
    expect(await driver.getKeys("", {})).toEqual(["other"])
    expect(await prefixIndexes()).toBe(0)
  })
})

describe.skipIf(!url)("database KV with Postgres database locales and encodings", { timeout: 60_000 }, () => {
  it("keeps unrelated WIN1252 keys between the Unicode prefix bounds", async (context) => {
    const name = `kv_win1252_${randomUUID().replaceAll("-", "")}`
    try {
      await admin!.unsafe(`create database ${name} template template0 encoding 'WIN1252' locale 'C' locale_provider libc`)
    }
    catch {
      context.skip()
    }
    onTestFinished(async () => { await admin!.unsafe(`drop database ${name} with (force)`) })
    const address = new URL(url!)
    address.pathname = `/${name}`
    const driver = open(connect(address.href))
    await driver.setItems!([{ key: "Œx", value: "1" }, { key: "“x", value: "2" }], {})
    expect((await driver.listKeys({ limit: 10, prefix: "Œ" })).keys).toEqual(["Œx"])
    await driver.clear!("Œ", {})
    expect(await driver.getKeys("", {})).toEqual(["“x"])
  })

  it("pages keys in the order of the database even when its libc locale is C.UTF-8", async (context) => {
    const name = `kv_icu_${randomUUID().replaceAll("-", "")}`
    try {
      await admin!.unsafe(`create database ${name} template template0 encoding 'UTF8' locale 'C.UTF-8' locale_provider icu icu_locale 'en-US'`)
    }
    catch {
      context.skip()
    }
    onTestFinished(async () => { await admin!.unsafe(`drop database ${name} with (force)`) })
    const address = new URL(url!)
    address.pathname = `/${name}`
    const driver = open(connect(address.href))
    await driver.setItems!([{ key: "p:Z", value: "1" }, { key: "p:a", value: "1" }, { key: "Z", value: "1" }, { key: "a", value: "1" }], {})

    for (const prefix of [undefined, "p:"]) {
      const seen: string[] = []
      let cursor: string | undefined
      do {
        const page = await driver.listKeys({ limit: 1, prefix, ...cursor === undefined ? {} : { cursor } })
        seen.push(...page.keys)
        cursor = page.cursor
      } while (cursor)
      expect(seen).toEqual(prefix ? ["p:a", "p:Z"] : ["a", "p:a", "p:Z", "Z"])
    }
  })
})

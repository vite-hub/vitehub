import { PGlite } from "@electric-sql/pglite"
import { createClient } from "@libsql/client"
import fc from "fast-check"
import { expect, it, onTestFinished } from "vitest"

import { propertyRuns } from "../../internal/test-utils/property.ts"
import createDatabaseKVDriver, { type KVSqlClient, type KVSqlParam } from "../src/runtime/database.ts"

// Code points next to each UTF-8 length change, the surrogate gap and the last code point, plus SQL pattern characters.
const units = ["a", "b", "A", " ", "-", ":", ";", "%", "_", "\u007F", "\u0080", "é", "é", "߿", "ࠀ", "퟿", "", "�", "￿", "\u{10000}", "\u{1F600}", "\u{10FFFE}", "\u{10FFFF}"]
const text = fc.array(fc.constantFrom(...units), { minLength: 1, maxLength: 4 }).map(parts => parts.join(""))
const cases = fc.record({
  keys: fc.uniqueArray(text, { minLength: 1, maxLength: 12 }),
  limit: fc.integer({ min: 1, max: 4 }),
  prefix: fc.oneof(text, fc.tuple(text, fc.integer({ min: 1, max: 4 })).map(([key, length]) => [...key].slice(0, length).join(""))),
  shared: fc.boolean(),
})

async function sqlite(): Promise<KVSqlClient> {
  const client = createClient({ url: ":memory:" })
  onTestFinished(() => client.close())
  return { dialect: "sqlite", query: async (sql, args) => (await client.execute({ sql, args })).rows }
}

async function postgres(): Promise<KVSqlClient> {
  const client = new PGlite()
  onTestFinished(() => client.close())
  return { dialect: "postgresql", query: async (sql, params) => (await client.query<Record<string, unknown>>(sql, params)).rows }
}

it.each([["SQLite", sqlite], ["Postgres", postgres]] as const)("lists, pages and clears a prefix on %s as the substr filter did", async (_name, open) => {
  const client = await open()
  const parameter = (index: number) => client.dialect === "postgresql" ? `$${index}` : "?"
  let run = 0
  await fc.assert(fc.asyncProperty(cases, async ({ keys, limit, prefix, shared }) => {
    const namespace = `run-${run++}`
    const driver = createDatabaseKVDriver({ driver: "database", database: "default", namespace }, async () => client)
    // Half of the keys start with the prefix, so the range has rows inside it and on both sides.
    const stored = shared ? [...new Set(keys.map((key, index) => index % 2 ? key : prefix + key))] : keys
    await driver.setItems!(stored.map(key => ({ key, value: "1" })), {})
    const select = async (filter: string, params: KVSqlParam[]) => {
      const rows = await client.query(`select "key" from vitehub_kv where namespace = ${parameter(1)}${filter} order by "key"`, [namespace, ...params])
      return rows.map(row => String(row.key))
    }
    const expected = await select(` and substr("key", 1, ${parameter(2)}) = ${parameter(3)}`, [[...prefix].length, prefix])
    const all = await select("", [])

    expect(await driver.getKeys(prefix, {})).toEqual(expected)
    const paged: string[] = []
    let cursor: string | undefined
    do {
      const page = await driver.listKeys({ cursor, limit, prefix })
      paged.push(...page.keys)
      cursor = page.cursor
    } while (cursor)
    expect(paged).toEqual(expected)

    await driver.clear!(prefix, {})
    expect(await select("", [])).toEqual(all.filter(key => !expected.includes(key)))
    await driver.clear!("", {})
  }), propertyRuns())
})

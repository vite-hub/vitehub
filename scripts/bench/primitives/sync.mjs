import { resolve } from "node:path"

import { compareOptions, importFrom, loadVariants, printGain } from "./compare.mjs"
import { measure, parseBenchArgs, report } from "./harness.mjs"

const args = parseBenchArgs(compareOptions)
const out = args.out ? resolve(args.out) : undefined
const load = name => importFrom("packages/sync", name)
const { createClient } = await load("@libsql/client")
const { drizzle } = await load("drizzle-orm/libsql")
const { integer, sqliteTable, text } = await load("drizzle-orm/sqlite-core")
const runtimes = await loadVariants("packages/sync", "runtime.ts", args.baseline)
const defines = await loadVariants("packages/sync", "define.ts", args.baseline)
const databases = await loadVariants("packages/sync", "database.ts", args.baseline)

const origin = "https://app.test"
const todos = sqliteTable("todos", {
  id: text("id").primaryKey(),
  ownerId: text("owner_id").notNull(),
  title: text("title").notNull(),
  done: integer("done", { mode: "boolean" }).notNull().default(false),
})

function ok(label) {
  return (value) => {
    if (value === undefined || value === false || value === null) throw new Error(`${label} returned ${String(value)}`)
  }
}

const results = []
for (const n of args.sizes) {
  const client = createClient({ url: ":memory:" })
  await client.executeMultiple(`${[...databases.vitehub.syncTables, "CREATE TABLE `todos` (`id` text PRIMARY KEY NOT NULL, `owner_id` text NOT NULL, `title` text NOT NULL, `done` integer DEFAULT 0 NOT NULL)"].join(";\n")};`)
  let statements = 0
  const counted = new Proxy(client, {
    get(target, property) {
      if (property === "execute" || property === "batch") {
        return async (...input) => {
          statements++
          return await target[property](...input)
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  const db = drizzle({ client: counted })
  const services = {
    db,
    now: () => Date.now(),
    identify: async (request) => {
      const id = request.headers.get("x-user")
      return id ? { user: { id }, session: null } : null
    },
  }
  const definitions = Object.fromEntries(Object.entries(defines).map(([label, module]) => [label, module.defineSync({ table: todos, where: ({ user }) => user ? { ownerId: user.id } : false, write: true })]))
  const call = (label, request) => runtimes[label].handleSyncRequest("todos", definitions[label], request, services)
  const route = new URL("/_vitehub/sync/todos", origin)
  const pull = async (label, user, query = {}) => {
    const url = new URL(route)
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))
    const response = await call(label, new Request(url, { headers: { "x-user": user } }))
    if (response.status !== 200) throw new Error(`pull ${response.status}`)
    return await response.json()
  }
  await pull("vitehub", "big")
  const rows = (owner, total, offset = 0) => Array.from({ length: total }, (_, index) => ({ id: `${owner}-${offset + index}`, ownerId: owner, title: `todo ${offset + index}`, done: false }))
  for (let offset = 0; offset < n; offset += 500) await db.insert(todos).values(rows("big", Math.min(500, n - offset), offset))
  await db.insert(todos).values(rows("small", 10))
  const held = {}
  for (const label of Object.keys(runtimes)) {
    for (const user of ["big", "small"]) {
      const first = await pull(label, user, { paged: 1 })
      held[`${label}:${user}`] = { account: first.account, cursor: first.cursor, scope: first.scope.id, version: first.version }
    }
  }
  const fresh = async (label, user) => {
    const first = await pull(label, user)
    return { cursor: first.cursor, scope: first.scope.id, version: first.version }
  }
  let sequence = 0
  const push = async (label, user, mutations) => {
    const state = held[`${label}:${user}`]
    const response = await call(label, new Request(route, {
      body: JSON.stringify({ ...state, mutations, paged: true }),
      headers: { "content-type": "application/json", origin, "x-user": user },
      method: "POST",
    }))
    if (response.status !== 200) throw new Error(`push ${response.status} ${await response.text()}`)
    const body = await response.json()
    if (body.results.some(result => result.status !== "applied")) throw new Error(`push ${JSON.stringify(body.results)}`)
    state.cursor = body.pull.cursor
    return body
  }
  const heads = {}
  for (const label of Object.keys(runtimes)) heads[label] = await fresh(label, "big")
  const pick = index => (index * 7919) % n
  const cases = {
    "pull first page, big scope": {
      raw: async () => (await counted.batch([
        { sql: "select floor from vitehub_sync_state where table_name = ?", args: ["todos"] },
        { sql: "select max(seq) from vitehub_sync_changes where table_name = ?", args: ["todos"] },
        { sql: "select id, owner_id, title, done from todos where owner_id = ? order by id limit 101", args: ["big"] },
      ], "read"))[2].rows,
      vitehub: label => async () => await pull(label, "big", { paged: 1 }),
    },
    "pull first page, small scope": {
      raw: async () => (await counted.execute({ sql: "select id, owner_id, title, done from todos where owner_id = ? order by id limit 101", args: ["small"] })).rows,
      vitehub: label => async () => await pull(label, "small", { paged: 1 }),
    },
    "pull nothing new": {
      raw: async () => (await counted.execute({ sql: "select seq, key, op from vitehub_sync_changes where table_name = ? and seq > ? order by seq limit 101", args: ["todos", 1e12] })).rows.length + 1,
      vitehub: label => async () => await pull(label, "big", { cursor: heads[label].cursor, paged: 1, scope: heads[label].scope, version: heads[label].version }),
    },
    "push insert": {
      raw: async () => await counted.execute({ sql: "insert into todos (id, owner_id, title, done) values (?, ?, ?, 0)", args: [`raw-${sequence++}`, "big", "raw"] }),
      vitehub: label => async () => await push(label, "big", [{ id: `ins-${label}-${sequence++}`, op: "insert", value: { id: `new-${label}-${sequence}`, ownerId: "big", title: "new" } }]),
    },
    "push update": {
      raw: async index => await counted.execute({ sql: "update todos set title = ? where id = ?", args: [`raw ${index}`, `big-${pick(index)}`] }),
      vitehub: label => async index => await push(label, "big", [{ id: `upd-${label}-${sequence++}`, key: `big-${pick(index)}`, op: "update", patch: { title: `edit ${index}` } }]),
    },
    "push delete and insert, 10 mutations": {
      raw: async () => await counted.batch(Array.from({ length: 10 }, () => ({ sql: "insert into todos (id, owner_id, title, done) values (?, ?, ?, 0)", args: [`raw10-${sequence++}`, "big", "raw"] })), "write"),
      vitehub: label => async () => await push(label, "big", Array.from({ length: 10 }, () => ({ id: `ten-${label}-${sequence++}`, op: "insert", value: { id: `ten-row-${label}-${sequence}`, ownerId: "big", title: "new" } }))),
    },
    "push small scope insert": {
      raw: async () => await counted.execute({ sql: "insert into todos (id, owner_id, title, done) values (?, ?, ?, 0)", args: [`rawsm-${sequence++}`, "small", "raw"] }),
      vitehub: label => async () => await push(label, "small", [{ id: `sm-${label}-${sequence++}`, op: "insert", value: { id: `sm-row-${label}-${sequence}`, ownerId: "small", title: "new" } }]),
    },
  }
  for (const [name, spec] of Object.entries(cases)) {
    const variants = { raw: spec.raw }
    for (const label of Object.keys(runtimes)) variants[label] = spec.vitehub(label)
    const counter = { reset: () => { statements = 0 }, total: () => statements }
    const iterations = n >= 100000 && name.startsWith("pull first page, small") ? 10 : args.iterations
    results.push(await measure({ check: ok(name), count: counter, iterations, name, rounds: args.rounds, size: n, variants }))
    console.error(`sync ${name} n=${n} done`)
  }
  client.close()
}
await report(results, out, "statements")
printGain(results)
process.exit(0)

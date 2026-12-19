import { randomUUID } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { repoRoot } from "../lib.mjs"
import { measure, parseBenchArgs, report } from "./harness.mjs"

const args = parseBenchArgs({
  baseline: { type: "string" },
  cases: { default: "", type: "string" },
  postgres: { type: "string" },
  providers: { default: "stream,memory,sqlite,postgres", type: "string" },
})
const providers = args.providers.split(",")
const only = args.cases ? args.cases.split(",") : undefined
const roots = [["vitehub", resolve(repoRoot, "packages/agent")], ...(args.baseline ? [["before", resolve(repoRoot, args.baseline)]] : [])]
const source = (root, name) => import(pathToFileURL(join(root, "src", name)).href)
const modules = name => import(pathToFileURL(join(roots[0][1], "node_modules", name)).href)

const results = []
const timestamp = "2026-01-01T00:00:00.000Z"
const agents = Array.from({ length: 20 }, (_, index) => `agent-${index}`)
const triggers = Array.from({ length: 10 }, (_, index) => `trigger-${index}`)
const statusOf = index => index % 100 === 1 ? "running" : index % 20 === 2 ? "failed" : "completed"
const capabilitiesOf = index => [`cap-${index % 50}`, `cap-${(index * 7) % 50}`, ...(index % 1000 === 3 ? ["rare-cap"] : [])]
const iso = index => new Date(Date.parse(timestamp) + index * 1000).toISOString()
const summaryOf = (record) => {
  const { observations: _observations, ...summary } = record
  return JSON.stringify(summary)
}

function recordOf(index) {
  return {
    agentName: agents[index % agents.length],
    annotations: { triggeredBy: triggers[index % triggers.length] },
    capabilityIds: capabilitiesOf(index),
    createdAt: iso(index),
    id: `inv-${index}`,
    observations: [
      { attributes: { "input.prompt": `question about topic-${index % 500}` }, name: "agent.invocation.start", sequence: 1, timestamp: iso(index), type: "run" },
      ...(statusOf(index) === "running" ? [] : [{ attributes: { "result.text": `answer ${index}` }, name: "agent.invocation.finish", sequence: 2, timestamp: iso(index), type: "run" }]),
    ],
    status: statusOf(index),
    traceId: `trace-${index}`,
    updatedAt: iso(index),
  }
}

let counter = 0
const unique = () => ++counter
const calibrate = async (run) => {
  const started = performance.now()
  for (let index = 0; index < 3; index++) await run(index)
  const each = (performance.now() - started) / 3
  return Math.max(3, Math.min(args.iterations, Math.round(250 / Math.max(each, 0.001))))
}
const ok = label => (value) => {
  if (value === undefined || value === false || value === null) throw new Error(`${label} returned ${String(value)}`)
}

async function run(provider, n, raws, calls, count) {
  for (const name of Object.keys(raws)) {
    if (only && !only.some(item => `${provider} ${name}`.includes(item))) continue
    const variants = { raw: raws[name] }
    roots.forEach(([label], index) => {
      if (calls[index][name]) variants[label] = calls[index][name]
    })
    if (!variants.vitehub) continue
    const label = `${provider} ${name}`
    results.push(await measure({ check: ok(label), count, iterations: await calibrate(variants.vitehub), name: label, rounds: args.rounds, size: n, variants }))
    console.error(`${label} n=${n} done`)
  }
}

function listCalls(store, midCursor) {
  const page = options => async () => (await store.list(options)).invocations.length || undefined
  return {
    "list default (limit 50)": page({}),
    "list agentName": page({ agentName: "agent-3" }),
    "list status running": page({ status: "running" }),
    "list capabilityId rare": page({ capabilityId: "rare-cap" }),
    "list triggeredBy": page({ triggeredBy: "trigger-4" }),
    "list search": page({ search: "topic-7" }),
    "list deep cursor": page({ cursor: String(midCursor) }),
    "listAgentNames": async () => (await store.listAgentNames()).length || undefined,
    "listCapabilityIds": async () => (await store.listCapabilityIds()).length || undefined,
    "listTriggeredBy": store.listTriggeredBy && (async () => (await store.listTriggeredBy()).length || undefined),
  }
}

async function runMemory(n) {
  const contexts = []
  for (const [, root] of roots) {
    const { createMemoryAgentInvocationStore } = await source(root, "invocations.ts")
    const store = createMemoryAgentInvocationStore()
    for (let index = 1; index <= n; index++) await store.create(recordOf(index))
    contexts.push(store)
  }
  const rows = Array.from({ length: n }, (_, index) => recordOf(index + 1))
  const byId = new Map(rows.map(row => [row.id, row]))
  const scan = (matches) => {
    const found = []
    for (let index = rows.length - 1; index >= 0 && found.length < 51; index--) if (matches(rows[index])) found.push(rows[index])
    return found.length || undefined
  }
  const middle = Math.floor(n / 2)
  const raws = {
    "create": async () => (byId.set(`raw-${unique()}`, recordOf(1)), true),
    "get": async index => byId.get(`inv-${1 + (index * 7919) % n}`)?.id,
    "getSummary": async index => byId.get(`inv-${1 + (index * 7919) % n}`)?.id,
    "update status": async () => (byId.get("inv-1").updatedAt = iso(unique()), true),
    "claim": async index => (byId.get(`inv-${1 + (index * 7919) % n}`).claimId = unique()),
    "list default (limit 50)": async () => scan(() => true),
    "list agentName": async () => scan(row => row.agentName === "agent-3"),
    "list status running": async () => scan(row => row.status === "running"),
    "list capabilityId rare": async () => scan(row => row.capabilityIds.includes("rare-cap")),
    "list triggeredBy": async () => scan(row => row.annotations.triggeredBy === "trigger-4"),
    "list search": async () => scan(row => JSON.stringify(row).toLowerCase().includes("topic-7")),
    "list deep cursor": async () => scan(row => Number(row.id.slice(4)) <= middle),
    "listAgentNames": async () => new Set(rows.map(row => row.agentName)).size,
    "listCapabilityIds": async () => new Set(rows.flatMap(row => row.capabilityIds)).size,
  }
  const calls = contexts.map(store => ({
    "create": async () => (await store.create(recordOf(1_000_000 + unique()))).created,
    "get": async index => (await store.get(`inv-${1 + (index * 7919) % n}`))?.id,
    "getSummary": async index => (await store.getSummary(`inv-${1 + (index * 7919) % n}`))?.id,
    "update status": async () => (await store.update("inv-1", { status: "running", timestamp: iso(unique()) }))?.id,
    "claim": async index => store.claim(`inv-${1 + (index * 7919) % n}`, `claim-${unique()}`, 30_000, { replaceExisting: true }),
    ...listCalls(store, middle + 1),
  }))
  await run("memory", n, raws, calls)
}

async function runSqlite(n) {
  const { createClient } = await modules("@libsql/client/lib-esm/node.js")
  const { searchableAgentInvocationText } = await source(roots[0][1], "invocations/search.ts")
  const table = "vitehub_agent_invocations"
  const insertSql = `INSERT INTO ${table} (id, status, agent_name, search, search_version, summary, updated_at, record) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  const insertRow = record => [record.id, record.status, record.agentName, searchableAgentInvocationText(record), 3, summaryOf(record), record.updatedAt, JSON.stringify(record)]
  const work = mkdtempSync(join(tmpdir(), "bench-agent-sqlite-"))
  const contexts = []
  for (const [label, root] of roots) {
    const { createLibsqlAgentInvocationStore } = await source(root, "invocations/sqlite.ts")
    const url = `file:${join(work, `${label}.db`)}`
    const store = createLibsqlAgentInvocationStore({ maxAge: false, maxRecords: false, url })
    await store.open()
    const client = createClient({ url })
    await client.executeMultiple("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
    for (let offset = 1; offset <= n; offset += 500) {
      const statements = []
      for (let index = offset; index < Math.min(offset + 500, n + 1); index++) statements.push({ args: insertRow(recordOf(index)), sql: insertSql })
      await client.batch(statements, "write")
    }
    contexts.push({ client, store })
  }
  const { client } = contexts[0]
  const getId = index => `inv-${1 + (index * 7919) % n}`
  const listRaw = where => async () => (await client.execute(`SELECT sequence, summary FROM ${table} ${where} ORDER BY sequence DESC LIMIT 51`)).rows.length || undefined
  const raws = {
    "create": async () => (await client.execute({ args: [`raw-${unique()}`, ...insertRow(recordOf(1)).slice(1)], sql: `INSERT OR IGNORE INTO ${table} (id, status, agent_name, search, search_version, summary, updated_at, record) VALUES (?, ?, ?, ?, ?, ?, ?, ?)` })).rowsAffected,
    "get": async index => (await client.execute({ args: [getId(index)], sql: `SELECT sequence, record FROM ${table} WHERE id = ?` })).rows[0]?.sequence,
    "getSummary": async index => (await client.execute({ args: [getId(index)], sql: `SELECT sequence, summary FROM ${table} WHERE id = ?` })).rows[0]?.sequence,
    "update status": async () => (await client.execute({ args: [iso(unique()), "inv-1"], sql: `UPDATE ${table} SET updated_at = ? WHERE id = ?` })).rowsAffected,
    "update append observation": async () => (await client.execute({ args: ["{}", "inv-1"], sql: `INSERT INTO ${table}_observations (invocation_sequence, observation) SELECT sequence, ? FROM ${table} WHERE id = ?` })).rowsAffected || undefined,
    "claim": async index => (await client.execute({ args: [getId(index), `claim-${unique()}`, 30_000], sql: `INSERT INTO ${table}_claims (id, claim_id, claim_token, claimed_at, expires_at) VALUES (?, ?, 'x', 0, ?) ON CONFLICT(id) DO UPDATE SET claim_id = excluded.claim_id, expires_at = excluded.expires_at` })).rowsAffected,
    "list default (limit 50)": listRaw(""),
    "list agentName": listRaw("WHERE agent_name = 'agent-3'"),
    "list agentName and capabilityId": listRaw("WHERE agent_name = 'agent-3' AND EXISTS (SELECT 1 FROM json_each(record, '$.capabilityIds') WHERE value = 'cap-3')"),
    "list status running": listRaw("WHERE status = 'running'"),
    "list capabilityId rare": listRaw("WHERE EXISTS (SELECT 1 FROM json_each(record, '$.capabilityIds') WHERE value = 'rare-cap')"),
    "list triggeredBy": listRaw("WHERE json_extract(summary, '$.annotations.triggeredBy') = 'trigger-4'"),
    "list search": listRaw("WHERE search LIKE '%topic-7%'"),
    "list deep cursor": listRaw(`WHERE sequence < ${Math.floor(n / 2) + 1}`),
    "listAgentNames": async () => (await client.execute(`SELECT DISTINCT agent_name FROM ${table}`)).rows.length,
    "listCapabilityIds": async () => (await client.execute(`SELECT DISTINCT value FROM ${table}, json_each(${table}.record, '$.capabilityIds')`)).rows.length,
    "listTriggeredBy": async () => (await client.execute(`SELECT DISTINCT json_extract(summary, '$.annotations.triggeredBy') FROM ${table}`)).rows.length,
  }
  const calls = contexts.map(({ store }) => ({
    "create": async () => (await store.create(recordOf(1_000_000 + unique()))).created,
    "get": async index => (await store.get(getId(index)))?.id,
    "getSummary": async index => (await store.getSummary(getId(index)))?.id,
    "update status": async () => (await store.update("inv-1", { status: "running", timestamp: iso(1_000_000 + unique()) }))?.id,
    "update append observation": async () => (await store.update("inv-1", { appendObservation: { attributes: { "vitehub.observation.id": `bench:${unique()}` }, name: "agent.tool.call", timestamp, type: "run" }, timestamp: iso(2_000_000 + unique()) }))?.id,
    "claim": async index => store.claim(getId(index), `claim-${unique()}`, 30_000, { replaceExisting: true }),
    ...listCalls(store, Math.floor(n / 2) + 1),
    "list agentName and capabilityId": async () => (await store.list({ agentName: "agent-3", capabilityId: "cap-3" })).invocations.length || undefined,
  }))
  await run("sqlite", n, raws, calls)
  for (const { client: each } of contexts) each.close()
  rmSync(work, { force: true, recursive: true })
}

async function runPostgres(n) {
  const { generateDrizzleJson, generateMigration } = await modules("drizzle-kit/api-postgres.js")
  const postgres = (await modules("postgres/src/index.js")).default
  const { searchableAgentInvocationText } = await source(roots[0][1], "invocations/search.ts")
  const queries = { count: 0 }
  const sql = postgres(args.postgres, { debug: () => { queries.count++ }, max: 4, onnotice: () => {} })
  const prefix = `b${randomUUID().replaceAll("-", "").slice(0, 8)}_`
  const contexts = []
  for (const [label, root] of roots) {
    const { postgresAgentInvocationTables } = await source(root, "invocations/postgres.ts")
    const { createPostgresAgentInvocationStore } = await source(root, "invocations/postgres-store.ts")
    const tablePrefix = `${prefix}${label === "vitehub" ? "a" : "b"}_`
    const tables = postgresAgentInvocationTables({ tablePrefix })
    const migration = await generateMigration(await generateDrizzleJson({}), await generateDrizzleJson({ ...tables }))
    for (const statement of migration) await sql.unsafe(statement.replaceAll('"public".', ""))
    const table = `${tablePrefix}invocations`
    const store = createPostgresAgentInvocationStore({ client: () => sql, maxAge: false, maxRecords: false, tablePrefix })
    const values = record => [record.id, record.status, record.agentName, record.traceId, searchableAgentInvocationText(record), summaryOf(record), JSON.stringify(record.capabilityIds), record.annotations.triggeredBy, record.updatedAt, JSON.stringify(record)]
    const insert = rows => `INSERT INTO ${table} (id, status, agent_name, trace_id, search, summary, capability_ids, triggered_by, updated_at, record) VALUES ${rows.map((_, row) => `(${Array.from({ length: 10 }, (_, column) => `$${row * 10 + column + 1}${column === 6 ? "::text::jsonb" : ""}`).join(", ")})`).join(", ")}`
    for (let offset = 1; offset <= n; offset += 500) {
      const rows = []
      for (let index = offset; index < Math.min(offset + 500, n + 1); index++) rows.push(values(recordOf(index)))
      await sql.unsafe(insert(rows), rows.flat())
    }
    await sql.unsafe(`analyze ${table}`)
    contexts.push({ insert, store, table, tablePrefix, values })
  }
  const { insert, table, values } = contexts[0]
  const getId = index => `inv-${1 + (index * 7919) % n}`
  const listRaw = where => async () => (await sql.unsafe(`SELECT sequence::text AS seq, summary FROM ${table} ${where} ORDER BY ${table}.sequence DESC LIMIT 51`)).length || undefined
  const raws = {
    "create": async () => (await sql.unsafe(`${insert([0])} ON CONFLICT (id) DO NOTHING RETURNING sequence`, [`raw-${unique()}`, ...values(recordOf(1)).slice(1)])).length,
    "get": async index => (await sql.unsafe(`SELECT sequence::text AS seq, record FROM ${table} WHERE id = $1`, [getId(index)]))[0]?.seq,
    "getSummary": async index => (await sql.unsafe(`SELECT sequence::text AS seq, summary FROM ${table} WHERE id = $1`, [getId(index)]))[0]?.seq,
    "update status": async () => (await sql.unsafe(`UPDATE ${table} SET updated_at = $1 WHERE id = $2 RETURNING 1 AS done`, [iso(unique()), "inv-1"]))[0]?.done,
    "claim": async index => (await sql.unsafe(`UPDATE ${table} SET claim_id = $2 WHERE id = $1 RETURNING 1 AS done`, [getId(index), `claim-${unique()}`]))[0]?.done,
    "list default (limit 50)": listRaw(""),
    "list agentName": listRaw("WHERE agent_name = 'agent-3'"),
    "list status running": listRaw("WHERE status = 'running'"),
    "list capabilityId rare": listRaw("WHERE capability_ids @> '[\"rare-cap\"]'::jsonb"),
    "list triggeredBy": listRaw("WHERE triggered_by = 'trigger-4'"),
    "list search": listRaw("WHERE search LIKE '%topic-7%'"),
    "list deep cursor": listRaw(`WHERE sequence < ${Math.floor(n / 2) + 1}`),
    "listAgentNames": async () => (await sql.unsafe(`SELECT DISTINCT agent_name FROM ${table}`)).length,
    "listCapabilityIds": async () => (await sql.unsafe(`SELECT DISTINCT value FROM ${table}, jsonb_array_elements_text(capability_ids) AS value`)).length,
    "listTriggeredBy": async () => (await sql.unsafe(`SELECT DISTINCT triggered_by FROM ${table}`)).length,
  }
  const calls = contexts.map(({ store }) => ({
    "create": async () => (await store.create(recordOf(1_000_000 + unique()))).created,
    "get": async index => (await store.get(getId(index)))?.id,
    "getSummary": async index => (await store.getSummary(getId(index)))?.id,
    "update status": async () => (await store.update("inv-1", { status: "running", timestamp: iso(1_000_000 + unique()) }))?.id,
    "claim": async index => store.claim(getId(index), `claim-${unique()}`, 30_000, { replaceExisting: true }),
    ...listCalls(store, Math.floor(n / 2) + 1),
  }))
  await run("postgres", n, raws, calls, { reset: () => { queries.count = 0 }, total: () => queries.count })
  for (const { tablePrefix } of contexts) await sql.unsafe(`DROP TABLE ${tablePrefix}invocations_steps, ${tablePrefix}invocations_observations, ${tablePrefix}invocations`)
  await sql.end()
}

async function runStream(n) {
  const encoder = new TextEncoder()
  const event = index => ({ data: { index, text: "x".repeat(48) }, id: `event-${index}`, phase: "agent.step", status: "updating", type: "progress" })
  const bytes = encoder.encode(Array.from({ length: n }, (_, index) => `${JSON.stringify(event(index))}\n`).join(""))
  const bigLine = encoder.encode(`${JSON.stringify({ data: "x".repeat(n * 100), id: "big", phase: "p", status: "started", type: "progress" })}\n`)
  const chunked = (data, size) => new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < data.length; offset += size) controller.enqueue(data.slice(offset, offset + size))
      controller.close()
    },
  })
  const rawLines = async (stream) => {
    let seen = 0
    for (const line of (await new Response(stream).text()).split("\n")) if (line.trim()) seen += JSON.parse(line) ? 1 : 0
    return seen
  }
  const raws = {
    "write n events through the response": async () => await rawLines(new ReadableStream({ start(controller) { for (let index = 0; index < n; index++) controller.enqueue(encoder.encode(`${JSON.stringify(event(index))}\n`)); controller.close() } })),
    "read n events in 16KB chunks": async () => await rawLines(chunked(bytes, 16384)),
    "read n events in 1KB chunks": async () => await rawLines(chunked(bytes, 1024)),
    "read one event of n x 100 bytes in 16KB chunks": async () => await rawLines(chunked(bigLine, 16384)),
  }
  const calls = []
  for (const [, root] of roots) {
    const { createAgentInvocationStreamResponse, readAgentInvocationStream } = await source(root, "invocation-stream.ts")
    const read = async (stream) => {
      let seen = 0
      for await (const item of readAgentInvocationStream(stream)) seen += item ? 1 : 0
      return seen
    }
    calls.push({
      "write n events through the response": async () => await read(createAgentInvocationStreamResponse(async (emit) => { for (let index = 0; index < n; index++) emit(event(index)) }).body),
      "read n events in 16KB chunks": async () => await read(chunked(bytes, 16384)),
      "read n events in 1KB chunks": async () => await read(chunked(bytes, 1024)),
      "read one event of n x 100 bytes in 16KB chunks": async () => await read(chunked(bigLine, 16384)),
    })
  }
  await run("stream", n, raws, calls)
}

for (const n of args.sizes) {
  if (providers.includes("stream")) await runStream(n)
  if (providers.includes("memory")) await runMemory(n)
  if (providers.includes("sqlite")) await runSqlite(n)
  if (providers.includes("postgres")) await runPostgres(n)
}
await report(results, args.out, "statements")
if (args.baseline) {
  for (const result of results) console.log(`${result.call} | ${result.n} | before ${result.before.median} (${result.before.min}) | after ${result.vitehub.median} (${result.vitehub.min}) | gain ${Math.round((result.vitehub.median / result.before.median) * 100) / 100}`)
}

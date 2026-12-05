import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { readFile, readdir, rename, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { repoRoot } from "../lib.mjs"
import { countFsCalls, measure, parseBenchArgs, report } from "./harness.mjs"

const args = parseBenchArgs({ postgres: { type: "string" }, providers: { default: "local,postgres", type: "string" } })
const providers = args.providers.split(",")
const fsCount = countFsCalls()
const source = name => import(pathToFileURL(join(repoRoot, "packages/queue/src/providers", name)).href)

function ok(label) {
  return (value) => {
    if (value === undefined || value === false || value === null) throw new Error(`${label} returned ${String(value)}`)
  }
}

const horizon = 3600
const results = []

async function seedBatches(total, enqueue) {
  for (let offset = 0; offset < total; offset += 1000) {
    const entries = Array.from({ length: Math.min(1000, total - offset) }, (_, index) => ({ delaySeconds: horizon, id: `seed-${offset + index}`, payload: { index: offset + index, text: "x".repeat(64) } }))
    await enqueue(entries)
  }
}

async function runLocal(n) {
  const { createLocalQueueEngine } = await source("local.ts")
  const work = mkdtempSync(join(tmpdir(), "bench-queue-local-"))
  const engine = createLocalQueueEngine({ base: join(work, "engine"), load: async () => undefined, missing: queue => new Error(`missing ${queue}`) })
  await engine.start()
  await seedBatches(n, entries => engine.enqueue("bench", entries))
  const rawBase = join(work, "raw")
  mkdirSync(rawBase, { recursive: true })
  const rawWrite = async (name, value) => {
    await writeFile(join(rawBase, `${name}.json.tmp`), JSON.stringify(value), "utf8")
    await rename(join(rawBase, `${name}.json.tmp`), join(rawBase, `${name}.json`))
  }
  for (let index = 0; index < n; index++) await rawWrite(`seed-${index}`, { id: `seed-${index}`, payload: { index } })
  const pick = index => (index * 7919) % n
  let sequence = 0
  const cases = {
    "local enqueue": {
      raw: async () => (await rawWrite(`new-${sequence++}`, { id: `new-${sequence}`, payload: { n: 1 } }), true),
      vitehub: async () => (await engine.enqueue("bench-new", [{ delaySeconds: horizon, id: `new-${sequence++}`, payload: { n: 1 } }]))[0],
    },
    "local enqueue with idempotencyKey": {
      raw: async () => (await rawWrite(`new-${sequence++}`, { id: `new-${sequence}`, payload: { n: 1 } }), true),
      vitehub: async () => (await engine.enqueue("bench-new", [{ delaySeconds: horizon, id: `new-${sequence++}`, idempotencyKey: `key-${sequence}`, payload: { n: 1 } }]))[0],
    },
    "local job(id)": {
      raw: async index => (await readFile(join(rawBase, `seed-${pick(index)}.json`), "utf8")).length,
      vitehub: async index => (await engine.job(`seed-${pick(index)}`))?.id,
    },
    "local jobs(limit 20) (raw: readdir)": {
      raw: async () => (await readdir(rawBase)).length,
      vitehub: async () => (await engine.jobs({ limit: 20 })).length,
    },
    "local status (raw: readdir)": {
      raw: async () => (await readdir(rawBase)).length,
      vitehub: async () => (await engine.status()).queues.bench?.pending || undefined,
    },
  }
  for (const [name, variants] of Object.entries(cases)) {
    const heavyRead = n >= 100000 && /jobs|status/.test(name)
    const iterations = heavyRead ? 5 : n >= 100000 && name.includes("enqueue") ? 100 : args.iterations
    results.push(await measure({
      before: name.includes("enqueue") ? async () => { await engine.clear({ queue: "bench-new" }) } : undefined,
      check: ok(name),
      count: fsCount,
      iterations,
      name,
      rounds: args.rounds,
      size: n,
      variants,
    }))
    console.error(`queue ${name} n=${n} done`)
  }
  engine.close()
  rmSync(work, { force: true, recursive: true })
}

async function runPostgres(n) {
  const { createPostgresQueueEngine } = await source("postgres.ts")
  const postgres = (await import(pathToFileURL(join(repoRoot, "packages/queue/node_modules/postgres/src/index.js")).href)).default
  const table = `bench_${randomUUID().replaceAll("-", "").slice(0, 10)}`
  const queries = { count: 0 }
  const sql = postgres(args.postgres, { debug: () => { queries.count++ }, max: 4, onnotice: () => {} })
  const engine = createPostgresQueueEngine({ connection: { client: sql }, load: async () => undefined, missing: queue => new Error(`missing ${queue}`), queues: () => [], table })
  await engine.start()
  await seedBatches(n, entries => engine.enqueue("bench", entries))
  await sql.unsafe(`analyze "${table}"`)
  const pick = index => (index * 7919) % n
  let sequence = 0
  const counter = { reset: () => { queries.count = 0 }, total: () => queries.count }
  const rawInsert = (id, key) => sql.unsafe(`insert into "${table}" (id, message_id, queue, payload, run_at, idempotency_key) values ($1::uuid, $2::text, 'bench-new', '{"n":1}'::jsonb, now() + interval '1 hour', $3::text) returning message_id`, [randomUUID(), id, key])
  const cases = {
    "postgres enqueue": {
      raw: async () => (await rawInsert(`new-${sequence++}`, null))[0].message_id,
      vitehub: async () => (await engine.enqueue("bench-new", [{ delaySeconds: horizon, id: `new-${sequence++}`, payload: { n: 1 } }]))[0],
    },
    "postgres enqueue with idempotencyKey": {
      raw: async () => (await rawInsert(`new-${sequence++}`, `key-${sequence}`))[0].message_id,
      vitehub: async () => (await engine.enqueue("bench-new", [{ delaySeconds: horizon, id: `new-${sequence++}`, idempotencyKey: `key-${sequence}`, payload: { n: 1 } }]))[0],
    },
    "postgres job(id)": {
      raw: async index => (await sql.unsafe(`select id, payload from "${table}" where message_id = $1`, [`seed-${pick(index)}`]))[0]?.id,
      vitehub: async index => (await engine.job(`seed-${pick(index)}`))?.id,
    },
    "postgres jobs(limit 20)": {
      raw: async () => (await sql.unsafe(`select id from "${table}" where queue = 'bench' order by created_at desc, id desc limit 20`)).length,
      vitehub: async () => (await engine.jobs({ limit: 20 })).length,
    },
    "postgres status (raw: count(*))": {
      raw: async () => (await sql.unsafe(`select count(*)::int as c from "${table}" where queue = 'bench'`))[0].c || undefined,
      vitehub: async () => (await engine.status()).queues.bench?.pending || undefined,
    },
  }
  for (const [name, variants] of Object.entries(cases)) {
    const iterations = n >= 100000 && /status/.test(name) ? 10 : args.iterations
    results.push(await measure({
      before: name.includes("enqueue") ? async () => { await sql.unsafe(`delete from "${table}" where queue = 'bench-new'`) } : undefined,
      check: ok(name),
      count: counter,
      iterations,
      name,
      rounds: args.rounds,
      size: n,
      variants,
    }))
    console.error(`queue ${name} n=${n} done`)
  }
  await engine.close()
  await sql.unsafe(`drop table "${table}"`)
  await sql.end({ timeout: 5 })
}

for (const n of args.sizes) {
  if (providers.includes("local")) await runLocal(n)
  if (providers.includes("postgres")) await runPostgres(n)
}
await report(results, args.out, "fs calls (local rows) or SQL statements (postgres rows)")
process.exit(0)

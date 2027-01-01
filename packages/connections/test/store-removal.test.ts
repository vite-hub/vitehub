import { createRequire } from "node:module"

import { PgDialect } from "drizzle-orm/pg-core"
import { expect, it, onTestFinished } from "vitest"

import { createDatabaseConnectionStore } from "../src/store.ts"
import { pendingApproval, TEST_KEY } from "./support/store.ts"

interface Database {
  close(): Promise<void>
  exec(sql: string): Promise<unknown>
  query(sql: string, params: unknown[]): Promise<unknown>
}

const requireFromDatabase = createRequire(new URL("../../database/package.json", import.meta.url))
const { PGlite } = requireFromDatabase("@electric-sql/pglite") as { PGlite: new () => Database }

it("rolls back a partial removal and allows another attempt", async () => {
  const pg = new PGlite()
  onTestFinished(() => pg.close())
  const dialect = new PgDialect()
  const store = createDatabaseConnectionStore({
    db: { execute(query) {
      const built = dialect.sqlToQuery(query)
      return pg.query(built.sql, built.params)
    } },
    encryptionKeys: [TEST_KEY],
    owner: "first",
  })
  const removal = store.removal!
  await removal.retain("mail", "connections-client/mail")
  await store.approvals.create(pendingApproval())
  await pg.exec("CREATE FUNCTION stop_removal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'in use'; END $$; CREATE TRIGGER hold BEFORE DELETE ON vitehub_connection_oauth_refs FOR EACH ROW EXECUTE FUNCTION stop_removal()")
  await expect(removal.forget("mail", null, false, false)).rejects.toThrow("in use")
  expect(await store.approvals.get("approval-1")).toBeDefined()
  await pg.exec("DROP TRIGGER hold ON vitehub_connection_oauth_refs")
  await removal.forget("mail", null, false, false)
  await removal.forget("mail", null, false, false)
  expect(await store.approvals.get("approval-1")).toBeUndefined()
}, 60_000)

it("batches OAuth reference reconciliation on Postgres", async () => {
  const pg = new PGlite()
  onTestFinished(() => pg.close())
  const dialect = new PgDialect()
  let queries = 0
  const store = createDatabaseConnectionStore({
    db: { execute(query) {
      queries++
      const built = dialect.sqlToQuery(query)
      return pg.query(built.sql, built.params)
    } },
    encryptionKeys: [TEST_KEY],
    owner: "first",
  })
  const removal = store.removal!
  for (let i = 0; i < 6; i++) {
    const name = `svc-${i}`
    const clientKey = `connections-client/c-${i % 2}`
    await store.secrets.replace({
      expectedRevision: null,
      key: `connection/${name}`,
      value: JSON.stringify({ accessToken: `tok-${i}`, client: { id: `id-${i}`, key: clientKey } }),
    })
    await removal.retain(name, clientKey)
  }
  for (let i = 0; i < 10; i++) await removal.retain(`stale-${i}`, "connections-client/c-0")

  queries = 0
  const result = await removal.reconcile("svc-0", Date.now(), async name => `connections-server/s-${Number(name.slice(4)) % 2}`)
  expect(result).toEqual({ preserveDiscovery: false })
  expect(queries).toBeLessThanOrEqual(6)

  const rows = (await pg.query("SELECT name, key FROM vitehub_connection_oauth_refs WHERE namespace = $1 ORDER BY name, key", ["connections:first"]) as { rows: Array<{ key: string, name: string }> }).rows
  expect(rows.some(r => String(r.name).startsWith("stale-"))).toBe(false)
  expect(rows.filter(r => r.name === "svc-1")).toHaveLength(2)
}, 60_000)
